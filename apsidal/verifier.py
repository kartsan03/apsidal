"""Quarter reconciliation, what-if totals, the rail 2570 case and dispute text."""

from concurrent.futures import ThreadPoolExecutor
from typing import Any, Collection, Dict, List, Optional, Sequence

from . import fetcher as f
from .canonical import BUNDLE_SCHEMA, ZERO_ADDRESS, decode_address, payment_key, seal, sha256_hex
from .f02_math import (DENOM, EPOCHS_PER_DAY, W2_AFTER_BOOTSTRAP, WeightRecord, epoch_to_utc,
                       gate_target_atto_usd, quarter_milestones, quarter_start, to_atto_usd)

CASE_RAIL = "2570"
EXPLORER_MINIMUM = 1_000 * 10**6  # Payments of at least 1,000 USD are always checked in the explorer too.
REGISTRATION_TX = "0x5e6ffae89d5cba1d03f9aa9c5efbb5e9d994f5e998d04491b17dd9a0dde2c467"
Q2_GATE_BASE_UNITS = 3_500 * 10**6
PAYMENT_FIELDS = ("rail_id", "gross_base_units", "net_payee_base_units", "operator_commission_base_units",
                  "network_fee_base_units")
Payment = Dict[str, Any]


def units(value: Any) -> str:
    """6-decimal base units as a grouped decimal string, without floats."""
    whole, part = divmod(int(value), 10**6)
    return f"{whole:,}.{part:06d}"


def percent(part: int, total: int) -> str:
    basis = part * 10_000 // total if total else 0
    return f"{basis // 100}.{basis % 100:02d}%"


# Aggregation and what-if


def total(rows: Sequence[Payment], field: str = "gross_base_units") -> int:
    return sum(int(r[field]) for r in rows)


def group(rows: Sequence[Payment], field: str) -> List[Dict[str, Any]]:
    """Per-rail or per-payer totals, largest first."""
    groups: Dict[str, List[Payment]] = {}
    for row in rows:
        groups.setdefault(row[field], []).append(row)
    everything = total(rows)
    out = []
    for key, members in groups.items():
        amount = total(members)
        first = members[0]
        entry: Dict[str, Any] = {
            field: key, "payment_count": len(members), "gross_base_units": str(amount),
            "network_fee_base_units": str(total(members, "network_fee_base_units")),
            "volume_share_e18": str(amount * DENOM // everything) if everything else "0",
            "first_epoch": min(r["epoch"] for r in members), "last_epoch": max(r["epoch"] for r in members),
        }
        if field == "rail_id":
            entry.update({k: first[k] for k in ("payer", "operator", "payee", "token", "token_symbol",
                                                "payer_equals_operator")})
        else:
            entry["rail_ids"] = sorted({r["rail_id"] for r in members}, key=int)
        out.append(entry)
    return sorted(out, key=lambda e: (-int(e["gross_base_units"]), e[field]))


def what_if(
    rows: Sequence[Payment],
    exclude_payers: Collection[str] = (),
    exclude_rails: Collection[str] = (),
    exclude_txs: Collection[str] = (),
    exclude_overlap: bool = False,
) -> Dict[str, Any]:
    """Quarter total after removing payers, rails, transactions or payer == operator rows."""
    payers = {p.lower() for p in exclude_payers}
    rails, txs = {str(r) for r in exclude_rails}, {x.lower() for x in exclude_txs}
    kept = [r for r in rows if r["payer"] not in payers and r["rail_id"] not in rails
            and r["tx_hash"] not in txs and not (exclude_overlap and r["payer_equals_operator"])]
    gross = total(kept)
    atto = sum(to_atto_usd(int(r["gross_base_units"]), r["token_decimals"]) for r in kept)
    return {
        "payment_count": len(kept), "excluded_count": len(rows) - len(kept),
        "gross_base_units": str(gross), "excluded_gross_base_units": str(total(rows) - gross),
        "network_fee_base_units": str(total(kept, "network_fee_base_units")),
        "q2_gate_target_base_units": str(Q2_GATE_BASE_UNITS),
        "would_meet_q2_gate": atto >= gate_target_atto_usd(0),
        "margin_to_gate_base_units": str(gross - Q2_GATE_BASE_UNITS),
    }


def standard_what_ifs(rows: Sequence[Payment]) -> Dict[str, Any]:
    top = group(rows, "payer")[0]["payer"]
    overlap = sorted({r["rail_id"] for r in rows if r["payer_equals_operator"]}, key=int)
    return {
        "baseline": {"excludes": {}, **what_if(rows)},
        "drop_top_payer": {"excludes": {"payers": [top]}, **what_if(rows, exclude_payers=[top])},
        "drop_self_overlap_rails": {"excludes": {"rails": overlap}, **what_if(rows, exclude_rails=overlap)},
        "drop_rail_2570": {"excludes": {"rails": [CASE_RAIL]}, **what_if(rows, exclude_rails=[CASE_RAIL])},
    }


# Reconciliation


def reconcile(indexer: Sequence[Payment], chain: Sequence[Payment], *, source: str = "rpc") -> Dict[str, Any]:
    """One-to-one comparison keyed by transaction hash and log index."""
    left, right = {payment_key(r): r for r in indexer}, {payment_key(r): r for r in chain}
    mismatched = []
    for key in sorted(left.keys() & right.keys()):
        for field in ("epoch", *PAYMENT_FIELDS):
            if left[key][field] != right[key][field]:
                mismatched.append({"key": key, "field": field, "indexer": left[key][field],
                                   source: right[key][field]})
                break
    bad = {m["key"] for m in mismatched}
    matched = [k for k in left.keys() & right.keys() if k not in bad]
    return {
        "indexer_count": len(left), f"{source}_count": len(right), "matched_count": len(matched),
        "mismatched_count": len(mismatched), "mismatched": mismatched,
        "indexer_only": sorted(left.keys() - right.keys()), f"{source}_only": sorted(right.keys() - left.keys()),
        "matched_gross_base_units": str(sum(int(left[k]["gross_base_units"]) for k in matched)),
        "matched_network_fee_base_units": str(sum(int(left[k]["network_fee_base_units"]) for k in matched)),
    }


def _explorer_match(t: f.Transport, row: Payment) -> Dict[str, Any]:
    """Compare one older payment with the raw event data served by the explorer."""
    found = f.explorer_events(t, row["tx_hash"])
    for event in found["events"]:
        if event["topics"][0].lower() not in (f.TOPIC_RAIL_SETTLED, f.TOPIC_ONE_TIME):
            continue
        decoded = f.decode_payment_log(event)
        if all(decoded[k] == row[k] for k in PAYMENT_FIELDS):
            return {"key": payment_key(row), "match": found["epoch"] == row["epoch"],
                    "message_cid": found["message_cid"], "explorer_log_index": event["log_index"],
                    "topics": event["topics"], "data": event["data"]}
    return {"key": payment_key(row), "match": False, "message_cid": found["message_cid"],
            "explorer_log_index": None, "topics": None, "data": None}


# Live refresh


def refresh(t: f.Transport) -> Dict[str, Dict[str, Any]]:
    """Fetch every source at one pinned epoch and build the three evidence documents."""
    captured = t.captured_at()
    documents = f.indexer_documents(t)
    epochs = f.pinned_epochs(t)
    indexed = min(int(c["indexedUpTo"]) for c in documents["status"]["contracts"])
    last = min(epochs["finalized"] - 1, indexed, quarter_start(2) - 1)
    start = quarter_start(1)
    day_from = last - EPOCHS_PER_DAY + 1
    payments = f.indexer_payments(t, start, last)
    log_from = f.earliest_log_epoch(t, start, day_from)
    # The explorer is a separate host, so its checks run while the node serves logs.
    with ThreadPoolExecutor(4) as pool:
        early = [r for r in payments if r["epoch"] < log_from or int(r["gross_base_units"]) >= EXPLORER_MINIMUM]
        pending = [pool.submit(_explorer_match, t, r) for r in early]
        chain, spans = f.payment_logs(t, log_from, last - EPOCHS_PER_DAY, strict=False)
        day_chain, day_spans = f.payment_logs(t, day_from, last)
        explorer = {e["key"]: e for e in (p.result() for p in pending)}
    chain += day_chain

    # Classify every rail seen on chain or in the indexer from contract reads alone.
    rail_ids = sorted({r["rail_id"] for r in chain} | {r["rail_id"] for r in payments}, key=int)
    calls = f.get_rails(t, {r: last for r in rail_ids})
    # A finalized rail reverts at the pinned epoch, so read it just before its last event.
    latest = {r["rail_id"]: r["epoch"] for r in chain}
    calls.update(f.get_rails(t, {r: latest[r] - 1 for r in rail_ids if not calls[r]["result"] and r in latest}))
    pairs = sorted({(c["decoded"]["payer"], c["decoded"]["operator"]) for c in calls.values() if c["result"]})
    bindings = f.bindings_of(t, pairs, last)
    admitted = {a.lower() for a in documents["parameters"]["admittedStablecoins"]}

    def counted(rail_id: str) -> bool:
        view = calls[rail_id].get("decoded")
        if not view:
            return False
        return view["token"] in admitted and \
            bindings[view["payer"], view["operator"]]["bound_to"] != ZERO_ADDRESS

    counted_rails = {r for r in rail_ids if counted(r)}
    chain_counted = [r for r in chain if r["rail_id"] in counted_rails]
    verified = {payment_key(r) for r in chain_counted}
    rest = [r for r in payments if payment_key(r) not in verified and payment_key(r) not in explorer]
    explorer.update({e["key"]: e for e in f.parallel(lambda r: _explorer_match(t, r), rest, workers=4)})
    by_key: Dict[str, Payment] = {payment_key(r): r for r in chain_counted}
    for row in payments:
        key = payment_key(row)
        same = key in by_key and all(by_key[key][k] == row[k] for k in PAYMENT_FIELDS)
        row["status"] = "rpc_verified" if same else "indexer_only"
        row["explorer_match"] = explorer[key]["match"] if key in explorer else None

    pinned = f.tipset(t, last)
    snapshot = _snapshot(captured, documents, payments, pinned, epochs, last)

    def section(first: int, stop: int, windows: List[Dict[str, Any]]) -> Dict[str, Any]:
        gaps = [(w["from_epoch"], w["to_epoch"]) for w in windows if not w["available"]]
        events = [r for r in chain if first <= r["epoch"] <= stop]
        kept = [r for r in events if r["rail_id"] in counted_rails]
        inside = [r for r in payments if first <= r["epoch"] <= stop]
        listed = [r for r in inside if not any(a <= r["epoch"] <= b for a, b in gaps)]
        return {
            "from_epoch": first, "to_epoch": stop, "epoch_count": stop - first + 1,
            "from_utc": epoch_to_utc(first), "to_utc": epoch_to_utc(stop),
            "max_epochs_per_request": f.MAX_LOG_RANGE, "windows": windows,
            "unavailable_epochs": sum(b - a + 1 for a, b in gaps),
            "indexer_payments_in_unavailable_epochs": len(inside) - len(listed),
            "rpc_events_all_rails": len(events), "rails_seen": len({r["rail_id"] for r in events}),
            "rpc_events_on_counted_rails": len(kept),
            "rpc_events_on_unreadable_rails": sum(not calls[r["rail_id"]]["result"] for r in events),
            **reconcile(listed, kept),
        }

    day = section(day_from, last, day_spans)
    day["payments"] = [r for r in chain_counted if r["epoch"] >= day_from]
    everything = section(log_from, last, spans + day_spans)

    counted_rows = []
    for rail_id in sorted(counted_rails, key=int):
        view = calls[rail_id]["decoded"]
        counted_rows.append({
            "rail_id": rail_id, "get_rail": calls[rail_id],
            "binding_of": bindings[view["payer"], view["operator"]],
            "payer_equals_operator": view["payer"] == view["operator"],
        })
    samples = sorted(day["payments"], key=lambda r: (-int(r["gross_base_units"]), payment_key(r)))[:5]
    largest = [r for r in sorted(chain_counted, key=lambda r: -int(r["gross_base_units"]))[:4]]
    wanted = samples + largest
    receipts = []
    for listed, found in zip(wanted, f.parallel(lambda r: f.receipt_payment(t, r["tx_hash"], r["log_index"]), wanted)):
        entry = found or {k: listed[k] for k in ("tx_hash", "log_index", "epoch", "event", *PAYMENT_FIELDS)}
        entry["receipt_available"] = found is not None
        entry["matches_log_query"] = \
            all(found[k] == listed[k] for k in ("epoch", *PAYMENT_FIELDS)) if found else None
        receipts.append(entry)

    checked = [r for r in payments if r["status"] == "rpc_verified"]
    crossed = [r for r in payments if r["explorer_match"]]
    confirmed = [r for r in payments if r["status"] == "rpc_verified" or r["explorer_match"]]
    proof = {
        "schema": "apsidal/rpc-proof/v1", "captured_at": captured, "chain_id": 314,
        "rpc_endpoint": f.RPC_URL, "indexer_endpoint": f.INDEXER_URL, "explorer_endpoint": f.EXPLORER_URL,
        "chain_id_from_rpc": int(t.rpc("eth_chainId", []), 16),
        "head_epoch": epochs["head"], "finalized_epoch": epochs["finalized"], "pinned_epoch": last,
        "pinned_tipset": pinned, "contracts": {"filecoin_pay": f.PAY, "service_rewards_actor": f.SRA},
        "event_topics": {"RailSettled": f.TOPIC_RAIL_SETTLED, "RailOneTimePaymentProcessed": f.TOPIC_ONE_TIME},
        "selectors": {"getRail(uint256)": f.SELECTOR_GET_RAIL,
                      "bindingOf(address,address)": f.SELECTOR_BINDING_OF},
        "method": "Payment events are read for the whole Pay contract without a rail filter. Rails are classified "
                  "with getRail and bindingOf at the pinned epoch, then compared with the indexer row by row.",
        "limits": [
            "The node prunes old state and logs. Epochs before retained_window.from_epoch and windows marked "
            "available=false are not RPC verified.",
            "Payments outside those windows are compared with explorer event data. That confirms listed payments. "
            "It cannot reveal a payment that the indexer never listed.",
            "Rails are classified by the binding in force at the pinned epoch.",
            "RPC answers are trusted as served. No chain inclusion proof is checked.",
        ],
        "window_24h": day, "retained_window": everything,
        "quarter_coverage": {
            "payment_count": len(payments), "rpc_verified_count": len(checked),
            "rpc_verified_gross_base_units": str(total(checked)),
            "rpc_verified_volume_share_e18": str(total(checked) * DENOM // total(payments)),
            "explorer_matched_count": len(crossed), "explorer_matched_gross_base_units": str(total(crossed)),
            "confirmed_by_second_source_count": len(confirmed),
            "confirmed_by_second_source_gross_base_units": str(total(confirmed)),
            "unmatched_count": len(payments) - len(confirmed),
        },
        "rails": counted_rows, "sample_receipts": receipts,
        "explorer_cross_checks": [explorer[k] for k in map(payment_key, payments) if k in explorer],
        "f02": _f02(t, day_from, last),
    }
    return {"snapshot": seal(snapshot), "proof": seal(proof), "case": _case(t, captured, payments, calls, last)}


def _snapshot(captured: str, documents: Dict[str, Any], payments: List[Payment], pinned: Dict[str, Any],
              epochs: Dict[str, int], last: int) -> Dict[str, Any]:
    atto = sum(to_atto_usd(int(r["gross_base_units"]), r["token_decimals"]) for r in payments)
    overlap = [r for r in payments if r["payer_equals_operator"]]
    payers = group(payments, "payer")
    gross = total(payments)
    return {
        "schema": "apsidal/q1-snapshot/v1", "captured_at": captured, "chain_id": 314,
        "indexer_endpoint": f.INDEXER_URL,
        "quarter": {"q": 1, "start_epoch": quarter_start(1), "end_epoch_exclusive": quarter_start(2),
                    "completed": documents["quarters"][0]["completed"]},
        "range": {"from_epoch": quarter_start(1), "to_epoch": last, "to_utc": epoch_to_utc(last)},
        "pinned_tipset": pinned, "head_epoch": epochs["head"], "finalized_epoch": epochs["finalized"],
        "milestones": quarter_milestones(1), "indexer": documents,
        "summary": {
            "payment_count": len(payments), "gross_base_units": str(gross),
            "net_payee_base_units": str(total(payments, "net_payee_base_units")),
            "operator_commission_base_units": str(total(payments, "operator_commission_base_units")),
            "network_fee_base_units": str(total(payments, "network_fee_base_units")),
            "gross_atto_usd": str(atto), "indexer_volume_atto_usd": documents["volume"]["volumeAttoUsd"],
            "matches_indexer_volume": str(atto) == documents["volume"]["volumeAttoUsd"],
            "tokens": sorted({f"{r['token_symbol']}:{r['token']}" for r in payments}),
            "token_decimals": 6, "rail_count": len({r["rail_id"] for r in payments}),
        },
        "concentration": {
            "top_payer": payers[0]["payer"], "top_payer_gross_base_units": payers[0]["gross_base_units"],
            "top_payer_share_e18": payers[0]["volume_share_e18"],
            "payer_equals_operator_rail_ids": sorted({r["rail_id"] for r in overlap}, key=int),
            "payer_equals_operator_count": len(overlap),
            "payer_equals_operator_gross_base_units": str(total(overlap)),
            "payer_equals_operator_share_e18": str(total(overlap) * DENOM // gross),
            "note": "Address-level facts only. They do not establish common ownership or intent.",
        },
        "rails": group(payments, "rail_id"), "payers": payers, "what_if": standard_what_ifs(payments),
        "payments": payments,
    }


def _f02(t: f.Transport, first: int, last: int) -> Dict[str, Any]:
    before, after = f.parallel(lambda e: f.f02_state(t, e), (first, last + 1))

    def delta(field: str) -> int:
        return int(after[field]) - int(before[field])

    minted, explicit = delta("total_minted_reward_atto"), delta("total_explicit_minted_atto")
    for state in (before, after):
        for stream in state["streams"]:
            record = {k: int(v) for k, v in stream["weight_record"].items()}
            stream["weight_e18_at_epoch"] = str(WeightRecord(**record).at(state["state_epoch"]))
    epochs = after["tipset"]["height"] - before["tipset"]["height"]
    return {
        "from": before, "to": after,
        "delta": {
            "epochs": epochs, "minted_atto": str(minted), "explicit_minted_atto": str(explicit),
            "burn_minted_atto": str(delta("total_burn_minted_atto")),
            "explicit_share_e18": str(explicit * DENOM // minted),
            "mean_minted_per_epoch_atto": str(minted // epochs),
        },
        "service_weight_after_bootstrap_e18": str(W2_AFTER_BOOTSTRAP),
    }


# Rail 2570


def _case(t: f.Transport, captured: str, payments: List[Payment], calls: Dict[str, Any],
          last: int) -> Dict[str, Any]:
    rail = calls[CASE_RAIL]
    view = rail["decoded"]
    declared = f.parallel(lambda ref: f.declaration(t, ref), ("launch", "main"))
    for row in declared:
        row["matches_onchain_operator"] = row["declared_operator"] == view["operator"]
        row["registry_page"] = f.registry_row(t, row["commit"])
        row["status"] = "archived_historical"
    registration = f.explorer_events(t, REGISTRATION_TX)
    declared_events = [e for e in registration["events"] if e["topics"][0].lower() == f.TOPIC_BINDING_DECLARED
                       and decode_address(e["topics"][1]) == view["payer"]
                       and decode_address(e["topics"][2]) == view["operator"]]
    if len(declared_events) != 1:
        raise f.FetchError("registration event for rail 2570 was not found")
    event = declared_events[0]
    binding_epoch = registration["epoch"]
    rows = []
    for row in payments:
        if row["rail_id"] == CASE_RAIL:
            rows.append({k: row[k] for k in (
                "tx_hash", "log_index", "epoch", "payer", "operator", "payee", "gross_base_units",
                "net_payee_base_units", "operator_commission_base_units", "network_fee_base_units", "status",
                "explorer_match")} | {"utc": epoch_to_utc(row["epoch"]),
                                      "before_binding": row["epoch"] < binding_epoch})
    before = [r for r in rows if r["before_binding"]]
    quarter, rail_total, pre = total(payments), total(rows), total(before)
    bound = f.bindings_of(t, [(view["payer"], view[role]) for role in ("operator", "payee")], last)
    calls_of = [{**bound[view["payer"], view[role]], "second_argument_role": role, "status": "rpc_verified"}
                for role in ("operator", "payee")]
    get_rail = {k: rail[k] for k in ("to", "data", "epoch", "result")}
    bundle: Dict[str, Any] = {
        "schema": BUNDLE_SCHEMA, "case_id": "rail-2570-operator-declaration", "rail_id": CASE_RAIL,
        "captured_at": captured, "chain_id": 314, "pinned_epoch": last, "quarter": 1,
        "token": {"symbol": "axlUSDC", "address": view["token"], "decimals": 6},
        "roles": {k: view[k] for k in ("payer", "operator", "payee", "token")},
        "onchain_proof": {
            "rpc_endpoint": f.RPC_URL,
            "get_rail": {**get_rail, "status": "rpc_verified"}, "binding_of": calls_of,
        },
        "declarations": declared,
        "correction": {**f.pull_request(t, 28), "status": "archived_historical"},
        "binding_event": {
            "event": "BindingDeclared", "tx_hash": REGISTRATION_TX, "message_cid": registration["message_cid"],
            "epoch": binding_epoch, "utc": epoch_to_utc(binding_epoch), "topics": event["topics"],
            "orchestrator": decode_address(event["topics"][3]), "source": f.EXPLORER_URL,
            "status": "archived_historical",
        },
        "payments": rows,
        "payment_index": [{"key": payment_key(r), "sha256": sha256_hex(r)} for r in rows],
        "totals": {
            "payment_count": len(rows), "gross_base_units": str(rail_total),
            "network_fee_base_units": str(total(rows, "network_fee_base_units")),
            "before_binding_count": len(before), "before_binding_gross_base_units": str(pre),
            "after_binding_count": len(rows) - len(before),
            "after_binding_gross_base_units": str(rail_total - pre),
        },
        "quarter_rail_totals": [{k: g[k] for k in ("rail_id", "payment_count", "gross_base_units")}
                                for g in group(payments, "rail_id")],
        "scenarios": {
            "full_q1": {
                "gross_base_units": str(quarter), "status": "indexer_only", "normative": True,
                "rpc_verified_gross_base_units": str(total([r for r in payments if r["status"] == "rpc_verified"])),
                "rule": "FIP-0118 section 2.2 back-cover: a registration before the cutoff also covers the pair's "
                        "unbound past inside the same quarter."},
            "post_binding_only": {
                "gross_base_units": str(quarter - pre), "status": "scenario_model", "normative": False,
                "rule": "Counts rail 2570 only from the registration epoch. Shown to size a common join error."},
            "exclude_rail_2570": {
                "gross_base_units": str(quarter - rail_total), "status": "scenario_model", "normative": False,
                "rule": "Removes rail 2570 entirely, as a match on the declared launch operator would."},
        },
    }
    bundle["objection_markdown"] = objection_markdown(bundle)
    return seal(bundle)


def declaration_diff(bundle: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Declared operator per governance ref against the operator returned by getRail."""
    onchain = bundle["roles"]["operator"]
    return [{"ref": d["ref"], "commit": d["commit"], "declared_operator": d["declared_operator"],
             "onchain_operator": onchain, "matches": d["declared_operator"] == onchain,
             "declared_address_is_payee": d["declared_operator"] == bundle["roles"]["payee"]}
            for d in bundle["declarations"]]


def objection_markdown(bundle: Dict[str, Any]) -> str:
    """Issue text for a report under section 4.4 of the governance runbook."""
    roles, totals, event = bundle["roles"], bundle["totals"], bundle["binding_event"]
    proof, scenarios = bundle["onchain_proof"], bundle["scenarios"]
    lines = [
        f"# Declaration discrepancy: operator of rail {bundle['rail_id']}", "",
        "Report type: community report under runbook section 4.4.4, for the evidence process in 4.4.2 and 4.4.5.",
        f"Quarter: {bundle['quarter']}. Chain id: {bundle['chain_id']}. State read at epoch "
        f"{bundle['pinned_epoch']}.", "",
        "## Pair and claim", "",
        f"- Payer: `{roles['payer']}`", f"- Operator returned by `getRail`: `{roles['operator']}`",
        f"- Payee returned by `getRail`: `{roles['payee']}`",
        f"- Orchestrator bound to (payer, operator): `{proof['binding_of'][0]['bound_to']}`", "",
        "The declaration and the on-chain rail name different operators on at least one published branch.", "",
        "| Branch | Commit | Declared operator | Matches getRail |", "| :-- | :-- | :-- | :-- |",
    ]
    for row in declaration_diff(bundle):
        note = "yes" if row["matches"] else ("no, this is the payee" if row["declared_address_is_payee"] else "no")
        lines.append(f"| `{row['ref']}` | `{row['commit'][:12]}` | `{row['declared_operator']}` | {note} |")
    correction = bundle["correction"]
    lines += [
        "", f"Pull request #{correction['number']} corrected `{correction['base']}` on {correction['merged_at']}.", "",
        "## Affected payments", "",
        f"The pair was registered at epoch {event['epoch']} ({event['utc']}), transaction `{event['tx_hash']}`. "
        f"{totals['before_binding_count']} of {totals['payment_count']} payments on this rail settled earlier and "
        f"total {units(totals['before_binding_gross_base_units'])} {bundle['token']['symbol']}.", "",
        "| Epoch | Transaction | Log | Gross amount | Evidence |", "| --: | :-- | --: | --: | :-- |",
    ]
    for row in bundle["payments"]:
        if row["before_binding"]:
            source = row["status"] + (", explorer match" if row["explorer_match"] else "")
            lines.append(f"| {row['epoch']} | `{row['tx_hash']}` | {row['log_index']} | "
                         f"{units(row['gross_base_units'])} | {source} |")
    lines += [
        "", "FIP-0118 section 2.2 lets a timely registration cover the pair's unbound past in the same quarter, "
        "so these payments count for the registrant.", "",
        "## Reconciliation", "", "| Reading | Quarter total | Status |", "| :-- | --: | :-- |",
    ]
    labels = {"full_q1": "FIP-0118 back-cover applied", "post_binding_only": "Only from the registration epoch",
              "exclude_rail_2570": "Rail excluded"}
    for name, label in labels.items():
        lines.append(f"| {label} | {units(scenarios[name]['gross_base_units'])} | {scenarios[name]['status']} |")
    lines += [
        "", "## Requested action", "",
        "1. Update the operator address on the stale branch to the on-chain value, or state why it differs.",
        "2. Confirm that the quarterly recomputation uses the on-chain operator and the back-cover rule.",
        "3. Record the outcome and reason on this issue, as section 4.4.2 describes.", "",
        "## Scope", "",
        "The on-chain binding already names the operator returned by `getRail`. This report concerns published "
        "documentation. It does not dispute the validity of any payment and makes no statement about intent.", "",
        "## Reproduce", "", "```text", "python3 -m apsidal verify --bundle data/case_2570_bundle.json",
        f"eth_call to={proof['get_rail']['to']} data={proof['get_rail']['data']} block={hex(bundle['pinned_epoch'])}",
        f"eth_call to={proof['binding_of'][0]['to']} data={proof['binding_of'][0]['data']} "
        f"block={hex(bundle['pinned_epoch'])}", "```", "",
    ]
    return "\n".join(lines)

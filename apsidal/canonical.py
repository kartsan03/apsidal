"""Canonical JSON, SHA-256 digests and structural verification of receipt bundles.

Canonical form: UTF-8 JSON, object keys sorted, separators "," and ":", no float
anywhere, non-ASCII characters written literally. Amounts are decimal strings, so a
JavaScript client reproduces the same bytes without any number formatting rules.
"""

import copy
import hashlib
import json
import re
from typing import Any, Dict, List, Optional

MAX_SAFE_INTEGER = 2**53 - 1
BUNDLE_SCHEMA = "apsidal/case-bundle/v1"
STATUS_TAGS = ("rpc_verified", "indexer_only", "archived_historical", "scenario_model")

_AMOUNT = re.compile(r"^(0|[1-9][0-9]*)$")
_ADDRESS = re.compile(r"^0x[0-9a-f]{40}$")
ZERO_ADDRESS = "0x" + "0" * 40


class CanonicalError(ValueError):
    """The value has no canonical form."""


def _check(value: Any, path: str) -> None:
    if value is None or isinstance(value, (bool, str)):
        return
    if isinstance(value, int):
        if abs(value) > MAX_SAFE_INTEGER:
            raise CanonicalError(f"{path or '/'}: integer above 2^53-1, use a decimal string")
        return
    if isinstance(value, list):
        for i, item in enumerate(value):
            _check(item, f"{path}/{i}")
        return
    if isinstance(value, dict):
        for key, item in value.items():
            if not isinstance(key, str) or not key.isascii():
                raise CanonicalError(f"{path or '/'}: object keys must be ASCII strings")
            _check(item, f"{path}/{key}")
        return
    raise CanonicalError(f"{path or '/'}: {type(value).__name__} is not allowed")


def canonical_bytes(value: Any) -> bytes:
    _check(value, "")
    text = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    return text.encode("utf-8")


def sha256_hex(value: Any) -> str:
    return hashlib.sha256(canonical_bytes(value)).hexdigest()


def bundle_digest(bundle: Dict[str, Any]) -> str:
    """Digest of the bundle without its own top-level `digest` member."""
    return sha256_hex({k: v for k, v in bundle.items() if k != "digest"})


def seal(document: Dict[str, Any]) -> Dict[str, Any]:
    sealed = copy.deepcopy({k: v for k, v in document.items() if k != "digest"})
    sealed["digest"] = {
        "algorithm": "sha256",
        "canonicalization": "apsidal/canonical-json/v1",
        "excludes": ["/digest"],
        "sha256": bundle_digest(sealed),
    }
    return sealed


def decode_rail_view(raw: str) -> Dict[str, Any]:
    """Decode the 12 static words returned by FilecoinPayV1.getRail(uint256)."""
    body = raw[2:]
    if len(body) != 12 * 64:
        raise ValueError("getRail must return 12 words")
    words = [body[i : i + 64] for i in range(0, len(body), 64)]
    address = ["0x" + w[24:].lower() for w in words]
    number = [str(int(w, 16)) for w in words]
    return {
        "token": address[0], "payer": address[1], "payee": address[2], "operator": address[3],
        "validator": address[4], "payment_rate": number[5], "lockup_period": number[6],
        "lockup_fixed": number[7], "settled_up_to": number[8], "end_epoch": number[9],
        "commission_rate_bps": number[10], "service_fee_recipient": address[11],
    }


def decode_address(raw: str) -> str:
    if len(raw) != 66:
        raise ValueError("expected one ABI word")
    return "0x" + raw[-40:].lower()


def payment_key(payment: Dict[str, Any]) -> str:
    return f"{payment['tx_hash']}:{payment['log_index']}"


class _Mismatch(Exception):
    def __init__(self, path: str, expected: Any, actual: Any, reason: str) -> None:
        super().__init__(reason)
        self.detail = {"path": path, "expected": expected, "actual": actual, "reason": reason}


def _expect(path: str, expected: Any, actual: Any, reason: str) -> None:
    if expected != actual:
        raise _Mismatch(path, expected, actual, reason)


def _amount(value: Any, path: str) -> int:
    if not isinstance(value, str) or not _AMOUNT.match(value):
        raise _Mismatch(path, "decimal integer string", value, "amount is not a canonical integer string")
    return int(value)


def _roles(bundle: Dict[str, Any], checks: List[Dict[str, Any]]) -> None:
    roles, proof = bundle["roles"], bundle["onchain_proof"]
    onchain = decode_rail_view(proof["get_rail"]["result"])
    for field in ("payer", "operator", "payee", "token"):
        ok = roles[field] == onchain[field]
        checks.append({"check": f"roles.{field} equals getRail", "ok": ok,
                       "expected": onchain[field], "actual": roles[field]})
    for field in ("payer", "operator", "payee", "token"):
        if not _ADDRESS.match(str(roles[field])):
            raise _Mismatch(f"/roles/{field}", "lowercase 0x address", roles[field], "malformed address")
        _expect(f"/roles/{field}", onchain[field], roles[field],
                f"declared {field} differs from the {field} returned by getRail")
    for i, call in enumerate(proof["binding_of"]):
        bound = decode_address(call["result"])
        role = call["second_argument_role"]
        ok = bound == call["bound_to"] and call["operator"] == onchain[role]
        checks.append({"check": f"bindingOf(payer, {role})", "ok": ok,
                       "expected": bound, "actual": call["bound_to"]})
        _expect(f"/onchain_proof/binding_of/{i}/operator", onchain[role], call["operator"],
                f"bindingOf argument is not the on-chain {role}")
        _expect(f"/onchain_proof/binding_of/{i}/bound_to", bound, call["bound_to"],
                "decoded binding differs from the raw return value")
    topics = [decode_address(topic) for topic in bundle["binding_event"]["topics"][1:]]
    bound_to = decode_address(proof["binding_of"][0]["result"])
    checks.append({"check": "BindingDeclared names the same pair and orchestrator",
                   "ok": topics == [onchain["payer"], onchain["operator"], bound_to],
                   "expected": f"{onchain['payer']},{onchain['operator']},{bound_to}", "actual": ",".join(topics)})
    _expect("/binding_event/topics", [onchain["payer"], onchain["operator"], bound_to], topics,
            "registration event names a different pair or orchestrator")
    for i, row in enumerate(bundle["declarations"]):
        matches = row["declared_operator"] == onchain["operator"]
        checks.append({"check": f"declaration {row['ref']} operator equals getRail", "ok": matches,
                       "expected": onchain["operator"], "actual": row["declared_operator"],
                       "informational": True})
        _expect(f"/declarations/{i}/matches_onchain_operator", matches,
                row["matches_onchain_operator"], "declaration flag is inconsistent with its address")


def _payments(bundle: Dict[str, Any]) -> Dict[str, int]:
    roles, rows, index = bundle["roles"], bundle["payments"], bundle["payment_index"]
    binding_epoch = bundle["binding_event"]["epoch"]
    for i in range(max(len(rows), len(index))):
        want = index[i]["key"] if i < len(index) else None
        have = payment_key(rows[i]) if i < len(rows) else None
        if want == have:
            continue
        missing = want is not None and want not in {payment_key(r) for r in rows}
        raise _Mismatch(f"/payments/{i}", want, have,
                        "payment listed in payment_index is missing" if missing
                        else "payment is not in payment_index at this position")
    totals = {"all": 0, "pre": 0, "fee": 0}
    for i, row in enumerate(rows):
        at = f"/payments/{i}"
        for field in ("payer", "operator", "payee"):
            _expect(f"{at}/{field}", roles[field], row[field], f"payment {field} differs from the rail {field}")
        gross = _amount(row["gross_base_units"], f"{at}/gross_base_units")
        parts = [_amount(row[f], f"{at}/{f}") for f in
                 ("net_payee_base_units", "operator_commission_base_units", "network_fee_base_units")]
        _expect(f"{at}/gross_base_units", str(sum(parts)), row["gross_base_units"],
                "gross amount is not net + operator commission + network fee")
        before = row["epoch"] < binding_epoch
        _expect(f"{at}/before_binding", before, row["before_binding"], "flag disagrees with the binding epoch")
        _expect(at, index[i]["sha256"], sha256_hex(row), "payment row differs from its recorded row digest")
        totals["all"] += gross
        totals["fee"] += parts[2]
        totals["pre"] += gross if before else 0
    return totals


def _totals(bundle: Dict[str, Any], sums: Dict[str, int]) -> Dict[str, Any]:
    rail_id, rows = bundle["rail_id"], bundle["payments"]
    pre_count = sum(r["before_binding"] for r in rows)
    recomputed = {
        "payment_count": len(rows),
        "gross_base_units": str(sums["all"]),
        "network_fee_base_units": str(sums["fee"]),
        "before_binding_count": pre_count,
        "before_binding_gross_base_units": str(sums["pre"]),
        "after_binding_count": len(rows) - pre_count,
        "after_binding_gross_base_units": str(sums["all"] - sums["pre"]),
    }
    for field, value in recomputed.items():
        _expect(f"/totals/{field}", value, bundle["totals"][field], "total differs from the recomputed sum")
    quarter = 0
    for i, rail in enumerate(bundle["quarter_rail_totals"]):
        amount = _amount(rail["gross_base_units"], f"/quarter_rail_totals/{i}/gross_base_units")
        if rail["rail_id"] == rail_id:
            _expect(f"/quarter_rail_totals/{i}/gross_base_units", str(sums["all"]), rail["gross_base_units"],
                    "rail total differs from its payments")
        quarter += amount
    scenarios = {
        "full_q1": quarter,
        "post_binding_only": quarter - sums["pre"],
        "exclude_rail_2570": quarter - sums["all"],
    }
    for name, value in scenarios.items():
        _expect(f"/scenarios/{name}/gross_base_units", str(value),
                bundle["scenarios"][name]["gross_base_units"], "scenario total differs from the recomputed sum")
    return {**recomputed, "scenarios": {k: str(v) for k, v in scenarios.items()}}


def _coverage(bundle: Dict[str, Any]) -> Dict[str, Any]:
    rows = bundle.get("payments") or []
    by_status: Dict[str, Dict[str, Any]] = {}
    matched = 0
    for row in rows:
        entry = by_status.setdefault(str(row.get("status")), {"count": 0, "gross_base_units": 0})
        entry["count"] += 1
        amount = row.get("gross_base_units")
        entry["gross_base_units"] += int(amount) if isinstance(amount, str) and _AMOUNT.match(amount) else 0
        matched += bool(row.get("explorer_match"))
    return {
        "payments": len(rows),
        "explorer_matched": matched,
        "by_status": {k: {"count": v["count"], "gross_base_units": str(v["gross_base_units"])}
                      for k, v in sorted(by_status.items())},
    }


def verify_receipt_bundle(bundle: Dict[str, Any]) -> Dict[str, Any]:
    """Recompute everything a bundle claims and report the first field that disagrees.

    The check is offline. It proves internal consistency against the embedded raw RPC
    results; it does not prove that those results came from the chain.
    """
    from .verifier import objection_markdown

    first: Optional[Dict[str, Any]] = None
    role_checks: List[Dict[str, Any]] = []
    totals: Optional[Dict[str, Any]] = None
    computed: Optional[str] = None
    claimed: Any = None
    try:
        if not isinstance(bundle, dict):
            raise _Mismatch("/", "object", type(bundle).__name__, "bundle is not a JSON object")
        _expect("/schema", BUNDLE_SCHEMA, bundle.get("schema"), "unknown bundle schema")
        digest = bundle.get("digest")
        claimed = digest.get("sha256") if isinstance(digest, dict) else None
        computed = bundle_digest(bundle)
        _roles(bundle, role_checks)
        totals = _totals(bundle, _payments(bundle))
        _expect("/objection_markdown", objection_markdown(bundle), bundle["objection_markdown"],
                "objection text differs from the text rendered from this bundle")
        _expect("/digest/sha256", computed, claimed, "bundle digest differs from the recomputed digest")
    except _Mismatch as error:
        first = error.detail
    except CanonicalError as error:
        first = {"path": str(error).split(":")[0], "expected": "canonical JSON value", "actual": None,
                 "reason": str(error)}
    except (KeyError, IndexError, TypeError, ValueError, AttributeError) as error:
        first = {"path": "/", "expected": "complete bundle", "actual": None,
                 "reason": f"malformed bundle: {type(error).__name__}: {error}"}
    try:
        coverage = _coverage(bundle)
    except (AttributeError, TypeError):
        coverage = {"payments": 0, "explorer_matched": 0, "by_status": {}}
    return {
        "ok": first is None,
        "digest_match": computed is not None and computed == claimed,
        "computed_sha256": computed,
        "claimed_sha256": claimed if isinstance(claimed, str) else None,
        "first_mismatch": first,
        "role_checks": role_checks,
        "coverage_stats": coverage,
        "recomputed_totals": totals,
    }

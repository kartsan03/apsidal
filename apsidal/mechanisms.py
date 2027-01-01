"""Four candidate Phase 2 share rules, stress scenarios and EVM parity vectors.

All four rules end in the same largest-remainder split. They differ in how settled
volume becomes a score. Amounts are 6-decimal base units, shares are 10^-18 units.
The candidate parameters are proposals for comparison, not protocol values.
"""

from dataclasses import asdict, dataclass
from math import isqrt
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .canonical import seal
from .f02_math import (DENOM, EPOCHS_PER_DAY, EPOCHS_PER_QUARTER, FIL, MAX_DIVIDEND, W2_AFTER_BOOTSTRAP,
                       settle, split_shares, to_atto_usd)

USD = 10**6
BPS = 10_000
MECHANISMS = ("raw_fpv", "retention_capped_fpv", "concave_payer_cap", "bonded_quorum_hybrid")
SCALE = 10**12  # Keeps six decimal digits in the integer square root.


@dataclass(frozen=True)
class Params:
    newcomer_cap: int = 3_500 * USD       # retention: new volume credited per orchestrator and quarter
    payer_cap: int = 25_000 * USD         # concave: volume counted per payer
    overlap_credit_bps: int = 2_500       # concave: credit for payer == operator without evidence
    fee_multiple: int = 200               # hybrid: credited volume per unit of network fee (0.5% fee)
    min_bond: int = 1_000 * USD           # hybrid: orchestrator bond needed to receive a share
    quorum: int = 2                       # hybrid: identical evaluator reports needed, out of three
    max_hold_days: int = 30               # hybrid: longest time a dispute may pin the previous map


@dataclass(frozen=True)
class Flow:
    """Volume of one (payer, operator) pair for one orchestrator over a quarter."""

    orchestrator: str
    payer: str
    operator: str
    current: int
    previous: int = 0
    fee: Optional[int] = None
    attested: bool = False  # Evidence accepted for a pair whose payer and operator match.

    @property
    def paid_fee(self) -> int:
        """Network fee: observed, or the Filecoin Pay rate of 0.5% rounded up."""
        return self.fee if self.fee is not None else network_fee(self.current)

    @property
    def overlap(self) -> bool:
        return self.payer == self.operator


def network_fee(amount: int) -> int:
    return (amount * 50 + BPS - 1) // BPS


def _raw(flows: Sequence[Flow], p: Params) -> Tuple[int, int]:
    volume = sum(x.current for x in flows)
    return volume, volume


def _retention(flows: Sequence[Flow], p: Params) -> Tuple[int, int]:
    kept = sum(min(x.current, x.previous) for x in flows)
    new = sum(x.current - min(x.current, x.previous) for x in flows)
    volume = kept + min(new, p.newcomer_cap)
    return volume, volume


def _concave(flows: Sequence[Flow], p: Params) -> Tuple[int, int]:
    by_payer: Dict[str, int] = {}
    for x in flows:
        credit = x.current if x.attested or not x.overlap else x.current * p.overlap_credit_bps // BPS
        by_payer[x.payer] = by_payer.get(x.payer, 0) + credit
    capped = [min(v, p.payer_cap) for v in by_payer.values()]
    return sum(capped), sum(isqrt(v * SCALE) for v in capped)


def _hybrid(flows: Sequence[Flow], p: Params) -> Tuple[int, int]:
    volume = sum(min(x.current, x.paid_fee * p.fee_multiple) for x in flows if x.attested or not x.overlap)
    return volume, volume


_RULES = {"raw_fpv": _raw, "retention_capped_fpv": _retention, "concave_payer_cap": _concave,
          "bonded_quorum_hybrid": _hybrid}


def quorum_vector(reports: Sequence[Sequence[int]], quorum: int = 2) -> Optional[Tuple[int, ...]]:
    """The volume vector reported identically by at least `quorum` evaluators."""
    if quorum * 2 <= len(reports):
        raise ValueError("quorum must be a majority")
    for report in reports:
        if sum(tuple(other) == tuple(report) for other in reports) >= quorum:
            return tuple(report)
    return None


def evaluate(
    mechanism: str,
    orchestrators: Sequence[str],
    flows: Sequence[Flow],
    previous_shares: Sequence[int],
    params: Params = Params(),
    bonds: Optional[Sequence[int]] = None,
    reports: Optional[Sequence[Sequence[int]]] = None,
) -> Dict[str, Any]:
    """Shares under one rule. `orchestrators` is the registry order used for ties.

    `reports` are evaluator score vectors for the hybrid rule. By default the three
    evaluators agree with the score computed from `flows`.
    """
    rule = _RULES[mechanism]
    pairs = [rule([x for x in flows if x.orchestrator == o], params) for o in orchestrators]
    credited, scores = [c for c, _ in pairs], [s for _, s in pairs]
    status = "computed"
    if mechanism == "bonded_quorum_hybrid":
        agreed = quorum_vector(reports if reports is not None else [scores] * 3, params.quorum)
        if agreed is None:
            status = "held_no_quorum"
        else:
            held = bonds if bonds is not None else [params.min_bond] * len(orchestrators)
            scores = [s if b >= params.min_bond else 0 for s, b in zip(agreed, held)]
            credited = list(scores)
    split = split_shares(scores) if status == "computed" else None
    if status == "computed" and split is None:
        status = "held_zero_volume"
    shares = split.shares if split else tuple(previous_shares)
    return {
        "status": status, "credited_base_units": [str(v) for v in credited], "scores": [str(v) for v in scores],
        "shares_e18": [str(s) for s in shares], "bumped_indexes": list(split.bumped) if split else [],
        "credited_total_base_units": str(sum(credited)),
    }


@dataclass(frozen=True)
class PayModel:
    """Constant-rate f02 payout model. The mint rate is measured, then held flat."""

    minted_per_epoch: int
    weight: int = W2_AFTER_BOOTSTRAP
    epochs: int = EPOCHS_PER_QUARTER

    def pay(self, shares: Sequence[int]) -> Tuple[Tuple[int, ...], int]:
        result = settle([(self.epochs, shares)], self.minted_per_epoch, self.weight)
        return result.payouts, result.dust


def with_payouts(result: Dict[str, Any], pay: PayModel) -> Dict[str, Any]:
    shares = [int(s) for s in result["shares_e18"]]
    payouts, dust = pay.pay(shares)
    return {**result, "payouts_atto_fil": [str(v) for v in payouts], "dust_burned_atto_fil": str(dust)}


def attack_economics(cost: int, reward_with: int, reward_without: int) -> Dict[str, Any]:
    """Compare the network fee of added volume with the extra FIL it earns.

    The breakeven price needs no oracle: it is the USD price of 1 FIL, in micro-USD,
    at which extra reward equals the fee. The ratio is quoted at 1 USD per FIL and
    scales inversely with the price.
    """
    gain = reward_with - reward_without
    profitable = gain > 0
    return {
        "added_volume_fee_base_units": str(cost), "marginal_reward_atto_fil": str(gain),
        "breakeven_micro_usd_per_fil": str(-(-cost * FIL // gain)) if profitable else None,
        "cost_to_reward_ratio_e18_at_1_usd_per_fil": str(cost * FIL * DENOM // (gain * USD)) if profitable else None,
    }


# Synthetic flows


def _book(orchestrator: str, count: int, each: int, previous: Optional[int] = None) -> List[Flow]:
    """`count` independent payers of one orchestrator, each settling `each` USD."""
    return [Flow(orchestrator, f"{orchestrator}-payer-{i:02d}", f"{orchestrator}-operator", each * USD,
                 (each if previous is None else previous) * USD) for i in range(count)]


def _even(count: int) -> Tuple[int, ...]:
    return split_shares([1] * count).shares  # type: ignore[union-attr]


def _compare(names: Sequence[str], flows: Sequence[Flow], previous: Sequence[int], pay: PayModel,
             honest: Optional[Sequence[Flow]] = None, attacker: int = 0) -> Dict[str, Any]:
    out = {}
    for mechanism in MECHANISMS:
        result = with_payouts(evaluate(mechanism, names, flows, previous), pay)
        if honest is not None:
            base = with_payouts(evaluate(mechanism, names, honest, previous), pay)
            cost = sum(x.paid_fee for x in flows) - sum(x.paid_fee for x in honest)
            result["without_added_volume"] = {k: base[k] for k in ("status", "shares_e18", "payouts_atto_fil")}
            result["economics"] = attack_economics(cost, int(result["payouts_atto_fil"][attacker]),
                                                   int(base["payouts_atto_fil"][attacker]))
        out[mechanism] = result
    return out


def _flow_rows(flows: Sequence[Flow]) -> List[Dict[str, Any]]:
    return [{"orchestrator": x.orchestrator, "payer": x.payer, "operator": x.operator,
             "current_base_units": str(x.current), "previous_base_units": str(x.previous),
             "network_fee_base_units": str(x.paid_fee), "attested": x.attested} for x in flows]


def _scenario(title: str, names: Sequence[str], flows: Sequence[Flow], previous: Sequence[int], pay: PayModel,
              findings: Sequence[str], **extra: Any) -> Dict[str, Any]:
    honest, attacker = extra.pop("honest", None), extra.pop("attacker", 0)
    return {"title": title, "status": "scenario_model", "orchestrators": list(names),
            "previous_shares_e18": [str(s) for s in previous], "flows": _flow_rows(flows),
            "mechanisms": _compare(names, flows, previous, pay, honest, attacker), "notes": list(findings), **extra}


def stress_scenarios(pay: PayModel) -> Dict[str, Any]:
    healthy = _book("alpha", 10, 3_000) + _book("beta", 8, 2_500) + _book("gamma", 5, 2_000)
    s1 = _scenario("Three orchestrators with repeat payers", ("alpha", "beta", "gamma"), healthy, _even(3), pay,
                   ["Every payer returns with the same volume, so retention leaves the raw split unchanged."])

    whale = [Flow("alpha", "alpha-payer-00", "alpha-operator", 100_000 * USD, 0)]
    others = _book("beta", 10, 1_500) + _book("gamma", 10, 1_500)
    s2 = _scenario("One new payer supplies most of the volume", ("alpha", "beta", "gamma"), whale + others,
                   _even(3), pay,
                   ["The large payer may be a real customer. The scenario measures sensitivity, not intent."])

    base = _book("alpha", 4, 2_500) + _book("beta", 8, 2_500) + _book("gamma", 8, 2_500)
    cycled = Flow("alpha", "alpha-self", "alpha-self", 50_000 * USD, 0)
    s3 = _scenario("Self-payment with payer equal to operator", ("alpha", "beta", "gamma"), base + [cycled],
                   _even(3), pay,
                   ["Principal is assumed to return to the sender, so the 0.5% network fee is the only cost.",
                    "The address equality check is trivial to avoid. S4 repeats the volume with distinct addresses."],
                   honest=base, attacker=0)

    def spread(count: int) -> List[Flow]:
        amount, extra = divmod(50_000 * USD, count)
        return [Flow("alpha", f"alpha-split-{i:03d}", "alpha-operator", amount + (i < extra), 0)
                for i in range(count)]

    sweep = []
    for count in (1, 5, 25, 100):
        rules = _compare(("alpha", "beta", "gamma"), base + spread(count), _even(3), pay, base, 0)
        sweep.append({"addresses": count, "alpha_share_e18": {m: r["shares_e18"][0] for m, r in rules.items()},
                      "breakeven_micro_usd_per_fil": {m: r["economics"]["breakeven_micro_usd_per_fil"]
                                                      for m, r in rules.items()}})
    s4 = _scenario("The same volume split across 25 addresses", ("alpha", "beta", "gamma"), base + spread(25),
                   _even(3), pay,
                   ["Square-root weighting rewards address splitting, so it needs a cost per identity.",
                    "The linear and retention rules do not change when one orchestrator splits addresses.",
                    "The hybrid rule sees no overlap here and counts the volume. Fees and evidence remain."],
                   honest=base, attacker=0, address_split_sweep=sweep)

    incumbents = _book("alpha", 8, 5_000) + _book("beta", 10, 2_500)
    ramp, history = [], 0
    for quarter in (1, 2, 3):
        flows = incumbents + _book("gamma", 8, 2_500, history)
        prior = split_shares([40_000, 25_000, 0]).shares  # type: ignore[union-attr]
        ramp.append({"newcomer_quarter": quarter, "newcomer_share_e18": {
            m: evaluate(m, ("alpha", "beta", "gamma"), flows, prior)["shares_e18"][2] for m in MECHANISMS}})
        history = 2_500
    s6 = _scenario("A new orchestrator with eight real payers", ("alpha", "beta", "gamma"),
                   incumbents + _book("gamma", 8, 2_500, 0),
                   split_shares([40_000, 25_000, 0]).shares, pay,  # type: ignore[union-attr]
                   ["Retention delays full credit for a real newcomer by one quarter.",
                    "All rules agree again from the newcomer's second quarter, except the concave rule."],
                   newcomer_ramp=ramp)
    return {"S1_healthy_3_orch": s1, "S2_single_whale_capture": s2, "S3_self_payment_wash": s3,
            "S4_sybil_address_split": s4, "S5_delayed_indexer_omission_days_1_to_90": delay_scenario(pay),
            "S6_honest_newcomer_ramp": s6}


# Confirmation delay


def misallocated(segments: Sequence[Tuple[int, Sequence[int]]], correct: Sequence[int], pay: PayModel) -> int:
    """attoFIL paid to the wrong recipient, summed segment by segment.

    Opposite errors in two segments do not cancel, because paid rewards are not clawed back.
    """
    wrong = 0
    for epochs, shares in segments:
        paid = settle([(epochs, shares)], pay.minted_per_epoch, pay.weight).payouts
        due = settle([(epochs, correct)], pay.minted_per_epoch, pay.weight).payouts
        wrong += sum(max(0, d - p) for p, d in zip(paid, due))
    return wrong


def delay_curve(truth: Sequence[int], incomplete: Sequence[int], previous: Sequence[int],
                pay: PayModel, max_hold_days: int = Params().max_hold_days) -> Dict[str, Any]:
    """Misallocated FIL when confirmation takes d days.

    Immediate: the incomplete map binds at once and stands for the whole pay window,
    because bound values are final. Hold: the previous map pays for d days, then the
    complete map pays for the rest. Bounded hold: the previous map pays for at most
    `max_hold_days`, the incomplete map from then until confirmation, then the complete map.
    """
    good, bad = split_shares(truth), split_shares(incomplete)
    if good is None or bad is None:
        raise ValueError("both volume vectors must be non-zero")

    immediate = misallocated([(pay.epochs, bad.shares)], good.shares, pay)
    days, breakeven, bounded_breakeven = [], None, None
    for day in range(1, 91):
        held = day * EPOCHS_PER_DAY
        hold = misallocated([(held, previous), (pay.epochs - held, good.shares)], good.shares, pay)
        if breakeven is None and hold >= immediate:
            breakeven = day
        pinned = min(day, max_hold_days) * EPOCHS_PER_DAY
        bounded = misallocated([(pinned, previous), (held - pinned, bad.shares),
                                (pay.epochs - held, good.shares)], good.shares, pay)
        if bounded_breakeven is None and bounded >= immediate:
            bounded_breakeven = day
        days.append({"day": day, "hold_misallocated_atto_fil": str(hold),
                     "bounded_hold_misallocated_atto_fil": str(bounded),
                     "immediate_misallocated_atto_fil": str(immediate)})
    return {"truth_shares_e18": [str(s) for s in good.shares], "incomplete_shares_e18": [str(s) for s in bad.shares],
            "breakeven_day": breakeven, "bounded_hold_breakeven_day": bounded_breakeven,
            "max_hold_days": max_hold_days, "days": days}


def delay_scenario(pay: PayModel) -> Dict[str, Any]:
    names = ("alpha", "beta", "gamma")
    truth = [60_000 * USD, 30_000 * USD, 10_000 * USD]
    previous = [50 * 10**16, 35 * 10**16, 15 * 10**16]
    omitted = 8_000 * USD
    incomplete = [truth[0], truth[1] - omitted, truth[2]]
    sensitivity = []
    for usd in (2_000, 4_000, 6_000, 8_000, 10_000, 12_000, 15_000):
        curve = delay_curve(truth, [truth[0], truth[1] - usd * USD, truth[2]], previous, pay)
        sensitivity.append({"omitted_base_units": str(usd * USD), "breakeven_day": curve["breakeven_day"]})
    flows = [Flow(n, f"{n}-payer", f"{n}-operator", v, v) for n, v in zip(names, incomplete)]
    rules = {}
    for mechanism in MECHANISMS:
        if mechanism == "bonded_quorum_hybrid":
            result = evaluate(mechanism, names, flows, previous, reports=[truth, truth, incomplete])
            result["evaluator_reports"] = "two complete, one incomplete"
        else:
            result = evaluate(mechanism, names, flows, previous)
        rules[mechanism] = with_payouts(result, pay)
    split_reports = [truth, incomplete, [truth[0], truth[1], 0]]
    disputed = evaluate("bonded_quorum_hybrid", names, flows, previous, reports=split_reports)
    return {
        "title": "An indexer omits one settled payment", "status": "scenario_model", "orchestrators": list(names),
        "previous_shares_e18": [str(s) for s in previous], "truth_base_units": [str(v) for v in truth],
        "incomplete_base_units": [str(v) for v in incomplete], "omitted_base_units": str(omitted),
        "flows": _flow_rows(flows), "mechanisms": rules,
        "hybrid_without_quorum": {**with_payouts(disputed, pay), "evaluator_reports": "three different vectors"},
        **delay_curve(truth, incomplete, previous, pay), "breakeven_sensitivity": sensitivity,
        "notes": ["Holding wins before the breakeven day and loses from that day on.",
                  "The breakeven day depends on how far the previous map is from the complete one.",
                  f"The hybrid candidate bounds a hold at {Params().max_hold_days} days. After that the unconfirmed "
                  "map pays until confirmation. A null breakeven day was not reached within 90 days."],
    }


# Quarter 1 payments


def quarter_flows(payments: Sequence[Dict[str, Any]], by_operator: bool = False) -> List[Flow]:
    """Quarter 1 has no preceding measured quarter, so every previous volume is zero."""
    sums: Dict[Tuple[str, str, str], List[int]] = {}
    for row in payments:
        owner = f"operator:{row['operator']}" if by_operator else row["orchestrator"]
        entry = sums.setdefault((owner, row["payer"], row["operator"]), [0, 0])
        entry[0] += int(row["gross_base_units"])
        entry[1] += int(row["network_fee_base_units"])
    return [Flow(*key, current=v[0], fee=v[1]) for key, v in sorted(sums.items())]


def real_quarter(snapshot: Dict[str, Any], pay: PayModel) -> Dict[str, Any]:
    payments, what_if = snapshot["payments"], snapshot["what_if"]
    registry = [o["id"].lower() for o in snapshot["indexer"]["service_orchestrators"]]
    out = {}
    for name, summary in what_if.items():
        excluded = summary["excludes"]
        kept = [r for r in payments if r["payer"] not in excluded.get("payers", [])
                and r["rail_id"] not in excluded.get("rails", [])]
        rules = _compare(registry, quarter_flows(kept), _even(len(registry)), pay)
        for result in rules.values():
            result["credited_would_meet_q2_gate"] = \
                int(result["credited_total_base_units"]) >= int(summary["q2_gate_target_base_units"])
        out[name] = {**summary, "orchestrators": registry, "mechanisms": rules}
    operators = sorted({f"operator:{r['operator']}" for r in payments})
    return {
        "status": "indexer_only", "source": "data/mainnet_q1_snapshot.json",
        "source_sha256": snapshot["digest"]["sha256"], "scenarios": out,
        "operator_counterfactual": {
            "status": "scenario_model", "orchestrators": operators,
            "mechanisms": _compare(operators, quarter_flows(payments, True), _even(len(operators)), pay),
            "note": "Treats each operator address as a separate orchestrator. No such registration exists.",
        },
        "notes": [
            "One orchestrator is admitted, so any positive score gives it the whole share map.",
            "The rules change credited volume, which is what a gate would read. The first gate check follows Q2.",
            "The retention rule's newcomer cap equals the first gate target, so its credited total meets that target "
            "exactly here. A deployment should let the gate read raw volume.",
            "No evidence review of payer == operator pairs has been published, so none is marked attested.",
        ],
    }


# EVM parity


def _vector(identity: str, purpose: str, volumes: Sequence[int], previous: Optional[Sequence[int]] = None,
            bonds: Optional[Sequence[int]] = None, reports: Optional[Sequence[Sequence[int]]] = None) -> Dict[str, Any]:
    count, floor = len(volumes), 1_000 * DENOM
    old = tuple(previous) if previous is not None else _even(count)
    held = list(bonds) if bonds is not None else [floor] * count
    votes = [list(r) for r in reports] if reports is not None else [list(volumes)] * 3
    agreed = quorum_vector(votes)
    effective = [v if b >= floor else 0 for v, b in zip(agreed, held)] if agreed else None
    split = split_shares(effective) if effective is not None else None
    status = "held_no_quorum" if agreed is None else "computed" if split else "held_zero_volume"
    return {
        "id": identity, "purpose": purpose, "volumes": [str(v) for v in volumes],
        "bonds": [str(b) for b in held], "min_bond": str(floor),
        "evaluator_reports": [[str(v) for v in r] for r in votes], "quorum": 2,
        "previous_shares": [str(s) for s in old],
        "expected_quorum_volumes": [str(v) for v in agreed] if agreed else None,
        "expected_effective_volumes": [str(v) for v in effective] if effective is not None else None,
        "expected_status": status, "expected_shares": [str(s) for s in (split.shares if split else old)],
        "expected_remainders": [str(r) for r in split.remainders] if split else None,
        "expected_tie_break_winners": list(split.bumped) if split else [],
        "expected_share_sum": str(sum(split.shares if split else old)),
    }


def evm_test_vectors(snapshot: Dict[str, Any]) -> List[Dict[str, Any]]:
    real = int(snapshot["summary"]["gross_atto_usd"])
    by_operator: Dict[str, int] = {}
    for row in snapshot["payments"]:
        by_operator[row["operator"]] = by_operator.get(row["operator"], 0) + \
            to_atto_usd(int(row["gross_base_units"]), row["token_decimals"])
    prior3 = (50 * 10**16, 35 * 10**16, 15 * 10**16)
    dissent = [5 * DENOM, 3 * DENOM, 3 * DENOM]
    truth = [60_000 * DENOM, 30_000 * DENOM, 10_000 * DENOM]
    return [
        _vector("V01_q1_single_orchestrator", "Quarter 1 total in atto-USD, one recipient", [real]),
        _vector("V02_q1_operator_counterfactual", "Quarter 1 volume by operator address, sorted",
                [by_operator[k] for k in sorted(by_operator)]),
        _vector("V03_six_way_tie", "Equal remainders: four spare units go to indexes 0 to 3", [DENOM] * 6),
        _vector("V04_distinct_remainders", "Order follows the remainder, not the volume", [1, 2, 4]),
        _vector("V05_zero_entry", "A zero volume keeps a zero share", [0, 7 * DENOM, 0, 11 * DENOM, 13 * DENOM]),
        _vector("V06_all_zero_holds", "No volume: the previous map stands", [0, 0, 0], prior3),
        _vector("V07_underbonded_excluded", "An orchestrator below the minimum bond scores zero",
                [5 * DENOM, 3 * DENOM, 2 * DENOM], prior3, [1_000 * DENOM, 1_000 * DENOM - 1, 1_000 * DENOM]),
        _vector("V08_two_of_three_quorum", "One dissenting evaluator is outvoted", truth, prior3, None,
                [truth, [60_000 * DENOM, 22_000 * DENOM, 10_000 * DENOM], truth]),
        _vector("V09_no_quorum_holds", "Three different reports: the previous map stands", dissent, prior3, None,
                [dissent, [5 * DENOM, 3 * DENOM, 2 * DENOM], [5 * DENOM, 4 * DENOM, 3 * DENOM]]),
        _vector("V10_uint256_boundary", "Largest dividend that survives 10^18 scaling",
                [MAX_DIVIDEND, 1, MAX_DIVIDEND // 3]),
    ]


def simulate(snapshot: Dict[str, Any], proof: Dict[str, Any], params: Params = Params()) -> Dict[str, Any]:
    pay = PayModel(int(proof["f02"]["delta"]["mean_minted_per_epoch_atto"]))
    pool = settle([(pay.epochs, [DENOM])], pay.minted_per_epoch, pay.weight)
    document = {
        "schema": "apsidal/phase2-mechanisms/v1", "captured_at": snapshot["captured_at"], "chain_id": 314,
        "mechanism_ids": list(MECHANISMS), "parameters": {
            k: str(v) if k in ("newcomer_cap", "payer_cap", "min_bond") else v for k, v in asdict(params).items()},
        "units": {"base_units": "10^-6 USD stablecoin", "shares": "10^-18", "fil": "attoFIL",
                  "scores": "comparable only inside one mechanism"},
        "payout_model": {
            "status": "scenario_model", "minted_per_epoch_atto": str(pay.minted_per_epoch),
            "minted_source": "Mean of TotalMintedReward growth over data/rpc_verification_proof.json f02 window",
            "service_weight_e18": str(pay.weight), "epochs": pay.epochs, "pool_atto_fil": str(pool.accrued),
            "note": "The mint rate is held constant. Actual minting follows network power and win counts.",
        },
        "real_q1": real_quarter(snapshot, pay), "stress": stress_scenarios(pay),
        "evm_test_vectors": evm_test_vectors(snapshot),
        "limits": [
            "Candidate parameters are proposals for comparison. None of them is a protocol value.",
            "On-chain data cannot prove that two addresses have different owners.",
            "Self-payment cost counts only the network fee. Gas, bonds and penalties are excluded.",
        ],
    }
    return seal(document)

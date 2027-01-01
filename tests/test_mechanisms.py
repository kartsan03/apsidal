import unittest

from apsidal.canonical import sha256_hex
from apsidal.f02_math import DENOM, MAX_DIVIDEND, settle, split_shares
from apsidal.mechanisms import (MECHANISMS, USD, Flow, Params, PayModel, attack_economics, evaluate,
                                evm_test_vectors, network_fee, quorum_vector, simulate)

import support

STRESS = ("S1_healthy_3_orch", "S2_single_whale_capture", "S3_self_payment_wash", "S4_sybil_address_split",
          "S5_delayed_indexer_omission_days_1_to_90", "S6_honest_newcomer_ramp")
GATE = 3_500 * USD


def shares(result):
    return [int(s) for s in result["shares_e18"]]


class RuleTests(unittest.TestCase):
    names = ("a", "b")

    def run_rule(self, mechanism, flows, **kwargs):
        return evaluate(mechanism, self.names, flows, (DENOM // 2, DENOM // 2), **kwargs)

    def test_raw_is_linear(self):
        result = self.run_rule("raw_fpv", [Flow("a", "p", "o", 3 * USD), Flow("b", "q", "o", USD)])
        self.assertEqual(shares(result), [75 * 10**16, 25 * 10**16])

    def test_retention_caps_new_volume_per_orchestrator(self):
        flows = [Flow("a", f"p{i}", "o", 3_000 * USD) for i in range(10)] + [Flow("b", "q", "o", 9_000 * USD, 9_000 * USD)]
        self.assertEqual(self.run_rule("retention_capped_fpv", flows)["credited_base_units"],
                         [str(GATE), str(9_000 * USD)])

    def test_concave_caps_payer_and_discounts_overlap(self):
        flows = [Flow("a", "p", "o", 90_000 * USD), Flow("b", "q", "q", 40_000 * USD)]
        self.assertEqual(self.run_rule("concave_payer_cap", flows)["credited_base_units"],
                         [str(25_000 * USD), str(10_000 * USD)])
        attested = [flows[0], Flow("b", "q", "q", 40_000 * USD, attested=True)]
        self.assertEqual(self.run_rule("concave_payer_cap", attested)["credited_base_units"][1], str(25_000 * USD))

    def test_hybrid_needs_fee_bond_and_evidence(self):
        no_fee = [Flow("a", "p", "o", 100 * USD, fee=0), Flow("b", "q", "o", 100 * USD)]
        self.assertEqual(shares(self.run_rule("bonded_quorum_hybrid", no_fee)), [0, DENOM])
        flows = [Flow("a", "p", "o", 100 * USD), Flow("b", "q", "q", 100 * USD)]
        self.assertEqual(shares(self.run_rule("bonded_quorum_hybrid", flows)), [DENOM, 0])
        low = self.run_rule("bonded_quorum_hybrid", [Flow("a", "p", "o", USD), Flow("b", "q", "o", USD)],
                            bonds=[Params().min_bond - 1, Params().min_bond])
        self.assertEqual(shares(low), [0, DENOM])

    def test_hybrid_holds_without_quorum(self):
        flows = [Flow("a", "p", "o", USD), Flow("b", "q", "o", USD)]
        result = self.run_rule("bonded_quorum_hybrid", flows, reports=[[1, 2], [2, 1], [3, 3]])
        self.assertEqual(result["status"], "held_no_quorum")
        self.assertEqual(shares(result), [DENOM // 2, DENOM // 2])

    def test_zero_volume_holds_for_every_rule(self):
        for mechanism in MECHANISMS:
            self.assertEqual(self.run_rule(mechanism, [])["status"], "held_zero_volume")

    def test_quorum(self):
        self.assertEqual(quorum_vector([[1], [2], [1]]), (1,))
        self.assertIsNone(quorum_vector([[1], [2], [3]]))
        with self.assertRaises(ValueError):
            quorum_vector([[1], [1], [2]], 1)

    def test_fee_rounds_up_as_on_chain(self):
        for row in support.case()["payments"]:
            self.assertEqual(network_fee(int(row["gross_base_units"])), int(row["network_fee_base_units"]))

    def test_breakeven_price_equals_cost(self):
        result = attack_economics(250 * USD, 1_000 * DENOM, 0)
        self.assertEqual(result["breakeven_micro_usd_per_fil"], "250000")
        self.assertEqual(result["cost_to_reward_ratio_e18_at_1_usd_per_fil"], str(DENOM // 4))
        self.assertIsNone(attack_economics(1, 5, 5)["breakeven_micro_usd_per_fil"])


class PublishedResultTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = support.mechanisms()

    def results(self):
        for name, scenario in self.data["real_q1"]["scenarios"].items():
            for mechanism, result in scenario["mechanisms"].items():
                yield f"{name}/{mechanism}", result
        for name, scenario in self.data["stress"].items():
            for mechanism, result in scenario["mechanisms"].items():
                yield f"{name}/{mechanism}", result
        for mechanism, result in self.data["real_q1"]["operator_counterfactual"]["mechanisms"].items():
            yield f"operator/{mechanism}", result

    def test_file_is_reproducible(self):
        self.assertEqual(sha256_hex(simulate(support.snapshot(), support.proof())), sha256_hex(self.data))

    def test_all_scenarios_and_rules_present(self):
        self.assertEqual(tuple(self.data["stress"]), STRESS)
        self.assertEqual(set(self.data["real_q1"]["scenarios"]),
                         {"baseline", "drop_top_payer", "drop_self_overlap_rails", "drop_rail_2570"})
        for scenario in [*self.data["stress"].values(), *self.data["real_q1"]["scenarios"].values()]:
            self.assertEqual(tuple(scenario["mechanisms"]), MECHANISMS)

    def test_every_share_map_sums_to_one_and_pays_exactly(self):
        pool = int(self.data["payout_model"]["pool_atto_fil"])
        for name, result in self.results():
            with self.subTest(name=name):
                self.assertEqual(sum(shares(result)), DENOM)
                paid = [int(v) for v in result["payouts_atto_fil"]]
                self.assertEqual(sum(paid) + int(result["dust_burned_atto_fil"]), pool)
                self.assertEqual(paid, [s * pool // DENOM for s in shares(result)])

    def test_drop_top_payer_breaks_the_q2_gate(self):
        scenarios = self.data["real_q1"]["scenarios"]
        self.assertTrue(scenarios["baseline"]["would_meet_q2_gate"])
        self.assertFalse(scenarios["drop_top_payer"]["would_meet_q2_gate"])
        self.assertLess(int(scenarios["drop_top_payer"]["gross_base_units"]), GATE)
        for result in scenarios["drop_top_payer"]["mechanisms"].values():
            self.assertFalse(result["credited_would_meet_q2_gate"])

    def test_healthy_case_is_neutral_for_linear_rules(self):
        rules = self.data["stress"]["S1_healthy_3_orch"]["mechanisms"]
        for mechanism in ("retention_capped_fpv", "bonded_quorum_hybrid"):
            self.assertEqual(rules[mechanism]["shares_e18"], rules["raw_fpv"]["shares_e18"])

    def test_large_new_payer_has_less_effect_under_capped_rules(self):
        rules = self.data["stress"]["S2_single_whale_capture"]["mechanisms"]
        for mechanism in ("retention_capped_fpv", "concave_payer_cap"):
            self.assertLess(shares(rules[mechanism])[0], shares(rules["raw_fpv"])[0])

    def test_self_payment_economics(self):
        rules = self.data["stress"]["S3_self_payment_wash"]["mechanisms"]
        self.assertEqual(rules["raw_fpv"]["economics"]["added_volume_fee_base_units"], str(250 * USD))
        self.assertIsNone(rules["bonded_quorum_hybrid"]["economics"]["breakeven_micro_usd_per_fil"])
        price = {m: int(rules[m]["economics"]["breakeven_micro_usd_per_fil"]) for m in MECHANISMS[:3]}
        self.assertLess(price["raw_fpv"], price["retention_capped_fpv"])

    def test_address_split_effect(self):
        sweep = self.data["stress"]["S4_sybil_address_split"]["address_split_sweep"]
        for mechanism in ("raw_fpv", "retention_capped_fpv", "bonded_quorum_hybrid"):
            self.assertEqual(len({row["alpha_share_e18"][mechanism] for row in sweep}), 1, mechanism)
        concave = [int(row["alpha_share_e18"]["concave_payer_cap"]) for row in sweep]
        self.assertEqual(concave, sorted(set(concave)))

    def test_delay_curve(self):
        s5 = self.data["stress"]["S5_delayed_indexer_omission_days_1_to_90"]
        self.assertEqual([d["day"] for d in s5["days"]], list(range(1, 91)))
        hold = [int(d["hold_misallocated_atto_fil"]) for d in s5["days"]]
        fixed = {int(d["immediate_misallocated_atto_fil"]) for d in s5["days"]}
        self.assertEqual(hold, sorted(hold))
        self.assertEqual(len(fixed), 1)
        day, level = s5["breakeven_day"], fixed.pop()
        self.assertTrue(1 < day < 90)
        self.assertLess(hold[day - 2], level)
        self.assertGreaterEqual(hold[day - 1], level)
        limit = s5["max_hold_days"]
        for row in s5["days"]:
            bounded, full = int(row["bounded_hold_misallocated_atto_fil"]), int(row["hold_misallocated_atto_fil"])
            (self.assertEqual if row["day"] <= limit else self.assertLess)(bounded, full)
        curve = [int(row["bounded_hold_misallocated_atto_fil"]) for row in s5["days"]]
        self.assertEqual(curve, sorted(curve))
        late = s5["bounded_hold_breakeven_day"]
        self.assertGreater(late, day)
        self.assertLess(curve[late - 2], level)
        self.assertGreaterEqual(curve[late - 1], level)
        self.assertEqual(s5["mechanisms"]["bonded_quorum_hybrid"]["shares_e18"], s5["truth_shares_e18"])
        self.assertEqual(s5["mechanisms"]["raw_fpv"]["shares_e18"], s5["incomplete_shares_e18"])
        self.assertEqual(s5["hybrid_without_quorum"]["shares_e18"], s5["previous_shares_e18"])

    def test_newcomer_reaches_full_credit_in_the_second_quarter(self):
        ramp = self.data["stress"]["S6_honest_newcomer_ramp"]["newcomer_ramp"]
        first, second = ramp[0]["newcomer_share_e18"], ramp[1]["newcomer_share_e18"]
        self.assertLess(int(first["retention_capped_fpv"]), int(first["raw_fpv"]))
        self.assertEqual(second["retention_capped_fpv"], second["raw_fpv"])


class EvmVectorTests(unittest.TestCase):
    def test_vectors_follow_the_documented_steps(self):
        vectors = support.mechanisms()["evm_test_vectors"]
        self.assertEqual(vectors, evm_test_vectors(support.snapshot()))
        self.assertEqual(len(vectors), 10)
        for v in vectors:
            with self.subTest(v=v["id"]):
                reports = [[int(x) for x in r] for r in v["evaluator_reports"]]
                agreed = quorum_vector(reports, v["quorum"])
                effective = [x if int(b) >= int(v["min_bond"]) else 0 for x, b in zip(agreed, v["bonds"])] if agreed else []
                split = split_shares(effective) if effective else None
                want = [str(s) for s in split.shares] if split else v["previous_shares"]
                self.assertEqual(v["expected_shares"], want)
                self.assertEqual(v["expected_status"], "computed" if split else
                                 "held_zero_volume" if agreed else "held_no_quorum")
                self.assertEqual(sum(int(s) for s in v["expected_shares"]), DENOM)
                self.assertTrue(all(int(x) <= MAX_DIVIDEND for x in v["volumes"]))
                if split:
                    self.assertEqual(v["expected_tie_break_winners"], list(split.bumped))

    def test_statuses_covered(self):
        found = {v["expected_status"] for v in support.mechanisms()["evm_test_vectors"]}
        self.assertEqual(found, {"computed", "held_zero_volume", "held_no_quorum"})


class PayModelTests(unittest.TestCase):
    def test_matches_f02_settlement(self):
        pay = PayModel(19 * DENOM)
        paid, dust = pay.pay((DENOM // 3, DENOM - DENOM // 3))
        self.assertEqual(sum(paid) + dust, settle([(pay.epochs, (DENOM,))], pay.minted_per_epoch).accrued)

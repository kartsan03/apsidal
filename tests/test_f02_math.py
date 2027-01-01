import random
import unittest

from apsidal.f02_math import (DENOM, EPOCHS_PER_QUARTER, MAX_DIVIDEND, USD, WeightRecord, epoch_to_utc,
                                    gate_target_atto_usd, quarter_milestones, quarter_start, settle, split_shares)


class SplitTests(unittest.TestCase):
    def test_sum_is_exact_for_random_vectors(self):
        rng = random.Random(1)
        for _ in range(3_000):
            volumes = [rng.choice((0, 1, rng.randrange(10**6), rng.randrange(10**30))) for _ in range(rng.randint(1, 64))]
            result = split_shares(volumes)
            if result is None:
                self.assertEqual(sum(volumes), 0)
                continue
            self.assertEqual(sum(result.shares), DENOM)
            for volume, share in zip(volumes, result.shares):
                self.assertIn(share - volume * DENOM // sum(volumes), (0, 1))

    def test_equal_remainders_resolve_to_the_lower_index(self):
        self.assertEqual(split_shares([1, 1, 1]).bumped, (0,))
        self.assertEqual(split_shares([1, 1, 1]).shares, (DENOM // 3 + 1, DENOM // 3, DENOM // 3))
        self.assertEqual(split_shares([5] * 7).bumped, tuple(range(DENOM % 7)))

    def test_larger_remainder_wins_over_index(self):
        result = split_shares([1, 2, 4])
        order = sorted(range(3), key=lambda i: (-result.remainders[i], i))
        self.assertEqual(result.bumped, tuple(order[: len(result.bumped)]))
        self.assertNotEqual(order, [0, 1, 2])

    def test_monotone_in_volume(self):
        rng = random.Random(2)
        for _ in range(500):
            volumes = [rng.randrange(1, 10**24) for _ in range(6)]
            shares = split_shares(volumes).shares
            for i in range(6):
                for j in range(6):
                    if volumes[i] > volumes[j]:
                        self.assertGreaterEqual(shares[i], shares[j])

    def test_zero_vector_keeps_the_old_map(self):
        self.assertIsNone(split_shares([0, 0]))

    def test_range_guards(self):
        split_shares([MAX_DIVIDEND])
        with self.assertRaises(OverflowError):
            split_shares([MAX_DIVIDEND + 1])
        with self.assertRaises(ValueError):
            split_shares([-1, 2])


class SettlementTests(unittest.TestCase):
    def test_conserves_every_atto(self):
        maps = [(1_000, split_shares([1, 1, 1]).shares), (7, split_shares([3, 5, 9]).shares)]
        result = settle(maps, 19_532_275_477_447_072_451)
        self.assertEqual(sum(result.payouts) + result.dust, result.accrued)
        self.assertTrue(0 <= result.dust < 3 * len(maps))

    def test_accrual_floors_each_epoch(self):
        self.assertEqual(settle([(10, [DENOM])], 19, DENOM // 10).accrued, 10)

    def test_malformed_segments(self):
        with self.assertRaises(ValueError):
            settle([(1, [DENOM]), (1, [DENOM, 0])], 1)


class CalendarTests(unittest.TestCase):
    def test_quarter_one_deadlines(self):
        found = {m["id"]: m["utc"] for m in quarter_milestones(1)}
        self.assertEqual(found, {
            "quarter_start": "2026-10-19T13:00:00Z", "late_registration_cutoff": "2027-01-11T20:27:00Z",
            "quarter_end": "2027-01-18T20:27:00Z", "posting_close": "2027-01-21T20:27:00Z",
            "finalization": "2027-01-28T20:27:00Z"})

    def test_epoch_clock(self):
        self.assertEqual(epoch_to_utc(0), "2020-08-24T22:00:00Z")

    def test_gate_ladder(self):
        self.assertEqual(gate_target_atto_usd(0), 3_500 * USD)
        self.assertEqual(gate_target_atto_usd(1), 9_450 * USD)
        self.assertEqual(gate_target_atto_usd(2), 25_515 * USD)

    def test_bootstrap_weight_reaches_ten_percent_within_quarter_one(self):
        record = WeightRecord(5 * 10**16, 190_132_864_846, 6_470_280, 5 * 10**16, 10**17)
        self.assertEqual(record.at(6_470_280), 5 * 10**16)
        self.assertLess(record.at(6_470_280 + EPOCHS_PER_QUARTER - 1), 10**17)
        self.assertEqual(record.at(quarter_start(2)), 10**17)
        self.assertEqual(record.at(quarter_start(3)), 10**17)

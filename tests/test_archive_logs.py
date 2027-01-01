"""Offline Blockscout samples from 1 January 2027, including the repeated binding query."""

import json
import unittest
from unittest.mock import Mock

import support
from apsidal import archive_logs as archive, fetcher as f
from apsidal.canonical import canonical_bytes, payment_key

LOGS = json.loads((support.ROOT / "tests/fixtures/blockscout.json").read_text())
SETTLED, *BINDINGS, ONCE = LOGS


class ArchiveTests(unittest.TestCase):
    def test_october_22_matches_case_and_rpc_format(self):
        case = support.case()
        row = archive.decode_log(SETTLED)
        self.assertEqual(row["event"], "RailSettled")
        self.assertEqual((row["epoch"], row["log_index"], row["rail_id"]), (6479538, 2, "2570"))
        self.assertEqual([row[k + "_base_units"] for k in ("gross", "net_payee", "operator_commission", "network_fee")],
                         ["2310756789", "2299203005", "0", "11553784"])
        expected = dict(case["payments"][0], rail_id=case["rail_id"], event="RailSettled")
        self.assertEqual(row, {k: expected[k] for k in row})
        rpc = f.decode_payment_log(SETTLED)
        self.assertEqual(rpc, {k: row[k] for k in rpc})
        report = archive.reconcile_payments([expected], [row])
        self.assertEqual(report["matched_count"], 1)
        self.assertEqual(report["matched_gross_base_units"], "2310756789")
        self.assertEqual(report["matched_network_fee_base_units"], "11553784")

    def test_all_three_bindings_in_execution_order(self):
        case, snapshot = support.case(), support.snapshot()
        rows = [archive.decode_log(log) for log in BINDINGS]
        self.assertEqual([(r["epoch"], r["log_index"]) for r in rows], [(6534506, 10), (6534506, 11), (6623784, 136)])
        self.assertEqual(rows[0]["tx_hash"], case["binding_event"]["tx_hash"])
        self.assertEqual(rows[0]["epoch"], case["binding_event"]["epoch"])
        self.assertEqual(rows[0]["tx_hash"], rows[1]["tx_hash"])
        for row, rail in zip(rows, ["2570", "3572", "3580"]):
            self.assertEqual(row["event"], "BindingDeclared")
            payment = next(p for p in snapshot["payments"] if p["rail_id"] == rail)
            for role in ("payer", "operator", "orchestrator"):
                self.assertEqual(row[role], payment[role])
            self.assertEqual(row["orchestrator"], case["binding_event"]["orchestrator"])

    def test_one_time_matches_rail_3546(self):
        row = archive.decode_log(ONCE)
        self.assertEqual(row["event"], "RailOneTimePaymentProcessed")
        payment = next(p for p in support.snapshot()["payments"] if p["rail_id"] == "3546")
        self.assertEqual(archive.reconcile_payments([payment], [row])["matched_count"], 1)
        self.assertEqual(row["gross_base_units"], "194522614")

    def test_large_integers_stay_exact(self):
        value = 2**240 + 1
        log = dict(ONCE, data="0x" + f.word(value) + f.word(1) + f.word(2),
                   topics=[f.TOPIC_ONE_TIME, "0x" + f.word(value)])
        row = archive.decode_log(log)
        self.assertEqual(row["gross_base_units"], str(value + 3))
        self.assertEqual(row["rail_id"], str(value))
        self.assertEqual(json.loads(canonical_bytes(row)), row)

    def test_rejects_bad_positions_emitters_topics_and_data(self):
        for changes in (dict(blockNumber=1.5), dict(logIndex="0x20000000000000"), dict(removed=True),
                        dict(transactionHash="0x01"), dict(address=f.SRA), dict(data=SETTLED["data"][:-2]),
                        dict(data="0x" + "g"*320), dict(topics=[f.TOPIC_RAIL_SETTLED, None]),
                        dict(topics=SETTLED["topics"][:2] + [f.TOPIC_ONE_TIME]), dict(topics=[])):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                archive.decode_log(dict(SETTLED, **changes))
        with self.assertRaises(ValueError):
            archive.decode_log(dict(BINDINGS[0], topics=BINDINGS[0]["topics"][:3] + ["0x" + "f"*64]))

    def test_reconciliation_reports_disagreements_and_missing_keys(self):
        a, b = map(archive.decode_log, (SETTLED, ONCE))
        self.assertEqual(archive.reconcile_payments([a], [b])["indexer_only"], [payment_key(a)])
        self.assertEqual(archive.reconcile_payments([a], [b])["blockscout_only"], [payment_key(b)])
        report = archive.reconcile_payments([dict(a, gross_base_units="1")], [a])
        self.assertEqual(report["matched_count"], 0)
        self.assertEqual(report["mismatched"][0]["blockscout"], "2310756789")
        for left, right in (([a, a], [a]), ([a], [b, b]), ([], [archive.decode_log(BINDINGS[0])])):
            with self.assertRaises(ValueError):
                archive.reconcile_payments(left, right)

    def test_saturated_range_is_split_without_overlap(self):
        transport = Mock()
        transport.json.side_effect = [
            {"status": "1", "result": [BINDINGS[0]] * 1000},
            {"status": "1", "result": BINDINGS[1::-1]},
            {"status": "1", "result": BINDINGS[2:]},
        ]
        rows = archive.read_logs(transport, 6470280, 6682346, f.TOPIC_BINDING_DECLARED)
        self.assertEqual(rows, list(map(archive.decode_log, BINDINGS)))
        for call, (first, last) in zip(transport.json.call_args_list, [(6470280, 6682346), (6470280, 6576313), (6576314, 6682346)]):
            self.assertEqual(call.args[0], f"{archive.API}&fromBlock={first}&toBlock={last}&address={f.SRA}&topic0={f.TOPIC_BINDING_DECLARED}")

    def test_gaps_errors_and_duplicates_cannot_pass_as_empty(self):
        transport = Mock()
        def read():
            return archive.read_logs(transport, 6479538, 6479538, f.TOPIC_RAIL_SETTLED)
        for response in [None, {"status": "0", "result": [], "message": "rate limited"},
                         {"status": "1", "result": [SETTLED] * 1000}]:
            transport.json.return_value = response
            with self.assertRaises(f.FetchError):
                read()
        for logs in [[SETTLED, SETTLED], [ONCE], [dict(SETTLED, blockNumber="0x1")]]:
            transport.json.return_value = {"status": "1", "result": logs}
            with self.assertRaises(ValueError):
                read()
        transport.json.return_value = {"status": "0", "message": "No logs found", "result": []}
        self.assertEqual(read(), [])

import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from apsidal import cli, fetcher
from apsidal.canonical import decode_rail_view, payment_key
from apsidal.f02_math import DENOM, to_atto_usd
from apsidal.verifier import declaration_diff, group, reconcile, total, units, what_if

import support
from keccak_ref import keccak256


class SnapshotTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data, cls.proof = support.snapshot(), support.proof()
        cls.rows = cls.data["payments"]

    def test_sums_are_consistent(self):
        summary = self.data["summary"]
        self.assertEqual(str(total(self.rows)), summary["gross_base_units"])
        self.assertEqual(str(sum(int(r["gross_base_units"]) for r in self.data["rails"])), summary["gross_base_units"])
        self.assertEqual(str(sum(int(r["gross_base_units"]) for r in self.data["payers"])), summary["gross_base_units"])
        self.assertEqual(self.data["rails"], group(self.rows, "rail_id"))
        self.assertTrue(summary["matches_indexer_volume"])
        self.assertEqual(str(sum(to_atto_usd(int(r["gross_base_units"]), r["token_decimals"]) for r in self.rows)),
                         self.data["indexer"]["volume"]["volumeAttoUsd"])
        for row in self.rows:
            parts = ("net_payee_base_units", "operator_commission_base_units", "network_fee_base_units")
            self.assertEqual(int(row["gross_base_units"]), sum(int(row[p]) for p in parts))

    def test_payments_are_unique_and_inside_the_quarter(self):
        self.assertEqual(len({payment_key(r) for r in self.rows}), len(self.rows))
        span = self.data["range"]
        self.assertTrue(all(span["from_epoch"] <= r["epoch"] <= span["to_epoch"] for r in self.rows))

    def test_known_rails_present(self):
        self.assertLessEqual({"2570", "3546", "3559", "3572", "3580"}, {r["rail_id"] for r in self.data["rails"]})
        flagged = {r["rail_id"] for r in self.data["rails"] if r["payer_equals_operator"]}
        self.assertEqual(flagged, set(self.data["concentration"]["payer_equals_operator_rail_ids"]))
        self.assertLessEqual({"3546", "3572"}, flagged)

    def test_what_if_filters(self):
        base = what_if(self.rows)
        self.assertEqual(base["gross_base_units"], self.data["summary"]["gross_base_units"])
        top = self.data["concentration"]["top_payer"]
        self.assertFalse(what_if(self.rows, exclude_payers=[top.upper().replace("0X", "0x")])["would_meet_q2_gate"])
        self.assertEqual(what_if(self.rows, exclude_overlap=True)["gross_base_units"],
                         self.data["what_if"]["drop_self_overlap_rails"]["gross_base_units"])
        one = what_if(self.rows, exclude_txs=[self.rows[0]["tx_hash"]])
        self.assertGreaterEqual(one["excluded_count"], 1)

    def test_day_window_reconciles(self):
        day = self.proof["window_24h"]
        self.assertEqual(day["epoch_count"], 2_880)
        self.assertEqual(sum(w["to_epoch"] - w["from_epoch"] + 1 for w in day["windows"]), 2_880)
        self.assertTrue(all(w["available"] and w["to_epoch"] - w["from_epoch"] < 320 for w in day["windows"]))
        listed = [r for r in self.rows if day["from_epoch"] <= r["epoch"] <= day["to_epoch"]]
        self.assertEqual(day["matched_count"], len(listed))
        again = reconcile(listed, day["payments"])
        self.assertEqual((again["matched_count"], again["mismatched_count"], again["indexer_only"], again["rpc_only"]),
                         (len(listed), 0, [], []))
        self.assertEqual((day["mismatched_count"], day["indexer_only"], day["rpc_only"]), (0, [], []))

    def test_coverage_counts(self):
        coverage = self.proof["quarter_coverage"]
        tagged = [r for r in self.rows if r["status"] == "rpc_verified"]
        self.assertEqual(coverage["rpc_verified_count"], len(tagged))
        self.assertEqual(coverage["rpc_verified_gross_base_units"], str(total(tagged)))
        self.assertEqual(coverage["unmatched_count"],
                         sum(r["status"] != "rpc_verified" and not r["explorer_match"] for r in self.rows))

    def test_raw_calls_match_decoded_rails(self):
        listed = {r["rail_id"]: r for r in self.data["rails"]}
        for rail in self.proof["rails"]:
            view = decode_rail_view(rail["get_rail"]["result"])
            self.assertEqual(view, rail["get_rail"]["decoded"])
            self.assertEqual("0x" + rail["binding_of"]["result"][-40:], rail["binding_of"]["bound_to"])
            if rail["rail_id"] in listed:
                for field in ("payer", "operator", "payee"):
                    self.assertEqual(view[field], listed[rail["rail_id"]][field])

    def test_f02_weights(self):
        f02 = self.proof["f02"]
        for state in (f02["from"], f02["to"]):
            streams = fetcher.decode_streams(bytes.fromhex(state["streams_root_cbor_hex"]))
            for fresh, saved in zip(streams, state["streams"]):
                self.assertEqual(fresh["weight_record"], saved["weight_record"])
            self.assertLessEqual(sum(int(s["weight_e18_at_epoch"]) for s in state["streams"]), DENOM)
        weight = [int(s["streams"][1]["weight_e18_at_epoch"]) for s in (f02["from"], f02["to"])]
        self.assertTrue(weight[0] - 10**12 <= int(f02["delta"]["explicit_share_e18"]) <= weight[1] + 10**12)

    def test_no_float_in_any_file(self):
        def walk(value):
            self.assertNotIsInstance(value, float)
            for item in value.values() if isinstance(value, dict) else value if isinstance(value, list) else ():
                walk(item)
        for document in (self.data, self.proof, support.case(), support.mechanisms()):
            walk(document)


class CaseTests(unittest.TestCase):
    def test_branches_disagree_and_main_matches_chain(self):
        found = {d["ref"]: d for d in declaration_diff(support.case())}
        self.assertTrue(found["main"]["matches"])
        self.assertFalse(found["launch"]["matches"])
        self.assertTrue(found["launch"]["declared_address_is_payee"])

    def test_three_readings(self):
        case, summary = support.case(), support.snapshot()["summary"]
        full = int(summary["gross_base_units"])
        self.assertEqual(int(case["scenarios"]["full_q1"]["gross_base_units"]), full)
        self.assertEqual(int(case["scenarios"]["post_binding_only"]["gross_base_units"]), full - 6_933_991_302)
        self.assertEqual(case["scenarios"]["exclude_rail_2570"]["gross_base_units"],
                         support.snapshot()["what_if"]["drop_rail_2570"]["gross_base_units"])

    def test_units(self):
        self.assertEqual(units("6933991302"), "6,933.991302")
        self.assertEqual(units(5), "0.000005")

    def test_objection_is_neutral(self):
        text = support.case()["objection_markdown"].lower()
        for word in ("wash", "fraud", "scam", "fake", "collu", "self-dealing"):
            self.assertNotIn(word, text)
        self.assertIn("4.4.4", text)


class ReconcileTests(unittest.TestCase):
    def test_every_difference_is_reported(self):
        rows = support.proof()["window_24h"]["payments"][:4]
        changed = {**rows[1], "network_fee_base_units": "1"}
        result = reconcile(rows[:3], [rows[0], changed, rows[3]])
        self.assertEqual(result["matched_count"], 1)
        self.assertEqual(result["mismatched"][0]["field"], "network_fee_base_units")
        self.assertEqual(result["indexer_only"], [payment_key(rows[2])])
        self.assertEqual(result["rpc_only"], [payment_key(rows[3])])


class FetcherTests(unittest.TestCase):
    def test_abi_constants(self):
        self.assertEqual(keccak256(b"").hex(), "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470")
        for signature, value in {
            "RailSettled(uint256,uint256,uint256,uint256,uint256,uint256)": fetcher.TOPIC_RAIL_SETTLED,
            "RailOneTimePaymentProcessed(uint256,uint256,uint256,uint256)": fetcher.TOPIC_ONE_TIME,
            "BindingDeclared(address,address,address)": fetcher.TOPIC_BINDING_DECLARED,
            "getRail(uint256)": fetcher.SELECTOR_GET_RAIL, "bindingOf(address,address)": fetcher.SELECTOR_BINDING_OF,
        }.items():
            self.assertTrue(("0x" + keccak256(signature.encode()).hex()).startswith(value), signature)

    def test_chunks_cover_the_range_once(self):
        spans = fetcher.chunks(100, 1_100)
        self.assertEqual([e for a, b in spans for e in range(a, b + 1)], list(range(100, 1_101)))
        self.assertTrue(all(b - a < 320 for a, b in spans))
        with self.assertRaises(ValueError):
            fetcher.chunks(0, 1, 321)

    def test_event_decoding(self):
        def data(*values):
            return "0x" + "".join(f"{v:064x}" for v in values)
        settled = fetcher.decode_payment_log({"topics": [fetcher.TOPIC_RAIL_SETTLED, hex(7)], "data": data(100, 97, 2, 1, 9)})
        single = fetcher.decode_payment_log({"topics": [fetcher.TOPIC_ONE_TIME, hex(8)], "data": data(97, 2, 1)})
        self.assertEqual((settled["gross_base_units"], single["gross_base_units"]), ("100", "100"))
        self.assertEqual((settled["rail_id"], single["rail_id"]), ("7", "8"))

    def test_record_and_replay(self):
        url, call = fetcher.INDEXER_URL + "/gate/target", {"id": 1, "jsonrpc": "2.0", "method": "eth_blockNumber", "params": []}
        store = {fetcher.Transport.key(url, None): '{"targetUsd":3500.5}',
                 fetcher.Transport.key(fetcher.RPC_URL, call): '{"id":1,"jsonrpc":"2.0","result":"0x10"}'}
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "fixture.json"
            path.write_text(json.dumps(store))
            offline = fetcher.Transport(path)
            self.assertEqual(offline.json(url), {"targetUsd": "3500.5"})
            self.assertEqual(offline.rpc("eth_blockNumber", []), "0x10")
            with self.assertRaises(fetcher.FetchError):
                offline.json(url + "x")

    def test_pair_table_parser(self):
        row = "| {} | Someone | {} |\n"
        a, b = "0x" + "Aa" * 20, "0x" + "bB" * 20
        for wrap in ("{}", "`{}`"):
            text = row.format("Payer", wrap.format(a)) + row.format("Operator", wrap.format(b))
            self.assertEqual(fetcher.parse_pair_table(text), {"payer": a.lower(), "operator": b.lower()})
        with self.assertRaises(fetcher.FetchError):
            fetcher.parse_pair_table("nothing")


class CliTests(unittest.TestCase):
    def run_cli(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = cli.main([str(a) for a in args])
        return code, out.getvalue(), err.getvalue()

    def test_verify_and_dispute(self):
        path = support.DATA / "case_2570_bundle.json"
        self.assertEqual(self.run_cli("verify", "--bundle", path)[0], 0)
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder) / "dispute.md"
            self.assertEqual(self.run_cli("dispute", "--bundle", path, "--out", out)[0], 0)
            self.assertIn(support.case()["digest"]["sha256"], out.read_text())
            broken = support.case()
            broken["payments"].pop()
            bad = Path(folder) / "bad.json"
            bad.write_text(json.dumps(broken))
            self.assertEqual(self.run_cli("verify", "--bundle", bad)[0], 1)
            missing = Path(folder) / "none.md"
            self.assertEqual(self.run_cli("dispute", "--bundle", bad, "--out", missing)[0], 1)
            self.assertFalse(missing.exists())

    def test_simulate_reproduces_the_published_file(self):
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder) / "m.json"
            self.assertEqual(self.run_cli("simulate", "--data", support.DATA, "--out", out)[0], 0)
            self.assertEqual(json.loads(out.read_text()), support.mechanisms())

    def test_missing_file_is_a_clean_error(self):
        code, _, err = self.run_cli("verify", "--bundle", "/nonexistent.json")
        self.assertEqual(code, 2)
        self.assertIn("FileNotFoundError", err)

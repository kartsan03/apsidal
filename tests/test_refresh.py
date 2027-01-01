import unittest
from unittest import mock

import support
from apsidal import fetcher, verifier
from apsidal.canonical import payment_key


class FakeNode:
    """Published evidence replayed through refresh(), with selected records changed."""

    def __init__(self):
        self.snapshot, self.proof, self.case = support.snapshot(), support.proof(), support.case()
        rows = self.snapshot["payments"]
        self.indexed = [{k: v for k, v in r.items() if k not in ("status", "explorer_match")} for r in rows]
        self.logs = [{"event": "RailSettled", **{k: r[k] for k in ("tx_hash", "log_index", "epoch", *verifier.PAYMENT_FIELDS)}}
                     for r in rows if r["status"] == "rpc_verified"]
        self.unavailable = set()
        self.last = self.snapshot["range"]["to_epoch"]

    def rpc(self, method, params):
        assert method == "eth_chainId"
        return "0x13a"

    def captured_at(self):
        return self.snapshot["captured_at"]

    def payment_logs(self, _, first, last, strict=True):
        spans = [{"from_epoch": a, "to_epoch": b, "available": a not in self.unavailable, "events": 0}
                 for a, b in fetcher.chunks(first, last)]
        readable = [(s["from_epoch"], s["to_epoch"]) for s in spans if s["available"]]
        return [r for r in self.logs if any(a <= r["epoch"] <= b for a, b in readable)], spans

    def explorer_events(self, _, tx_hash):
        event = self.case["binding_event"]
        if tx_hash == event["tx_hash"]:
            return {"epoch": event["epoch"], "message_cid": event["message_cid"],
                    "events": [{"name": "BindingDeclared", "log_index": 0, "topics": event["topics"], "data": "0x"}]}
        row = next(r for r in self.snapshot["payments"] if r["tx_hash"] == tx_hash)
        amounts = [int(row[f]) for f in verifier.PAYMENT_FIELDS[1:]]
        return {"epoch": row["epoch"], "message_cid": "cid", "events": [{
            "name": "RailSettled", "log_index": row["log_index"], "topics": [fetcher.TOPIC_RAIL_SETTLED, hex(int(row["rail_id"]))],
            "data": "0x" + "".join(f"{v:064x}" for v in [*amounts, row["epoch"]])}]}

    def refresh(self):
        rails = {r["rail_id"]: r["get_rail"] for r in self.proof["rails"]}
        bound = {(r["binding_of"]["payer"], r["binding_of"]["operator"]): r["binding_of"] for r in self.proof["rails"]}
        for call in self.case["onchain_proof"]["binding_of"]:
            bound[call["payer"], call["operator"]] = {k: v for k, v in call.items() if k not in ("second_argument_role", "status")}
        declared = {d["ref"]: {k: v for k, v in d.items() if k not in ("matches_onchain_operator", "registry_page", "status")}
                    for d in self.case["declarations"]}
        pages = {d["commit"]: d["registry_page"] for d in self.case["declarations"]}
        correction = {k: v for k, v in self.case["correction"].items() if k != "status"}
        states = {self.proof["f02"][k]["tipset"]["requested_epoch"]: self.proof["f02"][k] for k in ("from", "to")}
        with mock.patch.multiple(
            fetcher,
            indexer_documents=lambda t: self.snapshot["indexer"],
            pinned_epochs=lambda t: {"head": self.snapshot["head_epoch"], "finalized": self.snapshot["finalized_epoch"]},
            indexer_payments=lambda t, a, b: support.clone([r for r in self.indexed if a <= r["epoch"] <= b]),
            earliest_log_epoch=lambda t, a, b: self.proof["retained_window"]["from_epoch"],
            payment_logs=self.payment_logs, explorer_events=self.explorer_events,
            get_rails=lambda t, at: {r: support.clone(rails[r]) for r in at},
            bindings_of=lambda t, pairs, epoch: {p: bound[p] for p in pairs},
            tipset=lambda t, epoch: self.snapshot["pinned_tipset"], receipt_payment=lambda t, tx, log: None,
            f02_state=lambda t, epoch: support.clone(states[epoch]),
            declaration=lambda t, ref: dict(declared[ref]), registry_row=lambda t, sha: pages[sha],
            pull_request=lambda t, number: correction,
        ):
            return verifier.refresh(self)


class RefreshTests(unittest.TestCase):
    def setUp(self):
        self.node = FakeNode()
        self.day_from = self.node.proof["window_24h"]["from_epoch"]

    def recent(self):
        return next(r for r in self.node.indexed if r["epoch"] >= self.day_from)

    def test_unchanged_sources_reproduce_the_published_documents(self):
        result = self.node.refresh()
        self.assertEqual(result["snapshot"], self.node.snapshot)
        self.assertEqual(result["case"], self.node.case)
        self.assertEqual(result["proof"]["quarter_coverage"], self.node.proof["quarter_coverage"])
        self.assertEqual(result["proof"]["f02"], self.node.proof["f02"])

    def test_payment_omitted_by_the_indexer_is_found_on_chain(self):
        row = self.recent()
        self.node.indexed.remove(row)
        proof = self.node.refresh()["proof"]
        self.assertEqual(proof["window_24h"]["rpc_only"], [payment_key(row)])
        self.assertEqual(proof["retained_window"]["rpc_only"], [payment_key(row)])

    def test_payment_absent_from_the_chain_loses_its_tag(self):
        key = payment_key(self.recent())
        self.node.logs = [r for r in self.node.logs if payment_key(r) != key]
        result = self.node.refresh()
        self.assertEqual(result["proof"]["window_24h"]["indexer_only"], [key])
        self.assertEqual({payment_key(r): r["status"] for r in result["snapshot"]["payments"]}[key], "indexer_only")

    def test_different_amount_is_a_mismatch(self):
        key = payment_key(self.recent())
        log = next(r for r in self.node.logs if payment_key(r) == key)
        log["gross_base_units"] = str(int(log["gross_base_units"]) + 1)
        day = self.node.refresh()["proof"]["window_24h"]
        self.assertEqual((day["mismatched_count"], day["mismatched"][0]["key"]), (1, key))

    def test_unreadable_window_is_reported_as_a_gap(self):
        spans = fetcher.chunks(self.node.proof["retained_window"]["from_epoch"], self.day_from - 1)
        inside = {a: sum(a <= r["epoch"] <= b for r in self.node.logs) for a, b in spans}
        start = max(inside, key=inside.get)
        self.node.unavailable = {start}
        result = self.node.refresh()
        window = result["proof"]["retained_window"]
        self.assertGreater(inside[start], 0)
        self.assertEqual(window["indexer_payments_in_unavailable_epochs"], inside[start])
        self.assertEqual(window["indexer_only"], [])
        coverage = result["proof"]["quarter_coverage"]
        self.assertEqual(coverage["rpc_verified_count"], len(self.node.logs) - inside[start])
        self.assertEqual(coverage["unmatched_count"], 0)

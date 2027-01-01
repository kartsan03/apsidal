import json
import shutil
import subprocess
import unittest

from apsidal.canonical import (CanonicalError, bundle_digest, canonical_bytes, payment_key, seal, sha256_hex,
                               verify_receipt_bundle)
from apsidal.verifier import objection_markdown

import support


class CanonicalTests(unittest.TestCase):
    def test_known_vector(self):
        value = {"b": [1, True, None], "a": "x\n\"é\u2028", "A": {"z": "1", "10": -2, "9": 0}}
        self.assertEqual(canonical_bytes(value),
                         '{"A":{"10":-2,"9":0,"z":"1"},"a":"x\\n\\"é\u2028","b":[1,true,null]}'.encode())
        self.assertEqual(sha256_hex({}), "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a")

    def test_rejects_values_without_a_portable_form(self):
        for bad in (1.5, {"a": float("nan")}, [2**53], {"é": 1}, {1: 2}, (1, 2), b"x"):
            with self.subTest(bad=bad), self.assertRaises(CanonicalError):
                canonical_bytes(bad)

    def test_every_data_file_digest(self):
        for load in (support.snapshot, support.proof, support.case, support.mechanisms):
            document = load()
            with self.subTest(schema=document["schema"]):
                self.assertEqual(document["digest"]["sha256"], bundle_digest(document))


@unittest.skipUnless(shutil.which("node"), "node is not installed")
class JavaScriptParityTests(unittest.TestCase):
    def test_reference_implementation_gives_the_same_digests(self):
        names = ("mainnet_q1_snapshot.json", "rpc_verification_proof.json", "case_2570_bundle.json",
                 "phase2_mechanisms.json")
        script = support.ROOT / "tests" / "canonical_ref.mjs"
        paths = [str(support.DATA / n) for n in names]
        run = subprocess.run(["node", str(script), *paths], capture_output=True, text=True, timeout=30, check=True)
        self.assertEqual(json.loads(run.stdout), [support.document(n)["digest"]["sha256"] for n in names])


class BundleTests(unittest.TestCase):
    def setUp(self):
        self.bundle = support.case()

    def fails_at(self, bundle, path, digest_match=False):
        report = verify_receipt_bundle(bundle)
        self.assertFalse(report["ok"])
        self.assertEqual(report["first_mismatch"]["path"], path)
        self.assertEqual(report["digest_match"], digest_match)
        return report["first_mismatch"]

    def test_unmodified_bundle_passes(self):
        report = verify_receipt_bundle(self.bundle)
        self.assertTrue(report["ok"], report["first_mismatch"])
        self.assertTrue(report["digest_match"])
        self.assertIsNone(report["first_mismatch"])
        self.assertEqual(report["recomputed_totals"]["before_binding_gross_base_units"], "6933991302")
        self.assertEqual(report["coverage_stats"]["payments"], len(self.bundle["payments"]))

    def test_operator_swapped_to_payee(self):
        operator, payee = self.bundle["roles"]["operator"], self.bundle["roles"]["payee"]
        self.bundle["roles"]["operator"] = payee
        found = self.fails_at(self.bundle, "/roles/operator")
        self.assertEqual((found["expected"], found["actual"]), (operator, payee))

    def test_swap_survives_resealing(self):
        self.bundle["roles"]["operator"] = self.bundle["roles"]["payee"]
        self.fails_at(seal(self.bundle), "/roles/operator", digest_match=True)

    def test_operator_swapped_in_one_payment(self):
        self.bundle["payments"][2]["operator"] = self.bundle["roles"]["payee"]
        self.fails_at(self.bundle, "/payments/2/operator")

    def test_each_dropped_payment_is_named(self):
        for i in range(len(self.bundle["payments"])):
            bundle = support.case()
            removed = bundle["payments"].pop(i)
            with self.subTest(i=i):
                self.assertEqual(self.fails_at(bundle, f"/payments/{i}")["expected"], payment_key(removed))

    def test_duplicated_payment(self):
        self.bundle["payments"].insert(1, self.bundle["payments"][0])
        self.fails_at(self.bundle, "/payments/1")

    def test_altered_gross_amount(self):
        row = self.bundle["payments"][1]
        row["gross_base_units"] = str(int(row["gross_base_units"]) + 1)
        self.fails_at(self.bundle, "/payments/1/gross_base_units")

    def test_consistently_altered_amount(self):
        row = self.bundle["payments"][1]
        for field in ("gross_base_units", "net_payee_base_units"):
            row[field] = str(int(row[field]) + 1)
        self.fails_at(self.bundle, "/payments/1")

    def test_altered_totals_and_scenarios(self):
        self.bundle["totals"]["gross_base_units"] = "1"
        self.fails_at(self.bundle, "/totals/gross_base_units")
        bundle = support.case()
        bundle["scenarios"]["post_binding_only"]["gross_base_units"] = "1"
        self.fails_at(bundle, "/scenarios/post_binding_only/gross_base_units")

    def test_stale_digest(self):
        self.bundle["digest"]["sha256"] = "0" * 64
        self.fails_at(self.bundle, "/digest/sha256")

    def test_change_outside_checked_fields_breaks_the_digest(self):
        self.bundle["captured_at"] = "2026-12-30T00:00:00Z"
        self.fails_at(self.bundle, "/digest/sha256")

    def test_registration_event_for_another_pair(self):
        topics = self.bundle["binding_event"]["topics"]
        topics[2] = "0x" + "0" * 24 + self.bundle["roles"]["payee"][2:]
        self.fails_at(self.bundle, "/binding_event/topics")

    def test_edited_objection_text(self):
        self.bundle["objection_markdown"] += "x"
        self.fails_at(self.bundle, "/objection_markdown")
        self.assertEqual(objection_markdown(support.case()), support.case()["objection_markdown"])

    def test_malformed_input_never_raises(self):
        for bad in (None, [], 1, "x", {}, {"schema": self.bundle["schema"]}, {**self.bundle, "payments": None},
                    {**self.bundle, "roles": []}, {**self.bundle, "payments": [1]}, {**self.bundle, "digest": 3},
                    {**self.bundle, "captured_at": 1.5}):
            with self.subTest(bad=str(bad)[:40]):
                report = verify_receipt_bundle(bad)
                self.assertFalse(report["ok"])
                self.assertIsNotNone(report["first_mismatch"])

# SPDX-License-Identifier: Apache-2.0
"""Replay the pinned inputs and the two supplementary Phase 2 stress tests."""
import json
import sys
from decimal import Decimal
from math import comb
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from apsidal.canonical import bundle_digest, verify_receipt_bundle
from apsidal.f02_math import DENOM
from apsidal.mechanisms import Flow, Params, USD, evaluate, simulate


def load(name):
    doc = json.loads((ROOT / "data" / (name + ".json")).read_text(encoding="utf-8"))
    if bundle_digest(doc) != doc["digest"]["sha256"]:
        raise ValueError(f"{name} digest differs")
    return doc


def replay():
    q1 = load("mainnet_q1_snapshot")
    rpc = load("rpc_verification_proof")
    case = load("case_2570_bundle")
    model = load("phase2_mechanisms")
    assert q1["pinned_tipset"] == rpc["pinned_tipset"]
    assert case["pinned_epoch"] == q1["range"]["to_epoch"] == rpc["pinned_epoch"]
    assert verify_receipt_bundle(case)["ok"]
    assert simulate(q1, rpc) == model
    payments = q1["payments"]
    keys = {(r["tx_hash"], r["log_index"]) for r in payments}
    assert len(keys) == len(payments) == q1["summary"]["payment_count"]
    gross = sum(int(r["gross_base_units"]) for r in payments)
    assert gross * 10**12 == int(q1["summary"]["indexer_volume_atto_usd"])
    for row in payments:
        assert int(row["gross_base_units"]) == sum(int(row[k]) for k in (
            "net_payee_base_units", "network_fee_base_units", "operator_commission_base_units"))
    matched = sum(r["status"] == "rpc_verified" for r in payments)
    extra = sum(r["status"] != "rpc_verified" and r["explorer_match"] is True for r in payments)
    assert matched == rpc["quarter_coverage"]["rpc_verified_count"]
    assert matched + extra == rpc["quarter_coverage"]["confirmed_by_second_source_count"]
    print(f'Epoch {rpc["pinned_epoch"]} | {matched} RPC + {extra} additional explorer matches | '
          f'{Decimal(gross) / USD:.6f} axlUSDC')
    print(f'4 digests verified | Case 2570 verified | {len(model["evm_test_vectors"])} vectors regenerated')


def identity_sweep():
    # Keep the S4 market and 50,000 USD increment. Change the number of
    # orchestrators controlling the increment. First identity is incumbent A.
    print("Controlled registrations | retention share | extra locked USD")
    for n in (1, 2, 5, 10, 15):
        family = [f"A{i}" for i in range(n)]
        names = family + ["B", "C"]
        # Aggregating each incumbent's unchanged flows preserves retained volume.
        flows = [Flow(name, name + "-returning", name, usd * USD, usd * USD)
                 for name, usd in [("A0", 10000), ("B", 20000), ("C", 20000)]]
        amount, residue = divmod(50000 * USD, n)
        flows.extend(Flow(name, name + "-new", name, amount + int(i < residue))
                     for i, name in enumerate(family))
        prior = [DENOM // 5] + [0] * (n - 1) + [2 * DENOM // 5] * 2
        result = evaluate("retention_capped_fpv", names, flows, prior)
        family_share = sum(map(int, result["shares_e18"][:n]))
        credited = 10000 * USD + min(50000 * USD, n * Params().newcomer_cap)
        assert abs(family_share - credited * DENOM // (credited + 40000 * USD)) <= n
        locked = (n - 1) * Params().min_bond // USD
        print(f"{n} | {Decimal(family_share) * 100 / DENOM:.5f}% | {locked}")


def panel_risk():
    print("Controlled seats in pool of 10 | probability of at least two in panel of three")
    for bad in (1, 2, 3, 5):
        captured = comb(bad, 2) * (10 - bad) + comb(bad, 3)
        print(f"{bad} | {Decimal(captured) * 100 / comb(10, 3):.5f}%")


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run without -O to enable evidence checks")
    replay()
    identity_sweep()
    panel_risk()

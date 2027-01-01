import copy
import json
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"


@lru_cache(None)
def _read(name):
    return (DATA / name).read_text(encoding="utf-8")


def document(name):
    return json.loads(_read(name))


def snapshot():
    return document("mainnet_q1_snapshot.json")


def proof():
    return document("rpc_verification_proof.json")


def case():
    return document("case_2570_bundle.json")


def mechanisms():
    return document("phase2_mechanisms.json")


def clone(value):
    return copy.deepcopy(value)

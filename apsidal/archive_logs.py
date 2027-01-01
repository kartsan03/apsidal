"""Read Filecoin Blockscout getLogs records independently of the snapshot refresh."""

import re
from typing import Any, Iterable

from . import fetcher as f
from .canonical import MAX_SAFE_INTEGER, decode_address, payment_key
from .verifier import reconcile

API = "https://filecoin.blockscout.com/api?module=logs&action=getLogs"
LIMIT = 1000
CONTRACTS = {f.TOPIC_RAIL_SETTLED: f.PAY, f.TOPIC_ONE_TIME: f.PAY, f.TOPIC_BINDING_DECLARED: f.SRA}
Row = dict[str, Any]


def _hex(value: Any, digits: int) -> str:
    if not isinstance(value, str) or not re.fullmatch(rf"0x[0-9a-fA-F]{{{digits}}}", value):
        raise ValueError(f"expected {digits} hex digits after 0x")
    return value.lower()


def _quantity(value: Any) -> int:
    if not isinstance(value, str) or not re.fullmatch(r"0x[0-9a-fA-F]{1,16}", value):
        raise ValueError("invalid log position")
    number = int(value, 16)
    if number > MAX_SAFE_INTEGER:
        raise ValueError("unsafe log position")
    return number


def decode_log(log: Row) -> Row:
    """Validate the event ABI and emitter before passing amounts to the RPC decoder."""
    if not isinstance(log, dict) or log.get("removed", False) is not False:
        raise ValueError("invalid or removed log")
    topics = log.get("topics")
    if not isinstance(topics, list) or not 2 <= len(topics) <= 4:
        raise ValueError("invalid topic list")
    topic = _hex(topics[0], 64)
    if _hex(log.get("address"), 40) != CONTRACTS.get(topic):
        raise ValueError("unexpected contract or event")
    row = {"tx_hash": _hex(log.get("transactionHash"), 64),
           "epoch": _quantity(log.get("blockNumber")), "log_index": _quantity(log.get("logIndex"))}
    if topic == f.TOPIC_BINDING_DECLARED:
        if len(topics) != 4 or log.get("data") != "0x":
            raise ValueError("expected three indexed roles and no data")
        roles = [_hex(t, 64) for t in topics[1:]]
        if any(t[2:26] != "0" * 24 for t in roles):
            raise ValueError("nonzero ABI address padding")
        payer, operator, orchestrator = map(decode_address, roles)
        return dict(row, event="BindingDeclared", payer=payer, operator=operator, orchestrator=orchestrator)

    _hex(topics[1], 64)
    if any(t is not None for t in topics[2:]):  # Blockscout pads unused slots with null.
        raise ValueError("unexpected indexed payment field")
    _hex(log.get("data"), 64 * (5 if topic == f.TOPIC_RAIL_SETTLED else 3))
    return {**row, **f.decode_payment_log(log)}


def _unique(rows: Iterable[Row]) -> list[Row]:
    result = list(rows)
    if len({payment_key(r) for r in result}) != len(result):
        raise ValueError("duplicate transaction hash and log index")
    return result


def read_logs(transport: f.Transport, first: int, last: int, topic: str) -> list[Row]:
    """Read one contract-wide topic over an inclusive range. Split saturated pages."""
    if (topic not in CONTRACTS or type(first) is not int or type(last) is not int
            or not 0 <= first <= last <= MAX_SAFE_INTEGER):
        raise ValueError("invalid topic or epoch range")

    def span(start: int, end: int) -> Iterable[Row]:
        url = f"{API}&fromBlock={start}&toBlock={end}&address={CONTRACTS[topic]}&topic0={topic}"
        response = transport.json(url)
        logs = response.get("result") if isinstance(response, dict) else None
        if not isinstance(logs, list) or response.get("status") != "1":
            if logs == [] and response.get("status") == "0" and response.get("message") == "No logs found":
                return
            raise f.FetchError(f"Blockscout failed for epochs {start}..{end}")
        if len(logs) >= LIMIT:
            if start == end:
                raise f.FetchError(f"Blockscout result cap at epoch {start}")
            mid = (start + end) // 2
            yield from span(start, mid)
            yield from span(mid + 1, end)
            return
        for log in logs:
            row = decode_log(log)
            if log["topics"][0].lower() != topic or not start <= row["epoch"] <= end:
                raise ValueError("log outside requested filter")
            yield row

    return sorted(_unique(span(first, last)), key=lambda r: (r["epoch"], r["log_index"], r["tx_hash"]))


def reconcile_payments(indexer: Iterable[Row], archive: Iterable[Row]) -> Row:
    """Compare decoded payments with listed payments of the same scope."""
    rows = _unique(archive)
    if any(r["event"] not in ("RailSettled", "RailOneTimePaymentProcessed") for r in rows):
        raise ValueError("expected only Pay events")
    return reconcile(_unique(indexer), rows, source="blockscout")

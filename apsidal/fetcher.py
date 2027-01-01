"""Read-only access to the FPV Indexer, a Filecoin JSON-RPC node, Filfox and GitHub.

Every response can be recorded to a file and replayed later, so tests and audits run
without network access. Nothing here signs, submits or writes to a remote service.
"""

import base64
import hashlib
import json
import re
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

from .canonical import decode_address, decode_rail_view

RPC_URL = "https://api.node.glif.io/rpc/v1"
INDEXER_URL = "https://fpvindexer.fidl.tech"
EXPLORER_URL = "https://filfox.info/api/v1"
GITHUB_API = "https://api.github.com/repos/filecoin-project/Solstice-Governance"
GITHUB_RAW = "https://raw.githubusercontent.com/filecoin-project/Solstice-Governance"
REPORT_PATH = "docs/quarterly-reports/FIL%20GTM%20Activation%20Report.md"
REGISTRY_PATH = "docs/05-orchestrator-registry.md"

PAY = "0x23b1e018f08bb982348b15a86ee926eebf7f4daa"
SRA = "0x0339f205314c8210af7cb075d1a96d012e7896a9"
TOPIC_RAIL_SETTLED = "0x14e2efd598f2db6bfe762fcf9a830ffdfcba170d263d4a4956f36176ba82d3f3"
TOPIC_ONE_TIME = "0x70358589bc618854360f545817cd39ae53b440c5c6ef7bb83db1c86f3496f723"
TOPIC_BINDING_DECLARED = "0xab1e5847d862c8574e05f63df2d6790a108511601fa8e6baffda37ada8af7be0"
SELECTOR_GET_RAIL = "0x22e440b3"
SELECTOR_BINDING_OF = "0x3b24ceaf"

MAX_LOG_RANGE = 320
WORKERS = 6
BATCH_SIZE = 50
USER_AGENT = "python-json-client/1.0"


class FetchError(RuntimeError):
    """A source stayed unavailable or returned an error."""


class RpcError(FetchError):
    """The node answered with a JSON-RPC error."""


class Transport:
    """HTTP with retries, or replay from a recorded fixture file."""

    def __init__(self, fixture: Optional[Path] = None, record: bool = False, attempts: int = 4) -> None:
        self.fixture, self.record, self.attempts = fixture, record, attempts
        self._lock = threading.Lock()
        self._store: Dict[str, str] = {}
        if fixture is not None and not record:
            self._store = json.loads(fixture.read_text(encoding="utf-8"))

    @property
    def offline(self) -> bool:
        return self.fixture is not None and not self.record

    def captured_at(self) -> str:
        """Capture time. A replay reports the time of the original recording."""
        if self.offline:
            return self._store["captured_at"]
        stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        self._store["captured_at"] = stamp
        return stamp

    @staticmethod
    def key(url: str, body: Any) -> str:
        return url if body is None else url + " " + json.dumps(body, sort_keys=True, separators=(",", ":"))

    def text(self, url: str, body: Any = None) -> str:
        key = self.key(url, body)
        if self.offline:
            if key not in self._store:
                raise FetchError(f"no recorded response for {key[:160]}")
            return self._store[key]
        value = self._download(url, body)
        if self.record:
            with self._lock:
                self._store[key] = value
        return value

    def save(self) -> None:
        if self.record and self.fixture is not None:
            self.fixture.write_text(json.dumps(self._store, sort_keys=True, indent=1), encoding="utf-8")

    def _download(self, url: str, body: Any) -> str:
        data = None if body is None else json.dumps(body).encode()
        headers = {"User-Agent": USER_AGENT, "Accept": "application/json, text/plain"}
        if data is not None:
            headers["Content-Type"] = "application/json"
        error: Optional[Exception] = None
        for attempt in range(self.attempts):
            try:
                request = urllib.request.Request(url, data, headers)
                with urllib.request.urlopen(request, timeout=30) as response:
                    return str(response.read(), "utf-8")
            except urllib.error.HTTPError as exc:
                payload = exc.read().decode("utf-8", "replace")
                exc.close()
                if exc.code == 400 and payload.lstrip().startswith("{"):
                    return payload  # JSON-RPC error body, not a transport fault.
                error = FetchError(f"HTTP {exc.code} from {url}")
                if exc.code in (401, 403, 404):
                    break
            except (urllib.error.URLError, TimeoutError, ConnectionError) as exc:
                error = exc
            time.sleep(0.5 * 2**attempt)
        raise FetchError(f"{url}: {error}")

    def json(self, url: str, body: Any = None) -> Any:
        """Parse JSON and keep decimals as text, so no float enters the package."""
        return json.loads(self.text(url, body), parse_float=str)

    def rpc(self, method: str, params: Sequence[Any]) -> Any:
        answer = self.json(RPC_URL, {"jsonrpc": "2.0", "id": 1, "method": method, "params": list(params)})
        if "error" in answer:
            raise RpcError(f"{method}: {answer['error'].get('message')}")
        return answer.get("result")

    def eth_calls(self, calls: Sequence[Tuple[str, str, int]]) -> List[Any]:
        """Batched eth_call for (to, data, epoch). A reverted call yields an RpcError value."""
        parts = [calls[i : i + BATCH_SIZE] for i in range(0, len(calls), BATCH_SIZE)]

        def run(part: Sequence[Tuple[str, str, int]]) -> List[Any]:
            body = [{"jsonrpc": "2.0", "id": i, "method": "eth_call", "params": [{"to": to, "data": data}, hex(epoch)]}
                    for i, (to, data, epoch) in enumerate(part)]
            answers = self.json(RPC_URL, body)
            if not isinstance(answers, list) or len(answers) != len(part):
                raise FetchError("incomplete JSON-RPC batch answer")
            by_id = {a["id"]: a for a in answers}
            return [RpcError(by_id[i]["error"]["message"]) if "error" in by_id[i] else by_id[i]["result"]
                    for i in range(len(part))]

        return [value for part in parallel(run, parts, 4) for value in part]


def parallel(function: Any, items: Iterable[Any], workers: int = WORKERS) -> List[Any]:
    with ThreadPoolExecutor(workers) as pool:
        return list(pool.map(function, items))


def word(value: Any) -> str:
    return (format(value, "x") if isinstance(value, int) else value[2:].lower()).rjust(64, "0")


# FPV Indexer


def indexer_documents(t: Transport) -> Dict[str, Any]:
    paths = {
        "status": "/status", "quarters": "/quarters", "parameters": "/quarters/1/parameters",
        "volume": "/volume/1", "service_orchestrators": "/service-orchestrators",
        "gate_target": "/gate/target", "postings": "/quarters/1/postings",
    }
    values = parallel(lambda p: t.json(INDEXER_URL + p), paths.values())
    return dict(zip(paths, values))


def _indexer_row(raw: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "tx_hash": raw["transactionHash"].lower(), "log_index": int(raw["logIndex"]), "epoch": int(raw["epoch"]),
        "rail_id": str(raw["railId"]), "payer": raw["payer"].lower(), "payee": raw["payee"].lower(),
        "operator": raw["operator"].lower(), "token": raw["tokenAddress"].lower(),
        "token_symbol": raw["tokenSymbol"], "token_decimals": int(raw["tokenDecimals"]),
        "gross_base_units": raw["totalAmountBaseUnits"], "net_payee_base_units": raw["netPayeeAmountBaseUnits"],
        "operator_commission_base_units": raw["operatorComissionBaseUnits"],
        "network_fee_base_units": raw["networkFeeBaseUnits"],
        "orchestrator": (raw["serviceOrchestrator"] or "").lower() or None,
        "payer_equals_operator": raw["payer"].lower() == raw["operator"].lower(),
    }


def indexer_payments(t: Transport, first: int, last: int) -> List[Dict[str, Any]]:
    """All payments counted toward volume in [first, last], unique and in chain order."""
    url = (f"{INDEXER_URL}/payments?fromEpoch={first}&toEpoch={last}"
           "&countsTowardsVolume=true&limit=100&page=")
    head = t.json(url + "1")
    pages = int(head["pagination"]["pagesCount"])
    rest = parallel(lambda n: t.json(url + str(n)), range(2, pages + 1))
    rows = [_indexer_row(r) for page in [head, *rest] for r in page["data"]]
    unique = {(r["tx_hash"], r["log_index"]): r for r in rows}
    expected = int(head["pagination"]["totalCount"])
    if len(rows) != expected or len(unique) != expected:
        raise FetchError(f"indexer pagination is inconsistent: {len(unique)} of {expected} payments")
    return sorted(unique.values(), key=lambda r: (r["epoch"], r["log_index"], r["tx_hash"]))


# JSON-RPC node


def pinned_epochs(t: Transport) -> Dict[str, int]:
    head = int(t.rpc("eth_blockNumber", []), 16)
    final = int(t.rpc("eth_getBlockByNumber", ["finalized", False])["number"], 16)
    return {"head": head, "finalized": final}


def tipset(t: Transport, epoch: int) -> Dict[str, Any]:
    value = t.rpc("Filecoin.ChainGetTipSetByHeight", [epoch, None])
    return {"requested_epoch": epoch, "height": value["Height"], "cids": [c["/"] for c in value["Cids"]],
            "timestamp": value["Blocks"][0]["Timestamp"]}


def chunks(first: int, last: int, size: int = MAX_LOG_RANGE) -> List[Tuple[int, int]]:
    if size > MAX_LOG_RANGE:
        raise ValueError("eth_getLogs range is limited to 320 epochs")
    return [(a, min(a + size - 1, last)) for a in range(first, last + 1, size)]


def decode_payment_log(log: Dict[str, Any]) -> Dict[str, Any]:
    """Decode RailSettled or RailOneTimePaymentProcessed into FPV fields."""
    topic, data = log["topics"][0].lower(), log["data"][2:]
    values = [int(data[i : i + 64], 16) for i in range(0, len(data), 64)]
    if topic == TOPIC_RAIL_SETTLED:
        gross, net, commission, fee = values[0], values[1], values[2], values[3]
        name = "RailSettled"
    elif topic == TOPIC_ONE_TIME:
        net, commission, fee = values
        gross, name = net + commission + fee, "RailOneTimePaymentProcessed"
    else:
        raise ValueError("not a payment event")
    return {"event": name, "rail_id": str(int(log["topics"][1], 16)), "gross_base_units": str(gross),
            "net_payee_base_units": str(net), "operator_commission_base_units": str(commission),
            "network_fee_base_units": str(fee)}


def payment_logs(
    t: Transport, first: int, last: int, strict: bool = True
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Payment events of every rail on the Pay contract. No rail filter is applied.

    Nodes prune old messages unevenly. With strict=False a range that stays unreadable
    is returned with available=False, so callers can exclude it instead of missing it.
    """
    spans = chunks(first, last)

    def load(span: Tuple[int, int]) -> Optional[List[Dict[str, Any]]]:
        query = {"fromBlock": hex(span[0]), "toBlock": hex(span[1]), "address": PAY,
                 "topics": [[TOPIC_RAIL_SETTLED, TOPIC_ONE_TIME]]}
        for attempt in range(3):
            try:
                return t.rpc("eth_getLogs", [query]) or []
            except RpcError:
                if attempt == 2 and strict:
                    raise
        return None

    events, stats = [], []
    for span, logs in zip(spans, parallel(load, spans)):
        stats.append({"from_epoch": span[0], "to_epoch": span[1], "available": logs is not None,
                      "events": len(logs or [])})
        for log in logs or []:
            events.append({"tx_hash": log["transactionHash"].lower(), "log_index": int(log["logIndex"], 16),
                           "epoch": int(log["blockNumber"], 16), **decode_payment_log(log)})
    return sorted(events, key=lambda e: (e["epoch"], e["log_index"], e["tx_hash"])), stats


def earliest_log_epoch(t: Transport, low: int, high: int) -> int:
    """Lowest epoch, within 30, for which the node still serves logs."""
    def served(epoch: int) -> bool:
        try:
            t.rpc("eth_getLogs", [{"fromBlock": hex(epoch), "toBlock": hex(epoch + 1), "address": PAY,
                                   "topics": [[TOPIC_RAIL_SETTLED]]}])
            return True
        except RpcError:
            return False

    if served(low):
        return low
    while high - low > 30:
        middle = (low + high) // 2
        low, high = (low, middle) if served(middle) else (middle, high)
    return high


def get_rails(t: Transport, at: Dict[str, int]) -> Dict[str, Dict[str, Any]]:
    """getRail for {rail id: epoch}. A finalized rail reverts and has a None result."""
    calls = [(PAY, SELECTOR_GET_RAIL + word(int(rail)), epoch) for rail, epoch in at.items()]
    out = {}
    for rail, (to, data, epoch), raw in zip(at, calls, t.eth_calls(calls)):
        out[rail] = {"to": to, "data": data, "epoch": epoch, "result": None if isinstance(raw, RpcError) else raw}
        if out[rail]["result"]:
            out[rail]["decoded"] = decode_rail_view(raw)
    return out


def bindings_of(t: Transport, pairs: Sequence[Tuple[str, str]], epoch: int) -> Dict[Tuple[str, str], Dict[str, Any]]:
    """bindingOf(payer, operator) at one epoch."""
    calls = [(SRA, SELECTOR_BINDING_OF + word(payer) + word(operator), epoch) for payer, operator in pairs]
    out = {}
    for pair, (to, data, _), raw in zip(pairs, calls, t.eth_calls(calls)):
        if isinstance(raw, RpcError):
            raise raw
        out[pair] = {"to": to, "data": data, "epoch": epoch, "payer": pair[0], "operator": pair[1],
                     "result": raw, "bound_to": decode_address(raw)}
    return out


def receipt_payment(t: Transport, tx_hash: str, log_index: int) -> Optional[Dict[str, Any]]:
    """The payment event at one log position of a transaction receipt, or None if pruned."""
    receipt = t.rpc("eth_getTransactionReceipt", [tx_hash])
    if receipt is None:
        return None
    for log in receipt["logs"]:
        if int(log["logIndex"], 16) == log_index and log["address"].lower() == PAY:
            return {"tx_hash": tx_hash, "log_index": log_index, "epoch": int(receipt["blockNumber"], 16),
                    "tx_status": int(receipt["status"], 16), "topics": log["topics"], "data": log["data"],
                    **decode_payment_log(log)}
    return None


# f02 state


def _cbor(data: bytes, at: int = 0) -> Tuple[Any, int]:
    major, info = data[at] >> 5, data[at] & 31
    at += 1
    if major == 7:
        return {20: False, 21: True, 22: None}[info], at
    if info < 24:
        number = info
    else:
        size = {24: 1, 25: 2, 26: 4, 27: 8}[info]
        number, at = int.from_bytes(data[at : at + size], "big"), at + size
    if major == 0:
        return number, at
    if major == 1:
        return -1 - number, at
    if major == 2:
        return data[at : at + number], at + number
    if major == 3:
        return data[at : at + number].decode(), at + number
    if major == 4:
        items = []
        for _ in range(number):
            item, at = _cbor(data, at)
            items.append(item)
        return items, at
    raise ValueError(f"unsupported CBOR major type {major}")


def id_address(raw: bytes) -> str:
    if raw[:1] != b"\x00":
        return "0x" + raw.hex()
    value = sum((b & 127) << (7 * i) for i, b in enumerate(raw[1:]))
    return f"f0{value}"


def decode_streams(raw: bytes) -> List[Dict[str, Any]]:
    decoded, end = _cbor(raw)
    if end != len(raw):
        raise ValueError("trailing bytes after StreamsRoot")
    streams = []
    for stream_id, weight, distribution in decoded[0]:
        record = dict(zip(("v_start", "slope", "t_start", "floor", "cap"), weight))
        streams.append({
            "id": stream_id,
            "kind": "implicit_consensus" if distribution is None else "explicit",
            "weight_record": {k: v if k == "t_start" else str(v) for k, v in record.items()},
            "writer": None if distribution is None else id_address(distribution[0]),
            "shares": [] if distribution is None else
                      [{"recipient": id_address(r), "share_e18": str(s)} for r, s in distribution[1]],
        })
    return streams


def f02_state(t: Transport, epoch: int) -> Dict[str, Any]:
    pinned = tipset(t, epoch)
    state = t.rpc("Filecoin.StateReadState", ["f02", [{"/": c} for c in pinned["cids"]]])["State"]
    raw = base64.b64decode(t.rpc("Filecoin.ChainReadObj", [state["StreamsRoot"]]))
    return {
        "tipset": pinned, "state_epoch": state["Epoch"],
        "total_minted_reward_atto": state["TotalMintedReward"],
        "total_explicit_minted_atto": state["TotalExplicitMinted"],
        "total_burn_minted_atto": state["TotalBurnMinted"],
        "this_epoch_reward_atto": state["ThisEpochReward"],
        "swa_actor": state["SWAActor"], "swa_timelock_epochs": state["SWATimelockEpochs"],
        "streams_root": state["StreamsRoot"]["/"], "streams_root_cbor_hex": raw.hex(),
        "streams": decode_streams(raw),
    }


# Filfox


def explorer_events(t: Transport, tx_hash: str) -> Dict[str, Any]:
    message = t.json(f"{EXPLORER_URL}/message/{tx_hash}")
    events = t.json(f"{EXPLORER_URL}/message/{message['cid']}/events")
    return {"tx_hash": tx_hash, "message_cid": message["cid"], "epoch": int(message["height"]),
            "events": [{"name": e["name"], "log_index": e["logIndex"], "topics": e["topics"], "data": e["data"]}
                       for e in events]}


# Solstice-Governance declarations


def _git_blob_sha1(content: bytes) -> str:
    return hashlib.sha1(b"blob %d\0" % len(content) + content).hexdigest()


def parse_pair_table(markdown: str) -> Dict[str, str]:
    """Payer and operator addresses from the report's Role | Entity | Wallet table."""
    found = {}
    for role in ("Payer", "Operator"):
        match = re.search(rf"^\|\s*{role}\s*\|[^|]*\|\s*`?(0x[0-9a-fA-F]{{40}})`?\s*\|", markdown, re.M)
        if match is None:
            raise FetchError(f"{role} row not found in the declaration")
        found[role.lower()] = match.group(1).lower()
    return found


def declaration(t: Transport, ref: str) -> Dict[str, Any]:
    commit = t.json(f"{GITHUB_API}/commits/{ref}")
    sha = commit["sha"]
    text = t.text(f"{GITHUB_RAW}/{sha}/{REPORT_PATH}")
    pair = parse_pair_table(text)
    return {
        "ref": ref, "commit": sha, "commit_time": commit["commit"]["committer"]["date"],
        "path": REPORT_PATH.replace("%20", " "),
        "url": f"https://github.com/filecoin-project/Solstice-Governance/blob/{sha}/{REPORT_PATH}",
        "git_blob_sha1": _git_blob_sha1(text.encode()), "sha256": hashlib.sha256(text.encode()).hexdigest(),
        "declared_payer": pair["payer"], "declared_operator": pair["operator"],
    }


def registry_row(t: Transport, sha: str) -> Optional[Dict[str, str]]:
    """The (payer, operator) pair listed in the registry page, where that page exists."""
    try:
        text = t.text(f"{GITHUB_RAW}/{sha}/{REGISTRY_PATH}")
    except FetchError:
        return None
    match = re.search(r"\((0x[0-9a-fA-F]{40}),\s*(0x[0-9a-fA-F]{40})\)", text)
    if match is None:
        return None
    return {"path": REGISTRY_PATH, "commit": sha, "declared_payer": match.group(1).lower(),
            "declared_operator": match.group(2).lower()}


def pull_request(t: Transport, number: int) -> Dict[str, Any]:
    pr = t.json(f"{GITHUB_API}/pulls/{number}")
    return {"number": number, "url": pr["html_url"], "base": pr["base"]["ref"], "merged_at": pr["merged_at"],
            "merge_commit": pr["merge_commit_sha"]}

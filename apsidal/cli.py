"""Command line entry point and a small read-only JSON API."""

import argparse
import json
import mimetypes
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import unquote, urlsplit

from . import __version__
from .canonical import CanonicalError, bundle_digest, verify_receipt_bundle
from .fetcher import FetchError, Transport
from .mechanisms import simulate
from .verifier import declaration_diff, objection_markdown, refresh

SNAPSHOT, PROOF = "mainnet_q1_snapshot.json", "rpc_verification_proof.json"
CASE, MECHANISMS = "case_2570_bundle.json", "phase2_mechanisms.json"
ROUTES = {"/api/v1/q/1": SNAPSHOT, "/api/v1/cases/2570": CASE, "/api/v1/rpc-proof": PROOF,
          "/api/v1/mechanisms": MECHANISMS}
MAX_BODY = 5 * 1024 * 1024


def load(path: Path) -> Any:
    """Read JSON. Decimals stay text, so a float never reaches the arithmetic."""
    return json.loads(path.read_text(encoding="utf-8"), parse_float=str)


def dump(path: Path, value: Any) -> None:
    """Write atomically, so a reader never sees a partial document."""
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.with_name(path.name + ".partial")
    partial.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(partial, path)


def _handler(data: Path, static: Optional[Path]) -> type:
    root = static.resolve() if static else None

    class Handler(BaseHTTPRequestHandler):
        server_version = f"apsidal/{__version__}"
        sys_version = ""

        def _send(self, status: int, body: bytes, kind: str = "application/json; charset=utf-8") -> None:
            self.send_response(status)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def _json(self, status: int, value: Any) -> None:
            self._send(status, json.dumps(value, ensure_ascii=False).encode("utf-8"))

        def do_GET(self) -> None:
            path = unquote(urlsplit(self.path).path)
            if path == "/api/v1/health":
                self._json(200, {"ok": True, "version": __version__})
            elif path in ROUTES:
                file = data / ROUTES[path]
                if file.is_file():
                    self._send(200, file.read_bytes())
                else:
                    self._json(503, {"error": "snapshot_missing", "file": ROUTES[path]})
            elif path.startswith("/api/") or root is None:
                self._json(404, {"error": "not_found"})
            else:
                self._static(path)

        do_HEAD = do_GET

        def _static(self, path: str) -> None:
            assert root is not None
            file = (root / path.lstrip("/")).resolve()
            if file.is_dir():
                file = file / "index.html"
            if root not in file.parents or not file.is_file():
                self._json(404, {"error": "not_found"})
                return
            kind = mimetypes.guess_type(file.name)[0] or "application/octet-stream"
            if file.suffix == ".mjs":
                kind = "text/javascript"
            self._send(200, file.read_bytes(), kind)

        def do_POST(self) -> None:
            if urlsplit(self.path).path != "/api/v1/verify":
                self._json(404, {"error": "not_found"})
                return
            try:
                size = int(self.headers.get("Content-Length", ""))
            except ValueError:
                size = -1
            if not 0 < size <= MAX_BODY:
                self.close_connection = True
                self._json(413 if size > MAX_BODY else 411, {"error": "body_size", "max_bytes": MAX_BODY})
                return
            try:
                bundle = json.loads(self.rfile.read(size).decode("utf-8"))
            except (ValueError, RecursionError):
                self._json(400, {"error": "invalid_json"})
                return
            self._json(200, verify_receipt_bundle(bundle))

        def log_message(self, format: str, *args: Any) -> None:
            pass

    return Handler


def make_server(data: Path, port: int, static: Optional[Path] = None, host: str = "127.0.0.1") -> ThreadingHTTPServer:
    return ThreadingHTTPServer((host, port), _handler(data, static))


def _refresh(args: argparse.Namespace) -> int:
    transport = Transport(args.fixture or args.record, record=args.record is not None)
    documents = refresh(transport)
    transport.save()
    documents["mechanisms"] = simulate(documents["snapshot"], documents["proof"])
    for name, key in ((SNAPSHOT, "snapshot"), (PROOF, "proof"), (CASE, "case"), (MECHANISMS, "mechanisms")):
        dump(args.out / name, documents[key])
    window, coverage = documents["proof"]["window_24h"], documents["proof"]["quarter_coverage"]
    print(f"pinned epoch {documents['proof']['pinned_epoch']}")
    print(f"24h window: {window['matched_count']} matched, {window['mismatched_count']} mismatched, "
          f"{len(window['indexer_only'])} indexer only, {len(window['rpc_only'])} RPC only")
    print(f"quarter: {coverage['rpc_verified_count']} of {coverage['payment_count']} payments RPC verified, "
          f"{coverage['confirmed_by_second_source_count']} confirmed by RPC or explorer")
    return 0


def _verify(args: argparse.Namespace) -> int:
    report = verify_receipt_bundle(load(args.bundle))
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0 if report["ok"] else 1


def _simulate(args: argparse.Namespace) -> int:
    result = simulate(load(args.data / SNAPSHOT), load(args.data / PROOF))
    dump(args.out, result)
    print(f"wrote {args.out} sha256={result['digest']['sha256']}")
    return 0


def _dispute(args: argparse.Namespace) -> int:
    bundle = load(args.bundle)
    report = verify_receipt_bundle(bundle)
    if not report["ok"]:
        print(json.dumps(report["first_mismatch"], indent=2, ensure_ascii=False), file=sys.stderr)
        print("bundle did not verify, no text written", file=sys.stderr)
        return 1
    args.out.write_text(objection_markdown(bundle) + f"\nBundle sha256: `{bundle_digest(bundle)}`\n", encoding="utf-8")
    stale = [d["ref"] for d in declaration_diff(bundle) if not d["matches"]]
    print(f"wrote {args.out}. Branches that differ from the chain: {', '.join(stale) or 'none'}")
    return 0


def _serve(args: argparse.Namespace) -> int:
    server = make_server(args.data, args.port, args.static, args.host)
    print(f"http://{args.host}:{server.server_address[1]}/api/v1/health", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="apsidal", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    p = commands.add_parser("refresh", help="fetch mainnet and rebuild every data file")
    p.add_argument("--out", type=Path, default=Path("data"))
    source = p.add_mutually_exclusive_group()
    source.add_argument("--record", type=Path, help="also save raw responses to this file")
    source.add_argument("--fixture", type=Path, help="replay responses from a recorded file, no network")
    p.set_defaults(run=_refresh)

    p = commands.add_parser("verify", help="recompute a receipt bundle offline")
    p.add_argument("--bundle", type=Path, required=True)
    p.set_defaults(run=_verify)

    p = commands.add_parser("simulate", help="evaluate the four candidate share rules")
    p.add_argument("--data", type=Path, default=Path("data"))
    p.add_argument("--out", type=Path, default=Path("data") / MECHANISMS)
    p.set_defaults(run=_simulate)

    p = commands.add_parser("dispute", help="write the governance issue text for a verified bundle")
    p.add_argument("--bundle", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.set_defaults(run=_dispute)

    p = commands.add_parser("serve", help="serve the JSON API and optional static files")
    p.add_argument("--data", type=Path, default=Path("data"))
    p.add_argument("--static", type=Path, help="directory with a web build")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8080)
    p.set_defaults(run=_serve)

    args = parser.parse_args(argv)
    try:
        return int(args.run(args))
    except (FetchError, CanonicalError, OSError, ValueError, KeyError) as error:
        print(f"error: {type(error).__name__}: {error}", file=sys.stderr)
        return 2

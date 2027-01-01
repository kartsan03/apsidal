import http.client
import json
import tempfile
import threading
import unittest
from pathlib import Path

from apsidal.cli import ROUTES, make_server

import support


class ApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.folder = tempfile.TemporaryDirectory()
        root = Path(cls.folder.name) / "web"
        root.mkdir()
        (root / "index.html").write_text("<p>ok</p>")
        (Path(cls.folder.name) / "secret.txt").write_text("no")
        cls.server = make_server(support.DATA, 0, root)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()
        cls.folder.cleanup()

    def call(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=10)
        try:
            connection.request(method, path, body, headers or {})
            response = connection.getresponse()
            return response.status, response.read()
        finally:
            connection.close()

    def test_documents(self):
        for route, name in ROUTES.items():
            status, body = self.call("GET", route)
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(body), support.document(name))
        self.assertEqual(json.loads(self.call("GET", "/api/v1/health")[1])["ok"], True)

    def test_verify(self):
        bundle = support.case()
        status, body = self.call("POST", "/api/v1/verify", json.dumps(bundle))
        self.assertEqual((status, json.loads(body)["ok"]), (200, True))
        bundle["payments"].pop(0)
        report = json.loads(self.call("POST", "/api/v1/verify", json.dumps(bundle))[1])
        self.assertFalse(report["ok"])
        self.assertEqual(report["first_mismatch"]["path"], "/payments/0")

    def test_bad_requests(self):
        self.assertEqual(self.call("POST", "/api/v1/verify", "{")[0], 400)
        self.assertEqual(self.call("POST", "/api/v1/verify", "")[0], 411)
        self.assertEqual(self.call("POST", "/api/v1/verify", None, {"Content-Length": str(10**9)})[0], 413)
        self.assertEqual(self.call("POST", "/api/v1/other", "{}")[0], 404)
        self.assertEqual(self.call("GET", "/api/v1/other")[0], 404)

    def test_static_files_stay_inside_the_root(self):
        self.assertEqual(self.call("GET", "/")[1], b"<p>ok</p>")
        for path in ("/../secret.txt", "/%2e%2e/secret.txt", "/missing.js"):
            self.assertEqual(self.call("GET", path)[0], 404)

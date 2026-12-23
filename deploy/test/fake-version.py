"""A stand-in for the version server's /v2/update, for the image tests.
The live version server has no /v2/update yet.

    python3 fake-version.py <bind address> <port> <candidates.json> <agent version>

candidates.json is a list of candidates, re-read on every request so a test
can change what is announced:

    [{"version": "1.24.0", "severity": "normal", "autoInstallAfter": "2099-01-01T00:00:00Z"}]

Missing fields get defaults: commit null, releasedAt now, held false,
autoInstallAfter far in the future (nothing installs by itself). Only
candidates newer than ?v= are returned, like the real server. A candidate with
"channel": "beta" goes to agents on beta, which get all of them but the commit
they run.
"""
import datetime
import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

BIND, PORT, FILE, AGENT = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4]


def vtuple(v):
    return tuple(int(x) for x in v.split("-")[0].split("."))


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        u = urlparse(self.path)
        if u.path != "/v2/update":
            self.send_error(404)
            return
        q = parse_qs(u.query)
        channel = q.get("channel", ["stable"])[0]
        current = q.get("v", ["0.0.0"])[0]
        try:
            with open(FILE) as f:
                listed = json.load(f)
        except FileNotFoundError:
            listed = []
        now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        cands = []
        for c in listed:
            if c.get("channel", "stable") != channel:
                continue
            if channel == "stable" and vtuple(c["version"]) <= vtuple(current):
                continue
            if channel == "beta" and c["commit"] == q.get("commit", [""])[0]:
                continue
            cands.append({
                "version": c["version"],
                "commit": c.get("commit"),
                "releasedAt": c.get("releasedAt", now),
                "severity": c.get("severity", "normal"),
                "advisory": c.get("advisory"),
                "held": c.get("held", False),
                "autoInstallAfter": c.get("autoInstallAfter", "2099-01-01T00:00:00Z"),
            })
        body = json.dumps({"schema": 2, "channel": channel, "checkedAt": now,
                           "candidates": cands, "agent": {"version": AGENT}}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        sys.stderr.write("fake-version: " + (fmt % args) + "\n")


ThreadingHTTPServer((BIND, PORT), Handler).serve_forever()

"""A tiny JMAP stand-in for the installer tests: /.well-known/jmap answers
with a session that has capabilities, everything else 404."""
import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

SESSION = {
    "capabilities": {"urn:ietf:params:jmap:core": {}, "urn:ietf:params:jmap:mail": {}},
    "accounts": {},
    "primaryAccounts": {},
    "username": "",
    "apiUrl": "/jmap/",
    "downloadUrl": "/download/{accountId}/{blobId}/{name}?accept={type}",
    "uploadUrl": "/upload/{accountId}/",
    "eventSourceUrl": "/eventsource/",
    "state": "0",
}


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.split("?")[0] in ("/.well-known/jmap", "/jmap/session"):
            body = json.dumps(SESSION).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_error(404)

    def log_message(self, *args):
        pass


ThreadingHTTPServer((sys.argv[1], int(sys.argv[2])), Handler).serve_forever()

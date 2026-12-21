"""Runs a command in a QEMU guest through the QEMU guest agent, for the
image tests: the image keeps SSH off, so the tests talk to the guest the
way a hypervisor does.

    python3 qga.py <socket> ping
    python3 qga.py <socket> exec '<shell command>' [timeout seconds]
    python3 qga.py <socket> wait [timeout seconds]

exec prints the command's output and exits with its status. The guest
runs the command as root with /bin/sh -c.
"""
import base64
import json
import random
import socket
import sys
import time


class Agent:
    def __init__(self, path, timeout=10):
        self.s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.s.settimeout(timeout)
        self.s.connect(path)
        self.buf = b""
        self.sync()

    def _send(self, msg):
        self.s.sendall(json.dumps(msg).encode() + b"\n")

    def _recv(self):
        while b"\n" not in self.buf:
            chunk = self.s.recv(65536)
            if not chunk:
                raise ConnectionError("guest agent closed the socket")
            self.buf += chunk
        line, self.buf = self.buf.split(b"\n", 1)
        line = line.strip(b"\xff").strip()
        if not line:
            return self._recv()
        return json.loads(line)

    def sync(self):
        # A fresh id flushes answers to earlier requests that nobody read.
        sid = random.randint(1, 2**31)
        self.s.sendall(b"\xff")
        self._send({"execute": "guest-sync-delimited", "arguments": {"id": sid}})
        while True:
            r = self._recv()
            if r.get("return") == sid:
                return

    def call(self, cmd, **args):
        msg = {"execute": cmd}
        if args:
            msg["arguments"] = args
        self._send(msg)
        r = self._recv()
        if "error" in r:
            raise RuntimeError(f"{cmd}: {r['error'].get('desc', r['error'])}")
        return r.get("return")

    def exec(self, command, timeout=600):
        pid = self.call("guest-exec", path="/bin/sh", arg=["-c", command], **{"capture-output": True})["pid"]
        deadline = time.time() + timeout
        while time.time() < deadline:
            st = self.call("guest-exec-status", pid=pid)
            if st.get("exited"):
                out = base64.b64decode(st.get("out-data", "")).decode(errors="replace")
                err = base64.b64decode(st.get("err-data", "")).decode(errors="replace")
                return st.get("exitcode", 1), out, err
            time.sleep(0.3)
        raise TimeoutError(f"{command!r} did not finish within {timeout} s")


def main():
    path, what = sys.argv[1], sys.argv[2]
    if what == "wait":
        limit = float(sys.argv[3]) if len(sys.argv) > 3 else 300
        deadline = time.time() + limit
        while time.time() < deadline:
            try:
                Agent(path, timeout=3).call("guest-ping")
                return 0
            except (OSError, ConnectionError, RuntimeError, ValueError):
                time.sleep(2)
        print(f"the guest agent did not answer within {limit:.0f} s", file=sys.stderr)
        return 1
    a = Agent(path)
    if what == "ping":
        a.call("guest-ping")
        return 0
    if what == "exec":
        timeout = float(sys.argv[4]) if len(sys.argv) > 4 else 600
        code, out, err = a.exec(sys.argv[3], timeout)
        sys.stdout.write(out)
        sys.stderr.write(err)
        return code
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())

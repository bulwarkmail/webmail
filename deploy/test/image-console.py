"""Answers a Bulwark machine image's first boot on the serial console, the
way an admin without cloud-init does, and checks the result.

    python3 deploy/test/image-console.py <bulwark-webmail-<version>-<amd64|arm64>.qcow2>

Boots the image in QEMU/KVM without a seed (no cloud-init) and goes
through the console dialogue: a wrong hostname, then the right one; a
static address (first without a prefix length, then right); an
unreachable JMAP server, then a fake one on this machine; an SSH key for
the user admin; the DNS check skipped when setup's preflight reports it.
Then it checks the banner above the login prompt, that no account logs
in without a password on the console, the static address, SSH with the
key, that the webmail answers behind Caddy, and that no kernel message
below error level reached the console after the dialog started.

Needs pexpect, qemu-img and qemu-system-x86_64 or qemu-system-aarch64 with
AAVMF. An image of another architecture than the machine's, or a machine
without KVM, runs emulated (TCG); the waits are then SLOW (default 6)
times longer. WORK (default /var/tmp/bulwark-image-console) holds the
guest. Ports bind to 127.0.0.1 above 20000.
"""
import os
import platform
import random
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time

import pexpect
import pexpect.fdpexpect

HERE = os.path.dirname(os.path.abspath(__file__))
SLOW = 1


def t(seconds):
    """A wait, scaled for emulation."""
    return seconds * SLOW


def qemu_command(image, run):
    """QEMU for the image's architecture, with KVM when it can have it."""
    global SLOW
    arch = "arm64" if image.endswith("-arm64.qcow2") else "amd64"
    host = {"x86_64": "amd64", "aarch64": "arm64"}.get(platform.machine(), platform.machine())
    if arch == host and os.access("/dev/kvm", os.W_OK):
        accel = ["-accel", "kvm", "-cpu", "host", "-smp", "2"]
    else:
        accel = ["-accel", "tcg,thread=multi", "-cpu", "max", "-smp", "4"]
        SLOW = int(os.environ.get("SLOW", "6"))
    if arch == "amd64":
        return ["qemu-system-x86_64", "-machine", "q35", *accel]
    vars_fd = os.path.join(run, "efivars.fd")
    shutil.copy("/usr/share/AAVMF/AAVMF_VARS.fd", vars_fd)
    return ["qemu-system-aarch64", "-machine", "virt", *accel,
            "-drive", "if=pflash,format=raw,readonly=on,file=/usr/share/AAVMF/AAVMF_CODE.fd",
            "-drive", f"if=pflash,format=raw,file={vars_fd}"]


def main():
    image = os.path.abspath(sys.argv[1])
    work = os.environ.get("WORK", "/var/tmp/bulwark-image-console")
    os.makedirs(work, exist_ok=True)
    run = tempfile.mkdtemp(prefix="run-", dir=work)
    jmap_port = random.randint(20000, 29999)
    ssh_port = random.randint(30000, 39999)
    procs = []
    try:
        jmap = subprocess.Popen([sys.executable, os.path.join(HERE, "fake-jmap.py"), "127.0.0.1", str(jmap_port)])
        procs.append(jmap)
        disk = os.path.join(run, "disk.qcow2")
        subprocess.run(["qemu-img", "create", "-q", "-f", "qcow2", "-F", "qcow2", "-b", image, disk, "12G"], check=True)
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", os.path.join(run, "key")], check=True)
        pub = open(os.path.join(run, "key.pub")).read().strip()
        serial = os.path.join(run, "serial.sock")
        qemu = subprocess.Popen([
            *qemu_command(image, run), "-m", "3072", "-display", "none",
            "-serial", f"unix:{serial},server=on,wait=on",
            "-drive", f"file={disk},if=virtio,format=qcow2",
            "-nic", f"user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:{ssh_port}-:22",
            "-chardev", f"socket,path={run}/qga.sock,server=on,wait=off,id=qga0",
            "-device", "virtio-serial", "-device", "virtserialport,chardev=qga0,name=org.qemu.guest_agent.0",
        ])
        procs.append(qemu)
        for _ in range(100):
            if os.path.exists(serial):
                break
            time.sleep(0.1)
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.connect(serial)
        con = pexpect.fdpexpect.fdspawn(sock.fileno(), timeout=t(300), encoding="utf-8", codec_errors="replace")
        con.logfile_read = open(os.path.join(work, "console.log"), "w")
        dialogue(con, jmap_port, pub)
        checks(con, run, ssh_port)
        con.logfile_read.flush()
        quiet_console(os.path.join(work, "console.log"))
        print("PASSED: the console dialogue, the banner, no password logins, the static address, SSH with the key and the webmail")
        return 0
    finally:
        for p in procs:
            p.kill()
        if os.environ.get("KEEP") != "1":
            shutil.rmtree(run, ignore_errors=True)


def ask(con, prompt, answer, timeout=300):
    con.expect_exact(prompt, timeout=t(timeout))
    con.send(answer + "\r")


def dialogue(con, jmap_port, pub):
    t0 = time.time()
    con.expect_exact("first start of this machine", timeout=t(300))
    con.expect_exact("This machine needs a few answers before it serves the webmail.")
    print(f"ok    the first boot asks on the serial console after {time.time() - t0:.0f} s")
    ask(con, "Hostname for the webmail (like mail.example.com): ", "https://webmail.example.test")
    con.expect_exact('"https://webmail.example.test" is a URL; give the hostname alone, like mail.example.com')
    ask(con, "Hostname for the webmail (like mail.example.com): ", "webmail.example.test")
    print("ok    a URL as hostname is refused with setup's text")
    ask(con, "Network: dhcp or static [dhcp]: ", "static")
    ask(con, "Address with prefix length (like 192.0.2.10/24): ", "10.0.2.15")
    ask(con, "Gateway (like 192.0.2.1): ", "10.0.2.2")
    ask(con, "DNS servers, separated by spaces (like 192.0.2.53): ", "10.0.2.3")
    con.expect_exact('"10.0.2.15" is not an address with prefix length like 192.0.2.10/24')
    ask(con, "Network: dhcp or static [dhcp]: ", "static")
    ask(con, "Address with prefix length (like 192.0.2.10/24): ", "10.0.2.15/24")
    ask(con, "Gateway (like 192.0.2.1): ", "10.0.2.2")
    ask(con, "DNS servers, separated by spaces (like 192.0.2.53): ", "10.0.2.3")
    con.expect(r"ok    en\w+ has 10\.0\.2\.15/24, gateway 10\.0\.2\.2")
    print("ok    static network, after an address without prefix length was refused")
    ask(con, "Your mail server's JMAP URL (like https://mail.example.com): ", "http://10.0.2.2:1")
    con.expect_exact("http://10.0.2.2:1 refused the connection")
    ask(con, "Your mail server's JMAP URL (like https://mail.example.com) [http://10.0.2.2:1]: ", f"http://10.0.2.2:{jmap_port}")
    print("ok    an unreachable JMAP server is refused with setup's text")
    ask(con, "Type p for a password, k to paste an SSH key, Enter to skip: ", "k")
    ask(con, "Public key (one line, like ssh-ed25519 AAAA... you@laptop): ", pub)
    con.expect_exact("ok    SSH is on")
    print("ok    SSH key for admin")
    # The updates, then setup's preflight: the test hostname has no DNS.
    i = con.expect_exact(["s to skip the DNS check", "runs at https://webmail.example.test"], timeout=t(1500))
    if i == 0:
        con.send("s\r")
        print("ok    the DNS check failed on the console and was skipped")
        con.expect_exact("runs at https://webmail.example.test", timeout=t(900))
    con.expect(r"https://webmail\.example\.test/setup#token=[0-9a-f]{64}", timeout=t(120))
    print(f"ok    setup finished and printed the setup link, {time.time() - t0:.0f} s after the first prompt")


def quiet_console(log):
    # Kernel and systemd lines below error level stay off the console once
    # the dialog runs (image prepare's kernel.printk drop-in).
    text = open(log, encoding="utf-8", errors="replace").read()
    text = text[text.find("first start of this machine"):]
    lines = re.findall(r"^\[\s*\d+\.\d+\] .*$", text, re.M)
    if lines:
        raise SystemExit("FAILED: kernel messages on the console during the dialog:\n" + "\n".join(lines[:20]))
    print("ok    no kernel messages on the console after the dialog started")


def checks(con, run, ssh_port):
    con.expect(r"Bulwark Webmail [0-9.]+ runs at https://webmail\.example\.test \(this machine: 10\.0\.2\.15\)", timeout=t(300))
    con.expect(r"/setup#token=[0-9a-f]{64}", timeout=t(30))
    con.expect(r"login: ", timeout=t(120))
    print("ok    the banner above the login prompt names the address, the IP and the setup link")
    for user in ("root", "admin", "debian"):
        con.send(user + "\r")
        con.expect_exact("Password:", timeout=t(30))
        con.send("\r")
        con.expect_exact("Login incorrect", timeout=t(60))
        con.expect(r"login: ", timeout=t(60))
    print("ok    root, admin and debian don't log in without a password")
    out = subprocess.run(["ssh", "-i", os.path.join(run, "key"), "-p", str(ssh_port), "-o", "StrictHostKeyChecking=no",
                          "-o", "UserKnownHostsFile=/dev/null", "-o", "LogLevel=ERROR", "-o", "ConnectTimeout=10",
                          "admin@127.0.0.1", "id -un; ip -4 -o addr show scope global; cat /etc/systemd/network/10-bulwark.network; sudo -n true 2>&1 || echo no-sudo-without-password"],
                         capture_output=True, text=True, timeout=t(60))
    if out.returncode != 0 or not out.stdout.startswith("admin"):
        raise SystemExit(f"FAILED: ssh with the key: {out.stderr}")
    if "10.0.2.15/24" not in out.stdout or "Gateway=10.0.2.2" not in out.stdout:
        raise SystemExit(f"FAILED: static address: {out.stdout}")
    print("ok    SSH with the key as admin; the static address is in place")
    issue = subprocess.run(["ssh", "-i", os.path.join(run, "key"), "-p", str(ssh_port), "-o", "StrictHostKeyChecking=no",
                            "-o", "UserKnownHostsFile=/dev/null", "-o", "LogLevel=ERROR", "-o", "ConnectTimeout=10",
                            "admin@127.0.0.1", "stat -c %a /etc/issue.d/bulwark.issue; cat /etc/issue.d/bulwark.issue 2>/dev/null; true"],
                           capture_output=True, text=True, timeout=t(60))
    if issue.stdout.strip() != "600":
        raise SystemExit(f"FAILED: a user without root rights reads the setup link: {issue.stdout} {issue.stderr}")
    print("ok    only root reads the banner with the setup link")
    # Caddy can't get a certificate in a guest; ask the webmail behind it.
    web = subprocess.run(["ssh", "-i", os.path.join(run, "key"), "-p", str(ssh_port), "-o", "StrictHostKeyChecking=no",
                          "-o", "UserKnownHostsFile=/dev/null", "-o", "LogLevel=ERROR", "-o", "ConnectTimeout=10",
                          "admin@127.0.0.1", "up=$(sed -n 's/^# live //p' /etc/caddy/bulwark-upstream.caddy); "
                          "echo \"upstream $up\"; curl -fsS -o /dev/null http://$up/api/ready && "
                          "curl -fsS -o /dev/null -w '%{http_code}\\n' http://127.0.0.1:3000/api/ready"],
                         capture_output=True, text=True, timeout=t(60))
    if web.returncode != 0 or not web.stdout.strip().endswith("200"):
        raise SystemExit(f"FAILED: the webmail behind Caddy: {web.stdout} {web.stderr}")
    print(f"ok    the webmail answers /api/ready behind Caddy ({web.stdout.splitlines()[0]})")
    pw = subprocess.run(["ssh", "-p", str(ssh_port), "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null",
                         "-o", "PreferredAuthentications=password", "-o", "PubkeyAuthentication=no", "-o", "BatchMode=yes",
                         "-o", "ConnectTimeout=10", "root@127.0.0.1", "true"], capture_output=True, text=True, timeout=t(60))
    if pw.returncode == 0:
        raise SystemExit("FAILED: root logs in over SSH without a key")
    print("ok    no password login over SSH")


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env bash
# Smoke test of a Bulwark Webmail machine image (qcow2) in QEMU/KVM. The
# same script runs locally and in CI (.github/workflows/image-smoke.yml).
#
#   deploy/test/image-smoke.sh <bulwark-webmail-<version>-<amd64|arm64>.qcow2>
#
# An image of another architecture than the machine's, or a machine
# without KVM, runs emulated (TCG); the waits are then SLOW times longer.
#
# 1. First boot from a NoCloud seed that answers everything: proxy "local"
#    (no certificate can be issued in a guest), a fake JMAP server and a
#    fake version server in the guest, webmail PREVIOUS pinned.
# 2. /api/ready through the proxy; no password works and sshd is off; the
#    host keys and machine-id are new; the root disk grew to the disk's
#    size; the guest agent answers (the test talks to the guest only
#    through it).
# 3. The agent updates PREVIOUS to the image's webmail, verified against
#    the real build provenance, while a curl loop through the proxy must
#    never fail; a sentinel in the data volume survives.
# 4. Two broken releases from a registry in the guest (dev.json
#    allowUnsigned, for these two only): one never ready, one ready that
#    writes into the data and dies. Each rolls back with the right reason,
#    the sentinel stays, the version lands in skipped, and a later check
#    does not try it again.
# 5. A second boot of the same image on a larger disk: other machine-id,
#    other host keys, the larger disk.
#
# Environment:
#   WEBMAIL    the webmail release the image carries (default: the version
#              in its name; a dry run's 0.0.0-dryrun.N image needs it)
#   PREVIOUS   the release the guest starts on (default: the newest release
#              before WEBMAIL on GitHub)
#   SLOW       factor for the waits (default 1 with KVM, 6 emulated)
#   WORK       guests and logs (default /var/tmp/bulwark-image-smoke)
#   KEEP=1     leave the first guest running
#
# The fake version server announces the image's own agent (the version in
# its name), so the agent does not update itself during the test.
#
# Guests use user-mode networking; the only forwarded port (SSH, to check
# that nothing answers) is bound to 127.0.0.1 above 20000.
# shellcheck disable=SC2016
set -euo pipefail

image=$(cd "$(dirname "${1:?usage: image-smoke.sh <image.qcow2>}")" && pwd)/$(basename "$1")
here=$(cd "$(dirname "$0")" && pwd)
WORK=${WORK:-/var/tmp/bulwark-image-smoke}
name_version=$(basename "$image" | sed -n 's/^bulwark-webmail-\(.*\)-\(amd64\|arm64\)\.qcow2$/\1/p')
image_arch=$(basename "$image" | sed -n 's/^bulwark-webmail-.*-\(amd64\|arm64\)\.qcow2$/\1/p')
[ -n "$name_version" ] || {
	echo "image-smoke.sh: name the image bulwark-webmail-<version>-<amd64|arm64>.qcow2" >&2
	exit 2
}
version=${WEBMAIL:-$name_version}
case "$version" in
*-dryrun*)
	echo "image-smoke.sh: $image is a dry run's image; set WEBMAIL to the webmail release it carries" >&2
	exit 2
	;;
esac
if [ -z "${PREVIOUS:-}" ]; then
	# Without a token GitHub allows 60 requests an hour per address, which the
	# runners share.
	auth=()
	[ -z "${GH_TOKEN:-}" ] || auth=(-H "Authorization: Bearer $GH_TOKEN")
	PREVIOUS=$(curl -fsSL --retry 3 "${auth[@]}" "https://api.github.com/repos/bulwarkmail/webmail/releases?per_page=30" |
		python3 -c 'import json,sys
v=sys.argv[1]; t=lambda s: tuple(int(x) for x in s.lstrip("v").split("-")[0].split("."))
rel=[r["tag_name"].lstrip("v") for r in json.load(sys.stdin) if not r["draft"] and not r["prerelease"]]
print(max((r for r in rel if t(r) < t(v)), key=t))' "$version")
fi
bump() { python3 -c 'import sys; a=sys.argv[1].split("."); a[2]=str(int(a[2])+int(sys.argv[2])); print(".".join(a))' "$1" "$2"; }
broken1=$(bump "$version" 1)
broken2=$(bump "$version" 2)

run="$WORK/run-$$"
mkdir -p "$run"
start=$(date +%s)
log() { printf '\n== [%4ss] %s\n' "$(($(date +%s) - start))" "$*" >&2; }
ok() { printf 'ok    %s\n' "$*" >&2; }
die() {
	printf 'FAILED: %s\n' "$*" >&2
	exit 1
}

qpid=""
stop_guest() {
	if [ -n "$qpid" ]; then
		kill "$qpid" 2>/dev/null || true
		for _ in $(seq 1 20); do kill -0 "$qpid" 2>/dev/null || break; sleep 0.5; done
		qpid=""
	fi
}
cleanup() {
	status=$?
	if [ $status -ne 0 ] && [ -f "$run/console.log" ]; then
		echo "--- console (last 60 lines)" >&2
		tail -60 "$run/console.log" >&2 || true
		g 'journalctl -u bulwark-firstboot -u bulwark-agent --no-pager -n 120' >&2 2>/dev/null || true
	fi
	if [ "${KEEP:-}" = 1 ]; then
		echo "kept: $run (guest agent socket $run/qga.sock)" >&2
	else
		stop_guest
		rm -rf "$run"
	fi
	exit $status
}
trap cleanup EXIT INT TERM

host_arch=$(uname -m)
case "$host_arch" in x86_64) host_arch=amd64 ;; aarch64) host_arch=arm64 ;; esac
if [ "$image_arch" = "$host_arch" ] && [ -w /dev/kvm ]; then
	accel=(-accel kvm -cpu host -smp 2)
	SLOW=${SLOW:-1}
else
	accel=(-accel "tcg,thread=multi" -cpu max -smp 4)
	SLOW=${SLOW:-6}
fi
if [ "$image_arch" = amd64 ]; then
	qemu=(qemu-system-x86_64 -machine q35)
else
	qemu=(qemu-system-aarch64 -machine virt
		-drive "if=pflash,format=raw,readonly=on,file=/usr/share/AAVMF/AAVMF_CODE.fd"
		-drive "if=pflash,format=raw,file=$run/efivars.fd")
	cp /usr/share/AAVMF/AAVMF_VARS.fd "$run/efivars.fd"
fi
# slow <seconds>: a wait scaled for emulation.
slow() { echo $(($1 * SLOW)); }

# boot <disk> <seed or ""> <ssh port>
boot() {
	local disk=$1 seed=$2 port=$3
	local extra=()
	[ -n "$seed" ] && extra=(-drive "file=$seed,if=virtio,format=raw,readonly=on")
	rm -f "$run/qga.sock"
	"${qemu[@]}" "${accel[@]}" -m 3072 -display none \
		-serial "file:$run/console.log" \
		-drive "file=$disk,if=virtio,format=qcow2,discard=unmap" "${extra[@]}" \
		-nic "user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:$port-:22" \
		-chardev "socket,path=$run/qga.sock,server=on,wait=off,id=qga0" \
		-device virtio-serial -device "virtserialport,chardev=qga0,name=org.qemu.guest_agent.0" \
		-pidfile "$run/qemu.pid" -daemonize
	qpid=$(cat "$run/qemu.pid")
	python3 "$here/qga.py" "$run/qga.sock" wait "$(slow 300)" || die "the guest agent did not answer"
}
# g runs a shell command in the guest as root.
g() { python3 "$here/qga.py" "$run/qga.sock" exec "$1" "$(slow "${2:-600}")"; }
check() {
	local what=$1
	shift
	if g "$@" >"$run/check.out" 2>&1; then
		ok "$what"
	else
		cat "$run/check.out" >&2
		die "$what"
	fi
}
# wait_for <what> <seconds> <command>
wait_for() {
	local what=$1 limit=$2 cmd=$3
	local deadline=$(($(date +%s) + limit * SLOW))
	while [ "$(date +%s)" -lt "$deadline" ]; do
		if g "$cmd" >/dev/null 2>&1; then
			ok "$what"
			return 0
		fi
		# The guest may reboot to finish its updates.
		python3 "$here/qga.py" "$run/qga.sock" wait "$(slow 120)" >/dev/null 2>&1 || true
		sleep 5
	done
	die "$what (waited $((limit * SLOW)) s)"
}
status_field() { g "bulwark status --json | python3 -c 'import json,sys; d=json.load(sys.stdin)[\"data\"]; print($1)'"; }
ssh_silent() {
	# Something listening would send its SSH banner within a few seconds.
	python3 - "$1" <<'EOF'
import socket, sys
s = socket.create_connection(("127.0.0.1", int(sys.argv[1])), timeout=5)
s.settimeout(5)
try:
    data = s.recv(64)
except (ConnectionResetError, socket.timeout):
    data = b""
sys.exit(1 if data.startswith(b"SSH-") else 0)
EOF
}
b64() { base64 -w0 "$1"; }

# --- 1. first boot ----------------------------------------------------------
log "image $name_version ($image_arch, ${accel[1]}) with webmail $version, starting on $PREVIOUS; broken releases $broken1 and $broken2"
qemu-img create -q -f qcow2 -F qcow2 -b "$image" "$run/disk1.qcow2" 20G
cat >"$run/user-data" <<EOF
#cloud-config
hostname: bulwark-smoke
fqdn: webmail.example.test
bootcmd:
  - [sh, -c, "mkdir -p /var/lib/bw-test && echo $(b64 "$here/fake-jmap.py") | base64 -d > /var/lib/bw-test/fake-jmap.py && echo $(b64 "$here/fake-version.py") | base64 -d > /var/lib/bw-test/fake-version.py && touch /var/lib/bw-test/candidates.json && (test -s /var/lib/bw-test/candidates.json || echo '[]' > /var/lib/bw-test/candidates.json)"]
  - [systemd-run, --no-block, --unit, bw-fake-jmap, python3, /var/lib/bw-test/fake-jmap.py, 127.0.0.1, "8080"]
  - [systemd-run, --no-block, --unit, bw-fake-version, python3, /var/lib/bw-test/fake-version.py, 127.0.0.1, "8090", /var/lib/bw-test/candidates.json, "$name_version"]
write_files:
  - path: /etc/bulwark/firstboot.json
    permissions: "0644"
    content: |
      {"jmapUrl": "http://127.0.0.1:8080", "proxy": "local", "version": "$PREVIOUS", "channel": "stable", "updateWait": 300}
  - path: /etc/bulwark/dev.json
    permissions: "0644"
    content: |
      {"versionServer": "http://127.0.0.1:8090", "readyTimeout": $(slow 180), "readyStable": 5, "watch": 30}
EOF
printf 'instance-id: smoke-%s\nlocal-hostname: bulwark-smoke\n' "$$" >"$run/meta-data"
cloud-localds "$run/seed.img" "$run/user-data" "$run/meta-data"
port=$((20000 + RANDOM % 20000))
log "first boot (SSH port probe on 127.0.0.1:$port)"
boot "$run/disk1.qcow2" "$run/seed.img" "$port"
wait_for "the first boot finished" 1200 'test -e /var/lib/bulwark/firstboot.done'
boot1=$(($(date +%s) - start))

# --- 2. the machine ---------------------------------------------------------
check "the webmail answers /api/ready through the proxy" 'curl -fsS -o /dev/null http://127.0.0.1:3000/api/ready'
[ "$(status_field 'd["current"]["version"]')" = "$PREVIOUS" ] || die "not on $PREVIOUS"
ok "runs $PREVIOUS"
check "no account has a usable password" '! awk -F: '\''$2 == "" || $2 !~ /^[!*]/'\'' /etc/shadow | grep .'
check "sshd is masked and does not listen" 'systemctl is-enabled ssh.service | grep -qx masked && ! ss -Hltn | grep -q ":22 "'
ssh_silent "$port" || die "something answers SSH on the forwarded port"
ok "nothing answers on the SSH port from outside"
check "the firewall is on and keeps 22 closed" 'ufw status | grep -q "Status: active" && ! ufw status | grep -qE "^22(/tcp)? "'
check "no build user is left, no account has a key" '! grep -q "^packer:" /etc/passwd && ! find /root /home -name authorized_keys -size +0 | grep .'
check "the root file system grew to the 20 GB disk" 'test "$(df -B1 --output=size / | tail -1)" -gt $((19 * 1024 * 1024 * 1024))'
check "the console banner names the address and the setup link" 'grep -q "http://127.0.0.1:3000" /etc/issue.d/bulwark.issue && grep -q "/setup#token=[0-9a-f]\{64\}" /etc/issue.d/bulwark.issue'
check "the setup link is root's, and not in the journal" 'test "$(stat -c %a /etc/issue.d/bulwark.issue)" = 600 && ! journalctl -u bulwark-firstboot --no-pager | grep -q "setup#token="'
check "the first boot took the hostname from cloud-init" 'journalctl -u bulwark-firstboot | grep -q "answers from file+cloud-init"'
check "the first boot ran once and is off" 'test "$(systemctl is-enabled bulwark-firstboot.service)" = disabled'
mid1=$(g 'cat /etc/machine-id')
key1=$(g 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub')
if [ -z "$mid1" ] || [ -z "$key1" ]; then die "no machine-id or host key"; fi
ok "machine-id $mid1"

# --- 3. update to this release ----------------------------------------------
log "update $PREVIOUS -> $version through the agent"
vol=$(g 'docker volume inspect -f "{{.Mountpoint}}" bulwark-data')
g "echo sentinel-$$ > '$vol/bulwark-smoke-sentinel'"
g "echo '[{\"version\": \"$version\"}]' > /var/lib/bw-test/candidates.json"
g 'systemd-run --unit bw-curl-loop sh -c "while :; do if curl -fsS -o /dev/null -m 5 http://127.0.0.1:3000/api/ready; then echo ok; else echo FAIL \$(date +%T.%N); fi; sleep 0.2; done > /var/lib/bw-test/curl.log 2>&1"'
t=$(date +%s)
g "bulwark update --version $version --json" 900 >"$run/update.json" || {
	cat "$run/update.json" >&2
	die "the update failed"
}
update_s=$(($(date +%s) - t))
sleep 3
g 'systemctl stop bw-curl-loop'
python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert d["ok"] and d["data"]["result"]=="ok", d' "$run/update.json" || die "update result"
[ "$(status_field 'd["current"]["version"]')" = "$version" ] || die "not on $version after the update"
ok "the agent updated to $version in $update_s s (build provenance verified)"
fails=$(g 'grep -c FAIL /var/lib/bw-test/curl.log || true')
oks=$(g 'grep -c ^ok /var/lib/bw-test/curl.log || true')
if [ "$fails" != 0 ] || [ "$oks" -lt 20 ]; then
	g 'grep FAIL /var/lib/bw-test/curl.log | head' >&2
	die "requests through the proxy failed during the swap ($fails of $((fails + oks)))"
fi
ok "$oks requests through the proxy during the swap, none failed"
check "the sentinel survived the update" "grep -qx sentinel-$$ '$vol/bulwark-smoke-sentinel'"

# --- 4. broken releases -----------------------------------------------------
log "broken releases from a registry in the guest"
g 'docker run -d --name bw-registry --restart always -p 127.0.0.1:5000:5000 registry:2 >/dev/null' 300 || die "registry"
g 'mkdir -p /var/lib/bw-test/never /var/lib/bw-test/dies &&
cat > /var/lib/bw-test/never/Dockerfile <<EOF
FROM busybox:1.37
USER 1001
CMD ["sleep", "3600"]
EOF
cat > /var/lib/bw-test/dies/run.sh <<EOF
#!/bin/sh
mkdir -p /tmp/www/api && echo ok > /tmp/www/api/ready
httpd -f -p 3000 -h /tmp/www &
sleep 12
echo broken > /app/data/bulwark-smoke-broken && echo "wrote /app/data/bulwark-smoke-broken"
sleep 10
echo "dying now"
exit 1
EOF
chmod 0755 /var/lib/bw-test/dies/run.sh
cat > /var/lib/bw-test/dies/Dockerfile <<EOF
FROM busybox:1.37
COPY run.sh /run.sh
USER 1001
CMD ["/run.sh"]
EOF' || die "Dockerfiles"
g "docker build -q -t 127.0.0.1:5000/bulwark/webmail:$broken1 /var/lib/bw-test/never >/dev/null &&
   docker build -q -t 127.0.0.1:5000/bulwark/webmail:$broken2 /var/lib/bw-test/dies >/dev/null &&
   docker push -q 127.0.0.1:5000/bulwark/webmail:$broken1 >/dev/null && docker push -q 127.0.0.1:5000/bulwark/webmail:$broken2 >/dev/null" 600 || die "build the broken images"
g 'printf "%s\n" "{\"versionServer\": \"http://127.0.0.1:8090\", \"stableImage\": \"127.0.0.1:5000/bulwark/webmail\", \"allowUnsigned\": true, \"readyTimeout\": 40, \"readyStable\": 5, \"watch\": 45}" > /etc/bulwark/dev.json && systemctl restart bulwark-agent && sleep 5'

g "echo '[{\"version\": \"$broken1\"}]' > /var/lib/bw-test/candidates.json"
g "bulwark update --version $broken1 --json" 600 >"$run/broken1.json" || true
python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); r=d["data"]; assert r["result"]=="rolled-back" and r["reason"]=="not-ready", d' "$run/broken1.json" ||
	{ cat "$run/broken1.json" >&2; die "$broken1 (never ready) did not roll back with not-ready"; }
ok "$broken1 (never ready) rolled back: not-ready"

g "echo '[{\"version\": \"$broken1\"}, {\"version\": \"$broken2\"}]' > /var/lib/bw-test/candidates.json"
g "bulwark update --version $broken2 --json" 600 >"$run/broken2.json" || true
python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); r=d["data"]; assert r["result"]=="rolled-back" and r["reason"]=="died-after-switch", d' "$run/broken2.json" ||
	{ cat "$run/broken2.json" >&2; die "$broken2 (dies after the switch) did not roll back with died-after-switch"; }
ok "$broken2 (ready, writes, dies) rolled back: died-after-switch"
run2=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["data"]["id"])' "$run/broken2.json")
check "$broken2 wrote into the data before it died" "bulwark logs --run $run2 | grep -q 'wrote /app/data/bulwark-smoke-broken'"
check "the restore took its write back out" "! test -e '$vol/bulwark-smoke-broken'"
check "the sentinel survived both" "grep -qx sentinel-$$ '$vol/bulwark-smoke-sentinel'"
check "the webmail answers again" 'curl -fsS -o /dev/null http://127.0.0.1:3000/api/ready'
g 'cat /var/lib/bulwark/control/out/status.json' >"$run/status.json"
python3 - "$run/status.json" "$version" "$broken1" "$broken2" <<'EOF' || die "status after the rollbacks"
import json, sys
s = json.load(open(sys.argv[1]))
v, b1, b2 = sys.argv[2:]
assert s["current"]["version"] == v, s["current"]
assert b1 in s["skipped"] and b2 in s["skipped"], s["skipped"]
assert s["last"]["result"] == "rolled-back" and s["last"]["reason"] == "died-after-switch", s["last"]
EOF
ok "status: on $version, last rolled-back (died-after-switch), skipped $broken1 and $broken2"

# Announced as security releases that are due now: a check must not try
# them again.
g "echo '[{\"version\": \"$broken1\", \"severity\": \"security\", \"autoInstallAfter\": \"2020-01-01T00:00:00Z\"}, {\"version\": \"$broken2\", \"severity\": \"security\", \"autoInstallAfter\": \"2020-01-01T00:00:00Z\"}]' > /var/lib/bw-test/candidates.json"
g 'bulwark set security-immediately on >/dev/null'
runs_before=$(g 'python3 -c "import json; print(len(json.load(open(\"/var/lib/bulwark/history.json\"))))"')
g 'bulwark check --json >/dev/null' || die "check"
sleep 20
runs_after=$(g 'python3 -c "import json; print(len(json.load(open(\"/var/lib/bulwark/history.json\"))))"')
[ "$runs_before" = "$runs_after" ] || die "a check started another run ($runs_before -> $runs_after runs)"
g 'bulwark update --json' >"$run/again.json" || true
python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert not d["ok"] and d["error"]["code"]=="no-update", d' "$run/again.json" ||
	{ cat "$run/again.json" >&2; die "update offers a skipped version"; }
ok "a later check does not retry the skipped versions"

if [ "${KEEP:-}" = 1 ]; then
	log "kept the first guest; skipping the second boot"
	exit 0
fi
stop_guest

# --- 5. a second machine from the same image --------------------------------
log "second boot of the same image on a 24 GB disk"
qemu-img create -q -f qcow2 -F qcow2 -b "$image" "$run/disk2.qcow2" 24G
printf '#cloud-config\nhostname: bulwark-second\n' >"$run/user-data2"
printf 'instance-id: second-%s\nlocal-hostname: bulwark-second\n' "$$" >"$run/meta-data2"
cloud-localds "$run/seed2.img" "$run/user-data2" "$run/meta-data2"
boot "$run/disk2.qcow2" "$run/seed2.img" "$((port + 1))"
wait_for "the second machine made its host keys" 300 'test -s /etc/ssh/ssh_host_ed25519_key.pub && test -s /etc/machine-id'
mid2=$(g 'cat /etc/machine-id')
key2=$(g 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub')
[ "$mid1" != "$mid2" ] || die "both machines have machine-id $mid1"
[ "$key1" != "$key2" ] || die "both machines have the host key $key1"
ok "other machine-id ($mid2) and other host keys"
wait_for "the second root file system grew to the 24 GB disk" 120 'test "$(df -B1 --output=size / | tail -1)" -gt $((23 * 1024 * 1024 * 1024))'
check "the second machine waits for answers and serves nothing" '! ss -Hltn | grep -qE ":(80|443|3000) "'
stop_guest

log "passed: first boot ${boot1} s, update ${update_s} s, all in $(($(date +%s) - start)) s"

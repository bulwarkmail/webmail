#!/usr/bin/env bash
# Runs the one-line installer in a throwaway QEMU/KVM guest booted from a
# distribution's official cloud image, and checks the result. The same
# script runs locally and in CI (.github/workflows/installer.yml).
#
#   deploy/test/installer-guest.sh <distro> [scenario]
#
#   distro    debian-12, debian-13, ubuntu-22.04, ubuntu-24.04
#   scenario  basic     --no-caddy install against a fake JMAP server, what
#                       the webmail's user can do through the shared
#                       directory (numbers out of reach, a request while the
#                       state can't be written), a trusted proxy on another
#                       machine, a second run, status, firewall, heartbeat,
#                       uninstall
#             caddy     the same with Caddy serving a hostname (the
#                       certificate can't be issued in a guest)
#             adopt     takes over a compose install of release 1.23.0
#                       that published port 3000, then moves it to Caddy
#                       with a hostname and back (a failed move first)
#             preflight runs setup into each preflight error and prints
#                       the messages
#             firewall  a hoster's rules in legacy iptables: setup leaves
#                       the firewall alone and doesn't turn ufw on
#             selfupdate  the agent updates itself from BULWARK_BIN to the
#                       build in SELFUPDATE_NEW, refuses a forged bundle and
#                       a binary that names another version, and the guard
#                       puts it back when the build in SELFUPDATE_BROKEN
#                       writes no heartbeat
#             failed-update  two broken releases from a registry in the
#                       guest that never get ready: one leaves the data
#                       alone (no restore), one changes it (the backup goes
#                       back in, a write the old version took meanwhile is
#                       lost and named in the log, a file name with terminal
#                       codes stays one plain line of it)
#             beta      two builds of main from ghcr.io: the older one is
#                       refused without --force, a rollback goes back
#             unreadable-config  an update to a release that runs as
#                       another user and can't read the admin config: it is
#                       rolled back with that reason, the old release serves
#                       again and the data is as before
#             adopt-update  takes over the compose install and works on its
#                       seven volumes: an update, a broken release that
#                       changes three of them (rolled back, the backup goes
#                       back in) and `bulwark rollback --restore-data`
#             updates-page  leaves a guest (KEEP=1) for the docs'
#                       screenshots of the console's Updates page: 1.24.0
#                       running, 1.24.1 available and broken, all of them
#                       the image in UPDATES_PAGE_IMAGE from a registry in
#                       the guest that answers as ghcr.io
#
# Environment:
#   BULWARK_BIN   the bulwark binary to test (default: built from deploy/agent)
#   SELFUPDATE_NEW, SELFUPDATE_BROKEN
#                 selfupdate: directories with bulwark-linux-<arch> and its
#                 .sigstore.json from agent-release.yml dry runs, newer than
#                 BULWARK_BIN (pre-release versions like 0.0.0-dryrun.2);
#                 the broken one must exit when the agent starts. BULWARK_BIN
#                 must be a dry run's build too, one that knows dev.json's
#                 agentRefs
#   SELFUPDATE_REFS
#                 selfupdate: the refs the dry runs ran on, for dev.json's
#                 agentRefs (default: refs/heads/main)
#   UNREADABLE_BASE
#                 unreadable-config: the webmail image the release is made
#                 from (default: ghcr.io/bulwarkmail/webmail-beta:latest,
#                 the newest build of main)
#   GH_TOKEN      beta: a token for GitHub's API, which lists main's commits
#                 (without one, 60 requests an hour per address)
#   WORK          downloads and guests (default /var/tmp/bulwark-installer-test)
#   SSH_PORT      host port forwarded to the guest's SSH (default: random > 20000)
#   DIRECT=1      run on this machine instead of a guest (CI runners without
#                 KVM only; refuses to run outside GitHub Actions)
#   DIRECT_FIREWALL=1  with DIRECT=1: let setup configure the runner's firewall too
#   KEEP=1        leave the guest running after the run
#   ARCH          amd64 or arm64 (default: this machine's). Another
#                 architecture than this machine's is emulated, which takes
#                 about ten times as long
#
# Guests use user-mode networking; the only forwarded port is SSH, bound to
# 127.0.0.1.
#
# Commands for the guest are written in single quotes on purpose: they
# expand there, not here.
# shellcheck disable=SC2016,SC2029
set -euo pipefail

distro=${1:?usage: installer-guest.sh <distro> [basic|caddy|adopt|preflight|firewall|failed-update|unreadable-config|adopt-update|beta|selfupdate|updates-page]}
scenario=${2:-basic}
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
WORK=${WORK:-/var/tmp/bulwark-installer-test}
host_arch=$(uname -m)
case "$host_arch" in
x86_64) host_arch=amd64 ;;
aarch64) host_arch=arm64 ;;
esac
arch=${ARCH:-$host_arch}
case "$arch" in
amd64 | arm64) ;;
*) echo "ARCH is amd64 or arm64" >&2 && exit 2 ;;
esac

log() { printf '\n== %s\n' "$*" >&2; }
die() {
	printf 'FAILED: %s\n' "$*" >&2
	exit 1
}

case "$distro" in
debian-12) image_url="https://cloud.debian.org/images/cloud/bookworm/latest/debian-12-genericcloud-$arch.qcow2" ;;
debian-13) image_url="https://cloud.debian.org/images/cloud/trixie/latest/debian-13-genericcloud-$arch.qcow2" ;;
ubuntu-22.04) image_url="https://cloud-images.ubuntu.com/releases/22.04/release/ubuntu-22.04-server-cloudimg-$arch.img" ;;
ubuntu-24.04) image_url="https://cloud-images.ubuntu.com/releases/24.04/release/ubuntu-24.04-server-cloudimg-$arch.img" ;;
*) die "unknown distro $distro" ;;
esac

version=$(tr -d '[:space:]' <"$repo/VERSION")
run="$WORK/run-$distro-$scenario-$$"
mkdir -p "$WORK/images" "$run"

# --- the binary and what install.sh downloads ---------------------------
dist="$run/dist"
mkdir -p "$dist"
if [ -n "${BULWARK_BIN:-}" ]; then
	cp "$BULWARK_BIN" "$dist/bulwark-linux-$arch"
else
	log "building bulwark $version for $arch"
	(cd "$repo/deploy/agent" && CGO_ENABLED=0 GOOS=linux GOARCH=$arch go build -trimpath \
		-ldflags "-s -w -X main.version=$version" -o "$dist/bulwark-linux-$arch" ./cmd/bulwark)
fi
(cd "$dist" && sha256sum "bulwark-linux-$arch" >SHA256SUMS)
cp "$repo/deploy/install.sh" "$dist/install.sh"
cp "$here/fake-jmap.py" "$run/fake-jmap.py"
cp "$here/fake-version.py" "$run/fake-version.py"

# --- guest ----------------------------------------------------------------
qpid=""
cleanup() {
	status=$?
	if [ -n "$qpid" ] && [ "${KEEP:-}" != "1" ]; then
		kill "$qpid" 2>/dev/null || true
		sleep 1
	fi
	if [ "${KEEP:-}" = "1" ]; then
		printf 'Guest kept: ssh -i %s -p %s bulwark@127.0.0.1\n' "$run/key" "${SSH_PORT:-}" >&2
	else
		rm -rf "$run"
	fi
	exit $status
}
trap cleanup EXIT INT TERM

if [ "${DIRECT:-}" = "1" ]; then
	[ "${GITHUB_ACTIONS:-}" = "true" ] || die "DIRECT=1 changes this machine; it only runs on a CI runner"
	g() { bash -c "$*"; }
	gput() { cp "$1" "$2"; }
else
	base="$WORK/images/$(basename "$image_url")"
	if [ ! -s "$base" ]; then
		log "downloading $image_url"
		curl -fsSL --retry 3 -o "$base.part" "$image_url"
		mv "$base.part" "$base"
	fi
	qemu-img create -q -f qcow2 -F qcow2 -b "$base" "$run/disk.qcow2" 16G
	ssh-keygen -q -t ed25519 -N "" -f "$run/key"
	cat >"$run/user-data" <<EOF
#cloud-config
hostname: bulwark-test
users:
  - name: bulwark
    sudo: ALL=(ALL) NOPASSWD:ALL
    shell: /bin/bash
    ssh_authorized_keys:
      - $(cat "$run/key.pub")
package_update: false
package_upgrade: false
EOF
	printf 'instance-id: %s\nlocal-hostname: bulwark-test\n' "bulwark-$$" >"$run/meta-data"
	cloud-localds "$run/seed.img" "$run/user-data" "$run/meta-data"
	SSH_PORT=${SSH_PORT:-$((20000 + RANDOM % 20000))}
	accel=(-accel tcg)
	smp=2
	boot_tries=120
	if [ "$arch" != "$host_arch" ]; then
		# Emulated: more cores and more patience.
		smp=4
		boot_tries=600
	elif [ -w /dev/kvm ]; then
		accel=(-accel kvm -cpu host)
	fi
	if [ "$arch" = amd64 ]; then
		qemu=(qemu-system-x86_64 -machine q35 "${accel[@]}")
	else
		cp /usr/share/AAVMF/AAVMF_VARS.fd "$run/vars.fd"
		qemu=(qemu-system-aarch64 -machine virt "${accel[@]}"
			-drive "if=pflash,format=raw,readonly=on,file=/usr/share/AAVMF/AAVMF_CODE.fd"
			-drive "if=pflash,format=raw,file=$run/vars.fd")
		if [ "${accel[1]}" = tcg ]; then qemu+=(-cpu max); fi
	fi
	log "booting $distro ($arch) with SSH on 127.0.0.1:$SSH_PORT"
	"${qemu[@]}" -m 3072 -smp "$smp" -display none -serial "file:$run/console.log" \
		-drive "file=$run/disk.qcow2,if=virtio,format=qcow2" \
		-drive "file=$run/seed.img,if=virtio,format=raw" \
		-nic "user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:$SSH_PORT-:22" \
		-pidfile "$run/qemu.pid" -daemonize
	qpid=$(cat "$run/qemu.pid")
	sshopts=(-i "$run/key" -p "$SSH_PORT" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null
		-o LogLevel=ERROR -o ConnectTimeout=5 -o ServerAliveInterval=15)
	scpopts=(-i "$run/key" -P "$SSH_PORT" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR)
	g() { ssh "${sshopts[@]}" bulwark@127.0.0.1 "$@"; }
	gput() { scp -q "${scpopts[@]}" "$1" "bulwark@127.0.0.1:$2"; }
	for _ in $(seq 1 "$boot_tries"); do
		if g true 2>/dev/null; then break; fi
		sleep 3
	done
	g true || {
		tail -50 "$run/console.log" >&2
		die "the guest did not come up"
	}
	g 'sudo cloud-init status --wait >/dev/null 2>&1 || true'
fi

start=$(date +%s)
log "copying the installer into the guest"
g 'mkdir -p /tmp/bw/dist'
for f in "$dist"/*; do gput "$f" "/tmp/bw/dist/$(basename "$f")"; done
gput "$run/fake-jmap.py" /tmp/bw/fake-jmap.py
gput "$run/fake-version.py" /tmp/bw/fake-version.py
# An emulated guest starts the webmail too slowly for the agent's three
# minutes: the test overrides give it more.
if [ "$arch" != "$host_arch" ] && { [ "$scenario" = basic ] || [ "$scenario" = caddy ]; }; then
	g 'sudo install -d -m 0755 /etc/bulwark && echo "{\"readyTimeout\": 1800, \"stopTimeout\": 600}" | sudo tee /etc/bulwark/dev.json >/dev/null && sudo chmod 600 /etc/bulwark/dev.json'
fi
# A fake JMAP server and the download location for install.sh.
g 'sudo systemd-run --unit bw-fake-jmap --quiet python3 /tmp/bw/fake-jmap.py 127.0.0.1 8080 &&
   sudo systemd-run --unit bw-dist --quiet python3 -m http.server --bind 127.0.0.1 --directory /tmp/bw/dist 8081 >/dev/null && sleep 1'

jmap="http://127.0.0.1:8080"
# On a CI runner the firewall stays as it is, unless the leg asks for it.
fw=""
[ "${DIRECT:-}" = "1" ] && [ "${DIRECT_FIREWALL:-}" != "1" ] && fw="--skip-firewall"
installer() {
	# The pipe path: curl | sh -s -- flags, no terminal.
	g "curl -fsSL http://127.0.0.1:8081/install.sh | sudo BULWARK_DOWNLOAD_BASE=http://127.0.0.1:8081 sh -s -- $fw $*"
}
# The id of the run whose --json output is in $1.
run_id() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["data"]["id"])' "$1"; }
check() {
	local what=$1
	shift
	if g "$@"; then
		printf 'ok    %s\n' "$what" >&2
	else
		g 'sudo journalctl -u bulwark-agent --no-pager -n 80; sudo journalctl -u caddy --no-pager -n 30' >&2 || true
		die "$what"
	fi
}
volume_path() { g "sudo docker volume inspect -f '{{.Mountpoint}}' $1"; }

common_checks() {
	local mode=$1
	check "the webmail answers /api/ready through Caddy" 'curl -fsS -o /dev/null http://127.0.0.1:3000/api/ready'
	check "bulwark status --json reports $version" "sudo bulwark status --json | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d[\"ok\"], d; assert d[\"data\"][\"current\"][\"version\"]==\"$version\", d[\"data\"][\"current\"]'"
	check "the agent writes its heartbeat into the shared directory" "sudo python3 -c 'import json,datetime as t; h=json.load(open(\"/var/lib/bulwark/control/out/heartbeat.json\")); a=t.datetime.strptime(h[\"at\"][:19],\"%Y-%m-%dT%H:%M:%S\").replace(tzinfo=t.timezone.utc); assert (t.datetime.now(t.timezone.utc)-a).total_seconds()<60, h; assert h[\"agentVersion\"]==\"$version\", h'"
	if [ -n "$fw" ]; then
		:
	elif check "ufw is active and lets SSH in" "sudo ufw status | grep -q 'Status: active' && sudo ufw status | grep -qE '^22/tcp +ALLOW'" && [ "$mode" = local ]; then
		check "ufw keeps 80 and 443 closed" "! sudo ufw status | grep -qE '^(80|443)/tcp'"
	else
		check "ufw lets 80 and 443 in" "sudo ufw status | grep -qE '^80/tcp +ALLOW' && sudo ufw status | grep -qE '^443/tcp +ALLOW'"
	fi
	check "live-restore is on" "sudo docker info --format '{{.LiveRestoreEnabled}}' | grep -q true"
	check "the webmail container has a limit on its processes" "sudo docker ps --format '{{.Names}}' | grep -E '^bulwark-webmail-[ab]\$' | xargs sudo docker inspect -f '{{.HostConfig.PidsLimit}}' | grep -qx 2048"
	check "webmail.env is 0600" "test \"\$(sudo stat -c %a /etc/bulwark/webmail.env)\" = 600"
	check "the Caddyfile validates" "sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1"
}

# A file for the agent, written the way the webmail does, by its user.
from_webmail() {
	local c
	c=$(g 'sudo docker ps --format "{{.Names}}" | grep -E "^bulwark-webmail-[ab]$"')
	printf '%s' "$2" | g "sudo docker exec -i $c sh -c 'cat > /run/bulwark-updater/in/$1'"
}
# Python expressions over s, the agent's status.json.
status_is() {
	local want=$1 expr=$2 got=""
	for _ in $(seq 1 "${3:-10}"); do
		got=$(g "sudo python3 -c 'import json; s=json.load(open(\"/var/lib/bulwark/control/out/status.json\")); print($expr)'" 2>/dev/null) || got="no answer"
		[ "$got" != "$want" ] || return 0
		sleep 2
	done
	g 'sudo journalctl -u bulwark-agent --no-pager -n 40' >&2 || true
	die "status: $expr is '$got', want '$want'"
}

shared_directory() {
	log "what the webmail's user can do through the shared directory"
	# <seq> <window start>; the channel stays off, so nothing installs.
	local json='{"schema":1,"seq":%s,"channel":"off","window":{"start":"%s","end":"05:00"},"timezone":"UTC","securityImmediately":false,"osUpdates":true,"osReboot":false}'
	local set='s["settings"]["window"]["start"], s["settingsSeq"], s["settingsError"]'
	local req='s["requestSeq"], s["requestError"]'
	# shellcheck disable=SC2059
	settings() { from_webmail settings.json "$(printf "$json" "$1" "$2")"; }
	restart() { from_webmail request.json "{\"schema\":1,\"seq\":$1,\"at\":\"$(g 'date -u +%Y-%m-%dT%H:%M:%SZ')\",\"action\":\"restart\"}"; }

	settings 1 02:00
	status_is "02:00 1 None" "$set"
	settings 18446744073709551615 01:00
	status_is "02:00 1 invalid-value" "$set"
	settings 2 03:00
	status_is "03:00 2 None" "$set"
	printf 'ok    a number out of reach is refused and does not lock the console out\n' >&2

	# An agent up to 1.25.0 took such a number.
	g 'sudo systemctl stop bulwark-agent && sudo python3 -c "
import json
p = \"/var/lib/bulwark/state.json\"
s = json.load(open(p))
s[\"settingsSeq\"] = s[\"requestSeq\"] = 2**64 - 1
json.dump(s, open(p, \"w\"))" && sudo systemctl start bulwark-agent'
	check "a setting on the host is taken" 'for i in $(seq 1 60); do sudo bulwark window 04:00-06:00 >/dev/null 2>&1 && exit 0; sleep 1; done; exit 1'
	settings 1 01:30
	status_is "01:30 1 None" "$set"
	printf 'ok    after it the console can change the settings again\n' >&2

	# As with a full disk: the agent can't write its state.
	local before
	before=$(g 'sudo docker ps -q --no-trunc --filter name=bulwark-webmail-')
	g 'sudo chattr +i /var/lib/bulwark'
	restart 1
	status_is "1 internal" "$req"
	sleep 6
	g 'sudo chattr -i /var/lib/bulwark'
	sleep 6
	[ "$(g 'sudo docker ps -q --no-trunc --filter name=bulwark-webmail-')" = "$before" ] || die "a request ran that the agent could not write down"
	printf 'ok    a request does not run while the agent can not write it down, nor later\n' >&2
	restart 2
	status_is "2 None restart ok" 's["requestSeq"], s["requestError"], s["last"]["action"], s["last"]["result"]' 600
	printf 'ok    the next request runs\n' >&2
	g 'sudo bulwark window 03:00-05:00 >/dev/null'
}

rerun_and_uninstall() {
	local vol=$1 sub=$2 flags=$3
	local mp
	mp=$(volume_path "$vol")
	g "echo sentinel-$$ | sudo tee '$mp/$sub/bulwark-test-sentinel' >/dev/null"
	local env_before
	env_before=$(g 'sudo sha256sum /etc/bulwark/webmail.env')
	log "second run"
	installer "$flags --json" >"$run/second.json"
	python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert d["ok"], d' "$run/second.json" || die "the second run failed"
	printf 'ok    the second run succeeded\n' >&2
	check "the second run kept the sentinel" "sudo grep -q sentinel-$$ '$mp/$sub/bulwark-test-sentinel'"
	[ "$(g 'sudo sha256sum /etc/bulwark/webmail.env')" = "$env_before" ] || die "the second run changed webmail.env"
	printf 'ok    the second run kept webmail.env and its secrets\n' >&2
	common_checks "$4"
	log "uninstall"
	g 'sudo bulwark uninstall --yes' >&2
	check "uninstall kept the data volume and the sentinel" "sudo grep -q sentinel-$$ '$mp/$sub/bulwark-test-sentinel'"
	check "uninstall removed the containers and the binary" "! sudo docker ps -a --format '{{.Names}}' | grep -qx 'bulwark-webmail-[ab]' && ! test -e /usr/local/bin/bulwark"
	[ -n "$fw" ] || check "uninstall switched ufw back off" "sudo ufw status | grep -q 'Status: inactive'"
	check "uninstall kept /etc/bulwark" "sudo test -f /etc/bulwark/webmail.env"
}

# The webmail's TRUSTED_PROXY_DEPTH as the running container sees it.
proxy_depth() {
	g 'for c in $(sudo docker ps --format "{{.Names}}" | grep -E "^bulwark-webmail-[ab]$"); do sudo docker exec "$c" printenv TRUSTED_PROXY_DEPTH; done'
}

# Moves a --no-caddy install to Caddy with a hostname and back while a
# request loop on 127.0.0.1:3000 must never fail. A move that fails at
# Caddy's reload comes first and must leave the old mode as it was.
proxy_switch() {
	local files='/etc/bulwark/install.json /etc/bulwark/webmail.env /etc/caddy/Caddyfile'
	local to_caddy="sudo bulwark setup --caddy --hostname webmail.example.test --skip-dns-check $fw --yes"
	log "a move to Caddy whose reload fails"
	g 'sudo mkdir -p /etc/systemd/system/caddy.service.d && printf "[Service]\nExecReload=\nExecReload=/bin/false\n" | sudo tee /etc/systemd/system/caddy.service.d/bw-fail.conf >/dev/null && sudo systemctl daemon-reload'
	local before
	before=$(g "sudo sha256sum $files")
	if g "$to_caddy" >"$run/switch-fail.log" 2>&1; then
		cat "$run/switch-fail.log" >&2
		die "the move did not fail"
	fi
	if ! grep -q 'runs as before, behind your proxy' "$run/switch-fail.log"; then
		cat "$run/switch-fail.log" >&2
		die "the failed move does not say that the old mode stays"
	fi
	printf 'ok    the failed move says the webmail runs as before\n' >&2
	[ "$(g "sudo sha256sum $files")" = "$before" ] || die "the failed move left changed files"
	printf 'ok    the failed move put install.json, webmail.env and the Caddyfile back\n' >&2
	check "after the failed move 127.0.0.1:3000 answers" 'curl -fsS -o /dev/null http://127.0.0.1:3000/api/ready'
	check "after the failed move nothing listens on 443" "! sudo ss -Hltn | grep -q ':443 '"
	[ -n "$fw" ] || check "after the failed move ufw keeps 80 and 443 closed" "! sudo ufw status | grep -qE '^(80|443)/tcp'"
	g 'sudo rm /etc/systemd/system/caddy.service.d/bw-fail.conf && sudo systemctl daemon-reload'

	g 'sudo systemd-run --unit bw-curl-loop --quiet sh -c "while :; do if curl -fsS -o /dev/null -m 5 http://127.0.0.1:3000/api/ready; then echo ok; else echo FAIL \$(date +%T.%N); fi; sleep 0.2; done > /tmp/bw/curl.log 2>&1"'
	log "move to Caddy with a hostname"
	g "$to_caddy" >&2
	check "Caddy listens on 80 and 443" "sudo ss -Hltn | grep -q ':443 ' && sudo ss -Hltn | grep -q ':80 '"
	check "the Caddyfile serves the hostname" "grep -q '^webmail.example.test {' /etc/caddy/Caddyfile"
	check "install.json says caddy" "sudo grep -q '\"proxy\": \"caddy\"' /etc/bulwark/install.json"
	[ "$(proxy_depth)" = 1 ] || die "the webmail runs with TRUSTED_PROXY_DEPTH $(proxy_depth), want 1"
	printf 'ok    the webmail restarted with TRUSTED_PROXY_DEPTH 1\n' >&2
	[ -n "$fw" ] || check "ufw lets 80 and 443 in" "sudo ufw status | grep -qE '^80/tcp +ALLOW' && sudo ufw status | grep -qE '^443/tcp +ALLOW'"
	log "and back behind the own proxy"
	g "sudo bulwark setup --no-caddy $fw --yes" >&2
	check "nothing listens on 443 any more" "! sudo ss -Hltn | grep -q ':443 '"
	check "install.json says local" "sudo grep -q '\"proxy\": \"local\"' /etc/bulwark/install.json"
	[ "$(proxy_depth)" = 2 ] || die "the webmail runs with TRUSTED_PROXY_DEPTH $(proxy_depth), want 2"
	printf 'ok    the webmail restarted with TRUSTED_PROXY_DEPTH 2\n' >&2
	[ -n "$fw" ] || check "ufw closed 80 and 443 again" "! sudo ufw status | grep -qE '^(80|443)/tcp'"
	g 'sudo systemctl stop bw-curl-loop'
	local fails oks
	fails=$(g 'grep -c FAIL /tmp/bw/curl.log || true')
	oks=$(g 'grep -c ^ok /tmp/bw/curl.log || true')
	if [ "$fails" != 0 ] || [ "$oks" -lt 20 ]; then
		g 'grep FAIL /tmp/bw/curl.log | head' >&2
		die "requests on 127.0.0.1:3000 failed during the moves ($fails of $((fails + oks)))"
	fi
	printf 'ok    %s requests on 127.0.0.1:3000 during both moves, none failed\n' "$oks" >&2
}

# Lets a proxy on another machine in and closes the port again. A network
# namespace is the other machine: 10.99.0.5 is the trusted proxy, 10.99.0.6
# is not.
remote_proxy() {
	local from='sudo ip netns exec bw-proxy curl -sS -m 5 -o /dev/null -w %{http_code} --interface'
	local ready='http://10.99.0.1:3000/api/ready'
	g 'sudo ip netns add bw-proxy && sudo ip link add bw-host type veth peer name bw-peer netns bw-proxy &&
	   sudo ip addr add 10.99.0.1/24 dev bw-host && sudo ip link set bw-host up &&
	   sudo ip -n bw-proxy addr add 10.99.0.5/24 dev bw-peer && sudo ip -n bw-proxy addr add 10.99.0.6/24 dev bw-peer &&
	   sudo ip -n bw-proxy link set bw-peer up && sudo ip -n bw-proxy link set lo up'
	check "another machine can't reach port 3000" "! $from 10.99.0.5 $ready"
	# The agent would replace the build under test with the newest release. It
	# may have done so already: the installer puts the build back.
	g 'sudo python3 -c "
import json, os
p = \"/etc/bulwark/dev.json\"
d = json.load(open(p)) if os.path.exists(p) else {}
d[\"versionServer\"] = \"http://127.0.0.1:9\"
json.dump(d, open(p, \"w\"))
os.chmod(p, 0o600)" && sudo systemctl restart bulwark-agent'
	log "a trusted proxy on another machine"
	installer --trusted-proxy 10.99.0.5 --yes >&2
	check "the trusted proxy reaches the webmail" "test \"\$($from 10.99.0.5 $ready)\" = 200"
	check "127.0.0.1:3000 still answers" 'curl -fsS -o /dev/null http://127.0.0.1:3000/api/ready'
	if [ -z "$fw" ]; then
		check "ufw keeps other machines out" "! $from 10.99.0.6 $ready"
		g 'sudo ufw allow from 10.99.0.6 >/dev/null'
	fi
	check "Caddy refuses other machines without the firewall's help" "test \"\$($from 10.99.0.6 $ready)\" = 403"
	[ -n "$fw" ] || g 'sudo ufw delete allow from 10.99.0.6 >/dev/null'
	g "sudo bulwark setup $fw --yes" >&2
	check "another run keeps the trusted proxy" "test \"\$($from 10.99.0.5 $ready)\" = 200"
	[ -n "$fw" ] || check "ufw has the rule once" "test \"\$(sudo ufw show added | grep -c 'port 3000')\" = 1"
	g "sudo bulwark setup --trusted-proxy none $fw --yes" >&2
	check "--trusted-proxy none closes port 3000 again" "! $from 10.99.0.5 $ready && ! sudo ss -Hltn | grep -E ':3000 ' | grep -qvE '(127\.0\.0\.1|\[::1\]):3000 '"
	[ -n "$fw" ] || check "ufw has no rule for it any more" "! sudo ufw show added | grep -q 'port 3000'"
	g 'sudo ip netns del bw-proxy'
}

# Docker and the repository's docker-compose.yml running release 1.23.0,
# with its seven volumes, on 127.0.0.1:3000.
compose_install() {
	log "a compose install of 1.23.0"
	g 'sudo apt-get -qq update >/dev/null && sudo DEBIAN_FRONTEND=noninteractive apt-get -qq install -y ca-certificates curl >/dev/null &&
	   sudo install -d -m 0755 /etc/apt/keyrings &&
	   . /etc/os-release && sudo curl -fsSL "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/docker.asc &&
	   echo "deb [signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$ID $VERSION_CODENAME stable" | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null &&
	   sudo apt-get -qq update >/dev/null && sudo DEBIAN_FRONTEND=noninteractive apt-get -qq install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin >/dev/null'
	g 'mkdir -p ~/bulwark'
	sed 's#ghcr.io/bulwarkmail/webmail:latest#ghcr.io/bulwarkmail/webmail:1.23.0#' "$repo/docker-compose.yml" >"$run/docker-compose.yml"
	gput "$run/docker-compose.yml" bulwark/docker-compose.yml
	g "printf 'JMAP_SERVER_URL=%s\nSESSION_SECRET=%s\n' '$jmap' \"\$(openssl rand -hex 32)\" > ~/bulwark/.env.local"
	g 'cd ~/bulwark && sudo docker compose up -d --quiet-pull 2>&1 | tail -2'
	check "1.23.0 answers on 127.0.0.1:3000" 'for i in $(seq 1 60); do curl -fsS -o /dev/null http://127.0.0.1:3000/api/health && exit 0; sleep 2; done; exit 1'
}

# A registry and a version server in the guest, and dev.json pointing the
# installed agent at both, with short waits.
local_releases() {
	g 'echo "[]" > /tmp/bw/candidates.json && sudo systemd-run --unit bw-fake-version --quiet python3 /tmp/bw/fake-version.py 127.0.0.1 8090 /tmp/bw/candidates.json '"$version"
	g 'sudo docker run -d --quiet --name bw-registry -p 127.0.0.1:5000:5000 registry:2 >/dev/null'
	g 'printf "%s\n" "{\"versionServer\": \"http://127.0.0.1:8090\", \"stableImage\": \"127.0.0.1:5000/bulwark/webmail\", \"allowUnsigned\": true, \"readyTimeout\": 20, \"readyStable\": 5, \"watch\": 15}" | sudo tee /etc/bulwark/dev.json >/dev/null &&
	   sudo chmod 0600 /etc/bulwark/dev.json && sudo systemctl restart bulwark-agent && sleep 5'
}
# Builds the Dockerfile on stdin, with the files given after the version,
# and pushes it to the guest's registry as release $1.
push_release() {
	local v=$1 f
	shift
	cat >"$run/Dockerfile"
	g "mkdir -p /tmp/bw/release-$v"
	for f in "$run/Dockerfile" "$@"; do gput "$f" "/tmp/bw/release-$v/$(basename "$f")"; done
	g "cd /tmp/bw/release-$v && if ! sudo docker build -q -t 127.0.0.1:5000/bulwark/webmail:$v . >build.log 2>&1; then cat build.log; exit 1; fi && sudo docker push -q 127.0.0.1:5000/bulwark/webmail:$v" >&2
}
# A release that runs the script on stdin and never answers /api/ready.
push_broken_release() {
	cat >"$run/run.sh"
	push_release "$1" "$run/run.sh" <<'EOF'
FROM busybox:1.37
COPY run.sh /run.sh
USER 1001
CMD ["sh", "/run.sh"]
EOF
}
announce_releases() {
	printf '%s\n' "$@" | python3 -c 'import json,sys; print(json.dumps([{"version": v} for v in sys.stdin.read().split()]))' >"$run/candidates.json"
	gput "$run/candidates.json" /tmp/bw/candidates.json
}

case "$scenario" in
basic)
	log "first run (--no-caddy)"
	installer --no-caddy --hostname webmail.example.test --jmap-url "$jmap" --channel off --yes 2>&1 | tee "$run/first.log" >&2
	grep -q "Checked bulwark-linux-$arch against SHA256SUMS only" "$run/first.log" || die "the installer does not say what it checked"
	printf 'ok    says that only the checksum was checked\n' >&2
	grep -q '/setup#token=[0-9a-f]\{64\}' "$run/first.log" || die "no setup link in the output"
	printf 'ok    printed the setup link\n' >&2
	check "the setup wizard has the JMAP server filled in" "sudo docker exec bulwark-webmail-a cat /app/data/admin/config.json | grep -q '$jmap'"
	common_checks local
	shared_directory
	common_checks local
	remote_proxy
	rerun_and_uninstall bulwark-data . "--no-caddy --jmap-url $jmap --yes" local
	;;
caddy)
	log "first run (Caddy, --skip-dns-check)"
	installer --hostname webmail.example.test --jmap-url "$jmap" --email admin@example.test --channel off --skip-dns-check --yes | tee "$run/first.log" >&2
	check "Caddy listens on 80 and 443" "sudo ss -Hltn | grep -q ':443 ' && sudo ss -Hltn | grep -q ':80 '"
	check "the Caddyfile serves the hostname" "grep -q '^webmail.example.test {' /etc/caddy/Caddyfile && grep -q 'email admin@example.test' /etc/caddy/Caddyfile"
	common_checks caddy
	rerun_and_uninstall bulwark-data . "--skip-dns-check --yes" caddy
	;;
adopt)
	compose_install
	secret_before=$(g "grep SESSION_SECRET ~/bulwark/.env.local")
	log "installer takes it over"
	installer --yes --channel off | tee "$run/first.log" >&2
	check "the old container is stopped with restart policy no" "test \"\$(sudo docker inspect -f '{{.State.Running}} {{.HostConfig.RestartPolicy.Name}}' bulwark-webmail-1)\" = 'false no'"
	check "install.json has the legacy layout with the compose volumes" "sudo grep -q '\"dataLayout\": \"legacy\"' /etc/bulwark/install.json && sudo grep -q 'bulwark_bulwark-settings' /etc/bulwark/install.json && sudo grep -q '\"proxy\": \"local\"' /etc/bulwark/install.json"
	check "webmail.env carries the compose environment" "sudo grep -qx '$secret_before' /etc/bulwark/webmail.env && sudo grep -q 'JMAP_SERVER_URL=$jmap' /etc/bulwark/webmail.env"
	check "the old port still answers" 'curl -fsS -o /dev/null http://127.0.0.1:3000/api/ready'
	check "a backup of the compose data was taken" "sudo sh -c 'ls /var/lib/bulwark/backups' | grep -q adopt"
	common_checks local
	proxy_switch
	common_checks local
	rerun_and_uninstall bulwark_bulwark-admin-state . "--yes" local
	;;
preflight)
	# Each failing run must leave the machine unchanged.
	p() {
		local what=$1
		shift
		printf '\n--- %s\n' "$what"
		if g "$@" 2>&1; then die "setup did not fail: $what"; fi
	}
	g 'sudo install -m 0755 /tmp/bw/dist/bulwark-linux-* /tmp/bw/bulwark'
	B="/tmp/bw/bulwark setup --jmap-url $jmap"
	p "not root" "$B --no-caddy"
	p "no terminal and missing flags" "sudo /tmp/bw/bulwark setup"
	p "unsupported OS" "printf 'ID=fedora\nVERSION_ID=40\nPRETTY_NAME=\"Fedora Linux 40\"\n' > /tmp/bw/os-release && sudo unshare -m sh -c 'mount --bind /tmp/bw/os-release /etc/os-release && $B --no-caddy'"
	p "no systemd" "sudo unshare -m sh -c 'mount -t tmpfs none /run/systemd && $B --no-caddy'"
	p "hostname without DNS" "sudo $B --hostname nothing.invalid"
	p "hostname pointing elsewhere" "sudo $B --hostname example.com"
	p "port 80 in use" "sudo systemd-run --unit bw-port80 --quiet python3 -m http.server 80 && sleep 1 && sudo $B --hostname example.com --skip-dns-check; r=\$?; sudo systemctl stop bw-port80; exit \$r"
	p "JMAP: DNS" "sudo /tmp/bw/bulwark setup --no-caddy --jmap-url https://nothing.invalid"
	p "JMAP: refused" "sudo /tmp/bw/bulwark setup --no-caddy --jmap-url http://127.0.0.1:9"
	g 'cd /tmp/bw && openssl req -x509 -newkey rsa:2048 -nodes -keyout tls.key -out tls.crt -subj /CN=localhost -addext subjectAltName=DNS:localhost -days 1 2>/dev/null &&
	   sudo systemd-run --unit bw-tls --quiet python3 -c "import http.server,ssl; s=http.server.HTTPServer((\"127.0.0.1\",8443),http.server.SimpleHTTPRequestHandler); c=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); c.load_cert_chain(\"/tmp/bw/tls.crt\",\"/tmp/bw/tls.key\"); s.socket=c.wrap_socket(s.socket,server_side=True); s.serve_forever()" && sleep 1'
	p "JMAP: self-signed certificate" "sudo /tmp/bw/bulwark setup --no-caddy --jmap-url https://localhost:8443"
	p "JMAP: expired" "sudo /tmp/bw/bulwark setup --no-caddy --jmap-url https://expired.badssl.com"
	p "JMAP: wrong host" "sudo /tmp/bw/bulwark setup --no-caddy --jmap-url https://wrong.host.badssl.com"
	p "JMAP: timeout" "sudo /tmp/bw/bulwark setup --no-caddy --jmap-url http://10.255.255.1"
	p "JMAP: not JMAP" "sudo /tmp/bw/bulwark setup --no-caddy --jmap-url https://example.com"
	p "Caddyfile with other sites" "sudo mkdir -p /etc/caddy && printf 'shop.example.com {\n\treverse_proxy 127.0.0.1:8000\n}\n' | sudo tee /etc/caddy/Caddyfile >/dev/null && sudo $B --no-caddy; r=\$?; sudo rm -f /etc/caddy/Caddyfile; exit \$r"
	p "disk full" "free=\$(df --output=avail -B1 /var/lib | tail -1); sudo fallocate -l \$((free - 2*1024*1024*1024)) /var/lib/bw-fill && sudo $B --no-caddy; r=\$?; sudo rm -f /var/lib/bw-fill; exit \$r"
	check "the failed runs changed nothing" '! test -e /etc/bulwark && ! test -e /usr/local/bin/bulwark && ! command -v docker >/dev/null && ! command -v caddy >/dev/null'
	;;
firewall)
	log "a hoster's firewall in legacy iptables"
	g 'sudo apt-get -qq update >/dev/null && sudo DEBIAN_FRONTEND=noninteractive apt-get -qq install -y iptables >/dev/null &&
	   sudo iptables-legacy -A INPUT -i lo -j ACCEPT &&
	   sudo iptables-legacy -A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT &&
	   sudo iptables-legacy -A INPUT -p tcp --dport 22 -j ACCEPT &&
	   sudo iptables-legacy -P INPUT DROP'
	check "nft does not show the legacy rules" "! sudo nft list ruleset 2>/dev/null | grep -q 'dport 22'"
	installer --no-caddy --jmap-url "$jmap" --channel off --yes | tee "$run/first.log" >&2
	grep -q 'left the firewall alone: iptables rules from another tool are loaded (iptables-legacy)' "$run/first.log" ||
		die "setup did not name the legacy iptables rules"
	printf 'ok    setup left the firewall alone and named the legacy iptables rules\n' >&2
	check "ufw stays off" "! sudo ufw status 2>/dev/null | grep -q 'Status: active'"
	check "the hoster's rules are still there" "sudo iptables-legacy -S INPUT | grep -q -- '-P INPUT DROP' && sudo iptables-legacy -S INPUT | grep -q 'dport 22'"
	check "the webmail answers /api/ready through Caddy" 'curl -fsS -o /dev/null http://127.0.0.1:3000/api/ready'
	;;
failed-update)
	log "first run (--no-caddy)"
	installer --no-caddy --jmap-url "$jmap" --channel stable --yes >&2
	common_checks local
	mp=$(volume_path bulwark-data)
	g "echo sentinel-$$ | sudo tee '$mp/bulwark-test-sentinel' >/dev/null && sudo chown 1001 '$mp/bulwark-test-sentinel'"
	log "two broken releases from a registry in the guest"
	local_releases
	push_broken_release 99.0.1 <<'EOF'
exec sleep 3600
EOF
	push_broken_release 99.0.2 <<'EOF'
sed -i s/sentinel/migrated/ /app/data/bulwark-test-sentinel
echo v2 > /app/data/bulwark-test-migrated
touch "/app/data/$(printf 'bulwark-test\033[2J\n03:00:00 ok')"
echo migrated the data
exec sleep 3600
EOF
	announce_releases 99.0.1 99.0.2

	g 'sudo bulwark update --version 99.0.1 --json' >"$run/quiet.json" || true
	python3 -c 'import json,sys; d=json.load(open(sys.argv[1]))["data"]; assert d["result"]=="rolled-back" and d["reason"]=="not-ready" and "dataRestored" not in d, d' "$run/quiet.json" ||
		{ cat "$run/quiet.json" >&2; die "99.0.1 (writes nothing) did not roll back without a restore"; }
	printf 'ok    99.0.1 (never ready, writes nothing) rolled back and kept the data\n' >&2
	id=$(run_id "$run/quiet.json")
	check "its log says the data stays" "sudo bulwark logs --run $id | grep -q 'wrote nothing, so the data stays'"
	check "the sentinel is untouched" "sudo grep -qx sentinel-$$ '$mp/bulwark-test-sentinel'"

	# A write of the old version while the new one starts: the restore
	# takes it back out, and the log names it.
	g 'sudo bulwark update --version 99.0.2 --json' >"$run/migrates.json" &
	upd=$!
	check "the update reaches the ready step" 'for i in $(seq 1 120); do sudo grep -q "\"step\": \"ready\"" /var/lib/bulwark/state.json && exit 0; sleep 0.5; done; exit 1'
	g "echo saved-meanwhile | sudo tee '$mp/bulwark-test-meanwhile' >/dev/null"
	wait "$upd" || true
	python3 -c 'import json,sys; d=json.load(open(sys.argv[1]))["data"]; r=d.get("dataRestored") or {}; assert d["result"]=="rolled-back" and d["reason"]=="not-ready" and r.get("backup") and r["from"]<=r["until"], d' "$run/migrates.json" ||
		{ cat "$run/migrates.json" >&2; die "99.0.2 (changes the data) did not restore the backup"; }
	printf 'ok    99.0.2 (never ready, changes the data) rolled back and restored the backup\n' >&2
	id=$(run_id "$run/migrates.json")
	g "sudo bulwark logs --run $id" >"$run/migrates.log"
	if ! grep -q 'bulwark-test-meanwhile' "$run/migrates.log" || ! grep -q 'changes saved between' "$run/migrates.log"; then
		cat "$run/migrates.log" >&2
		die "the log does not name the lost write and the time span"
	fi
	printf 'ok    the log names the lost write and from when to when\n' >&2
	if ! grep -q 'migrated the data' "$run/migrates.log" || ! grep -q '/app/data/bulwark-test-migrated' "$run/migrates.log"; then
		cat "$run/migrates.log" >&2
		die "99.0.2 did not change the data, or the log does not name what it changed"
	fi
	printf 'ok    the log names the file 99.0.2 wrote\n' >&2
	if ! grep -qF '"/app/data/bulwark-test\x1b[2J\n03:00:00 ok"' "$run/migrates.log" || grep -q "$(printf '\033')" "$run/migrates.log" || grep -q '^03:00:00 ok' "$run/migrates.log"; then
		cat -v "$run/migrates.log" >&2
		die "a file name reaches the log with its terminal codes or line breaks"
	fi
	printf 'ok    a file name with terminal codes and a line break is quoted\n' >&2
	grep -q "archived the running build's static files" "$run/migrates.log" || die "the static files were not archived"
	check "the archive has the build's files and no links, and no container is left of it" "sudo find /var/lib/bulwark/static -name '*.js' | grep -q . && ! sudo find /var/lib/bulwark/static -type l | grep . && ! sudo docker ps -a --format '{{.Names}}' | grep -x bulwark-webmail-files"
	check "the sentinel is back as it was" "sudo grep -qx sentinel-$$ '$mp/bulwark-test-sentinel'"
	check "the new version's file is gone" "! sudo test -e '$mp/bulwark-test-migrated'"
	check "the write taken meanwhile is gone" "! sudo test -e '$mp/bulwark-test-meanwhile'"
	check "status.last says the data was restored" "sudo python3 -c 'import json; d=json.load(open(\"/var/lib/bulwark/control/out/status.json\")); assert d[\"last\"][\"dataRestored\"][\"backup\"], d[\"last\"]'"
	check "bulwark status names the lost time span" "sudo bulwark status | grep -q 'changes saved between'"
	check "the old version answers again" 'for i in $(seq 1 60); do curl -fsS -o /dev/null http://127.0.0.1:3000/api/ready && exit 0; sleep 1; done; exit 1'
	;;
unreadable-config)
	log "first run (--no-caddy), then the setup wizard's result by hand"
	installer --no-caddy --jmap-url "$jmap" --channel stable --yes >&2
	common_checks local
	mp=$(volume_path bulwark-data)
	cat >"$run/finish-setup.py" <<'EOF'
import json, os, sys
d = sys.argv[1] + "/admin"
def write(name, data):
    f = d + "/" + name
    with open(f + ".new", "w") as h:
        json.dump(data, h)
    os.chown(f + ".new", 1001, 1001)
    os.chmod(f + ".new", 0o600)
    os.rename(f + ".new", f)
config = json.load(open(d + "/config.json"))
config["setupComplete"] = True
write("config.json", config)
write("admin.json", {"passwordHash": "$scrypt$N=16384,r=8,p=1$AAAA$AAAA"})
EOF
	gput "$run/finish-setup.py" /tmp/bw/finish-setup.py
	g "sudo python3 /tmp/bw/finish-setup.py '$mp'"
	# Where the start page leads: /setup while the webmail thinks it is new.
	serves='for i in $(seq 1 30); do to=$(curl -sS -o /dev/null -w "%{http_code} %{redirect_url}" http://127.0.0.1:3000/); case "$to" in 000* | 5* | */setup*) sleep 1 ;; *) exit 0 ;; esac; done; echo "/ answers $to"; exit 1'
	check "the webmail serves its start page, not the setup wizard" "$serves"
	admin_files() { g "cd / && sudo sh -c 'cd \"$mp/admin\" && sha256sum config.json admin.json && stat -c \"%n %u:%g %a %Y\" config.json admin.json'"; }
	before=$(admin_files)

	base=${UNREADABLE_BASE:-ghcr.io/bulwarkmail/webmail-beta:latest}
	log "a release from $base that runs as another user"
	local_releases
	push_release 99.0.1 <<EOF
FROM $base
USER 1002
EOF
	announce_releases 99.0.1
	g 'sudo bulwark update --version 99.0.1 --json' >"$run/unreadable.json" || true
	python3 -c 'import json,sys; d=json.load(open(sys.argv[1]))["data"]; assert d["result"]=="rolled-back" and d["reason"]=="config-unreadable" and "dataRestored" not in d, d' "$run/unreadable.json" ||
		{ cat "$run/unreadable.json" >&2; die "99.0.1 (can't read the admin config) did not roll back with config-unreadable"; }
	printf 'ok    99.0.1 rolled back: config-unreadable\n' >&2
	id=$(run_id "$run/unreadable.json")
	check "the log names the file and the reason" "sudo bulwark logs --run $id | grep -q 'config.json: EACCES'"
	check "the log says the data stays" "sudo bulwark logs --run $id | grep -q 'wrote nothing, so the data stays'"
	check "$version runs" "sudo bulwark status --json | python3 -c 'import json,sys; d=json.load(sys.stdin)[\"data\"]; assert d[\"current\"][\"version\"]==\"$version\", d'"
	check "bulwark status says why" "sudo bulwark status | grep 'could not read the admin configuration'"
	check "the console gets the reason" "sudo python3 -c 'import json; d=json.load(open(\"/var/lib/bulwark/control/out/status.json\")); assert d[\"last\"][\"reason\"]==\"config-unreadable\", d[\"last\"]'"
	check "$version serves its start page again, not the setup wizard" "$serves"
	[ "$(admin_files)" = "$before" ] || die "the update changed the admin files"
	printf 'ok    the admin files are as they were\n' >&2
	common_checks local
	;;
adopt-update)
	compose_install
	# Test files in each of the seven volumes. set <stage> replaces them on
	# the host; check <stage> reads them as the running webmail sees them:
	# content, owner, mode, and no file of another stage.
	cat >"$run/seven.sh" <<'EOF'
set -eu
cmd=$1 stage=$2
c=$(docker ps --format '{{.Names}}' | grep -xE 'bulwark-webmail-(1|a|b)')
for v in settings admin admin-state telemetry plugin-secrets version-check license; do
	if [ "$cmd" = set ]; then
		d=$(docker volume inspect -f '{{.Mountpoint}}' "bulwark_bulwark-$v")/bw-test
		rm -rf "$d"
		mkdir "$d"
		echo "$stage $v" >"$d/sentinel"
		echo "$stage" >"$d/only-$stage"
		chown -R 1001:1001 "$d"
		chmod 0640 "$d/sentinel"
	fi
	want="$stage $v 1001:1001:640 only-$stage sentinel"
	got=$(docker exec "$c" sh -c 'cd "$1" && echo $(cat sentinel) $(stat -c %u:%g:%a sentinel) $(ls)' _ "/app/data/$v/bw-test") || true
	[ "$got" = "$want" ] || { echo "$v: got '$got', want '$want'" >&2; exit 1; }
done
EOF
	gput "$run/seven.sh" /tmp/bw/seven.sh
	seven() { g "sudo sh /tmp/bw/seven.sh $*"; }
	restored_all() { [ "$(grep -c 'restored bulwark_bulwark-' "$1")" = 7 ]; }

	seven set adopted
	log "installer takes it over"
	installer --yes --channel stable >&2
	check "install.json has the legacy layout" "sudo grep -q '\"dataLayout\": \"legacy\"' /etc/bulwark/install.json"
	seven check adopted || die "the takeover changed the test files"
	printf 'ok    the seven volumes came along\n' >&2

	log "a good and a broken release from a registry in the guest"
	local_releases
	push_release 99.0.1 <<EOF
FROM ghcr.io/bulwarkmail/webmail:$version
LABEL org.opencontainers.image.version=99.0.1
EOF
	push_broken_release 99.0.2 <<'EOF'
cd /app/data
echo migrated > settings/bw-test/sentinel
rm plugin-secrets/bw-test/sentinel
echo v2 > license/bw-test/migrated
echo migrated the data
exec sleep 3600
EOF
	announce_releases 99.0.1 99.0.2

	log "update to 99.0.1"
	g 'sudo bulwark update --version 99.0.1 --json' >"$run/good.json" || { cat "$run/good.json" >&2; die "the update to 99.0.1 failed"; }
	good=$(run_id "$run/good.json")
	check "99.0.1 runs" "sudo bulwark status --json | python3 -c 'import json,sys; d=json.load(sys.stdin)[\"data\"]; assert d[\"current\"][\"version\"]==\"99.0.1\", d'"
	seven check adopted || die "the update changed the test files"
	printf 'ok    the update kept the test files in all seven volumes\n' >&2
	cat >"$run/backup.py" <<'EOF'
import json, sys, tarfile
d = "/var/lib/bulwark/backups/" + sys.argv[1]
m = json.load(open(d + "/manifest.json"))
assert m["layout"] == "legacy" and len(m["volumes"]) == 7, m
names = {"settings", "admin", "admin-state", "telemetry", "plugin-secrets", "version-check", "license"}
assert {v["volume"] for v in m["volumes"]} == {"bulwark_bulwark-" + n for n in names}, m
for v in m["volumes"]:
    n = v["mount"].removeprefix("/app/data/")
    assert v["volume"] == "bulwark_bulwark-" + n, v
    got = tarfile.open(d + "/" + v["file"]).extractfile("./bw-test/sentinel").read().decode()
    assert got == "adopted " + n + "\n", (v, got)
EOF
	gput "$run/backup.py" /tmp/bw/backup.py
	check "its backup holds all seven volumes" "sudo python3 /tmp/bw/backup.py $good"

	log "update to 99.0.2, which changes three volumes and never gets ready"
	seven set updated
	g 'sudo bulwark update --version 99.0.2 --json' >"$run/broken.json" || true
	g "sudo bulwark logs --run $(run_id "$run/broken.json")" >"$run/broken.log"
	python3 -c 'import json,sys; d=json.load(open(sys.argv[1]))["data"]; assert d["result"]=="rolled-back" and d["reason"]=="not-ready" and d["dataRestored"]["backup"]==d["id"], d' "$run/broken.json" ||
		{ cat "$run/broken.json" "$run/broken.log" >&2; die "99.0.2 did not roll back and restore the backup"; }
	printf 'ok    99.0.2 rolled back and restored the backup\n' >&2
	for f in settings/bw-test/sentinel plugin-secrets/bw-test/sentinel license/bw-test/migrated; do
		grep -q "  /app/data/$f\$" "$run/broken.log" || { cat "$run/broken.log" >&2; die "the log does not name /app/data/$f"; }
	done
	printf 'ok    the log names the changed file in each of the three volumes\n' >&2
	restored_all "$run/broken.log" || { cat "$run/broken.log" >&2; die "the log does not show seven restored volumes"; }
	seven check updated || { cat "$run/broken.log" >&2; die "the rollback did not put every volume back"; }
	printf 'ok    all seven volumes are back as they were before 99.0.2\n' >&2

	log "rollback --restore-data to $version"
	g 'sudo bulwark rollback --restore-data --json' >"$run/rollback.json" || { cat "$run/rollback.json" >&2; die "the rollback failed"; }
	g "sudo bulwark logs --run $(run_id "$run/rollback.json")" >"$run/rollback.log"
	restored_all "$run/rollback.log" || { cat "$run/rollback.log" >&2; die "the log does not show seven restored volumes"; }
	seven check adopted || { cat "$run/rollback.log" >&2; die "the rollback did not put every volume back"; }
	printf 'ok    all seven volumes are back as they were before 99.0.1\n' >&2
	common_checks local
	;;
beta)
	log "first run (--no-caddy)"
	installer --no-caddy --jmap-url "$jmap" --channel off --yes >&2
	common_checks local
	# The two newest builds of main that are in the registry, both signed by
	# the branch workflow; the version server is the guest's own.
	auth=()
	[ -z "${GH_TOKEN:-}" ] || auth=(-H "Authorization: Bearer $GH_TOKEN")
	commits=$(curl -fsSL --retry 3 "${auth[@]}" "https://api.github.com/repos/bulwarkmail/webmail/commits?sha=main&per_page=60" |
		python3 -c 'import json,sys; print(" ".join(c["sha"] for c in json.load(sys.stdin)))')
	newer="" older=""
	for c in $commits; do
		g "sudo docker manifest inspect ghcr.io/bulwarkmail/webmail-beta:sha-${c:0:7} >/dev/null 2>&1" || continue
		if [ -z "$newer" ]; then newer=$c; else
			older=$c
			break
		fi
	done
	[ -n "$older" ] || die "found no two beta builds among main's last commits"
	log "beta builds sha-${newer:0:7} and, before it, sha-${older:0:7}"
	printf '[{"channel": "beta", "version": "%s", "commit": "%s"}, {"channel": "beta", "version": "%s", "commit": "%s"}]\n' \
		"$version" "$newer" "$version" "$older" >"$run/candidates.json"
	gput "$run/candidates.json" /tmp/bw/candidates.json
	g 'sudo systemd-run --unit bw-fake-version --quiet python3 /tmp/bw/fake-version.py 127.0.0.1 8090 /tmp/bw/candidates.json '"$version"
	g 'printf "%s\n" "{\"versionServer\": \"http://127.0.0.1:8090\", \"readyStable\": 5, \"watch\": 15}" | sudo tee /etc/bulwark/dev.json >/dev/null &&
	   sudo chmod 0600 /etc/bulwark/dev.json && sudo systemctl restart bulwark-agent && sleep 5 && sudo bulwark channel beta >/dev/null'
	current_is() { check "$1 runs" "sudo python3 -c 'import json; d=json.load(open(\"/var/lib/bulwark/state.json\"))[\"current\"]; assert $2, d'"; }

	# --force: right after a release, main's newest build may be older than it.
	g "sudo bulwark update --version sha-${newer:0:7} --force --json" >"$run/newer.json" || { cat "$run/newer.json" >&2; die "the update to sha-${newer:0:7} failed"; }
	current_is "sha-${newer:0:7}" "d[\"commit\"]==\"$newer\" and d[\"signedAt\"]"

	g "sudo bulwark update --version sha-${older:0:7} --json" >"$run/older.json" || true
	python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert not d["ok"] and d["data"]["result"]=="failed" and d["data"]["reason"]=="older-build", d' "$run/older.json" ||
		{ cat "$run/older.json" >&2; die "the older build was not refused with older-build"; }
	printf 'ok    the older build is refused: older-build\n' >&2
	current_is "sha-${newer:0:7}" "d[\"commit\"]==\"$newer\""
	check "it is skipped, so nothing tries it again" "sudo bulwark status | grep '^Skipped:' | grep -q sha-${older:0:7}"

	g 'sudo bulwark rollback --json' >"$run/rollback.json" || { cat "$run/rollback.json" >&2; die "the rollback failed"; }
	current_is "$version (stable), after a rollback" "d[\"channel\"]==\"stable\" and d[\"version\"]==\"$version\""
	g "sudo bulwark update --version sha-${newer:0:7} --force --json" >"$run/again.json" || { cat "$run/again.json" >&2; die "the second update to sha-${newer:0:7} failed"; }
	g "sudo bulwark update --version sha-${older:0:7} --force --json" >"$run/forced.json" || { cat "$run/forced.json" >&2; die "--force did not install the older build"; }
	current_is "sha-${older:0:7}, with --force," "d[\"commit\"]==\"$older\""
	common_checks local
	;;
selfupdate)
	if [ -z "${SELFUPDATE_NEW:-}" ] || [ -z "${SELFUPDATE_BROKEN:-}" ]; then die "selfupdate needs SELFUPDATE_NEW and SELFUPDATE_BROKEN"; fi
	asset="bulwark-linux-$arch"
	for d in "$SELFUPDATE_NEW" "$SELFUPDATE_BROKEN"; do
		if [ ! -s "$d/$asset" ] || [ ! -s "$d/$asset.sigstore.json" ]; then die "$d has no $asset with its .sigstore.json"; fi
	done
	g 'mkdir -p /tmp/bw/new /tmp/bw/broken'
	for f in "$asset" "$asset.sigstore.json"; do
		gput "$SELFUPDATE_NEW/$f" "/tmp/bw/new/$f"
		gput "$SELFUPDATE_BROKEN/$f" "/tmp/bw/broken/$f"
	done
	gput "$here/fake-version.py" /tmp/bw/fake-version.py
	binver() { g "chmod +x $1 && $1 version --json" | python3 -c 'import json,sys; print(json.load(sys.stdin)["data"]["version"])'; }
	old=$(binver "/tmp/bw/dist/$asset")
	new=$(binver "/tmp/bw/new/$asset")
	broken=$(binver "/tmp/bw/broken/$asset")
	# Announced versions whose files are wrong: the new binary with the
	# broken build's bundle, and the new binary under another version.
	forged="$new.901"
	renamed="$new.902"
	log "agent $old -> $new; refused: $forged (forged bundle), $renamed (says $new); rolled back: $broken"

	# state.json and the heartbeat, read in the guest.
	py() { g "sudo python3 -c 'import json,sys; s=json.load(open(\"/var/lib/bulwark/state.json\")); h=json.load(open(\"/var/lib/bulwark/control/out/heartbeat.json\")); l=s.get(\"last\") or {}; $1'"; }
	agent_is() { g "sudo /usr/local/bin/bulwark version --json | grep -q '\"$1\"'" && py "sys.exit(h[\"agentVersion\"] != \"$1\")"; }
	last_is() { py "sys.exit(not (l.get(\"action\") == \"self-update\" and l.get(\"to\") == \"$1\" and l.get(\"result\") == \"$2\" and str(l.get(\"reason\")) == \"$3\"))"; }
	skipped() { py "sys.exit(\"$1\" not in (s.get(\"skippedAgent\") or []))"; }
	no_marker() { g '! sudo test -e /var/lib/bulwark/self-update.json'; }
	broken_on() { g "sudo /usr/local/bin/bulwark version --json | grep -q '\"$broken\"'"; }
	runs() { g "sudo python3 -c 'import json; print(len(json.load(open(\"/var/lib/bulwark/history.json\"))))'"; }
	wait_until() {
		local what=$1 limit=$2
		shift 2
		local deadline=$(($(date +%s) + limit))
		until "$@" 2>/dev/null; do
			[ "$(date +%s)" -lt "$deadline" ] || {
				g 'sudo journalctl -u bulwark-agent -u bulwark-agent-guard --no-pager -n 60' >&2 || true
				die "$what (waited $limit s)"
			}
			sleep 5
		done
		printf 'ok    %s\n' "$what" >&2
	}
	announce() {
		g "sudo systemctl stop bw-fake-version 2>/dev/null; sudo systemd-run --collect --unit bw-fake-version --quiet python3 /tmp/bw/fake-version.py 127.0.0.1 8090 /tmp/bw/candidates.json $1 &&
		   for i in 1 2 3 4 5 6 7 8 9 10; do curl -fsS -o /dev/null 'http://127.0.0.1:8090/v2/update?channel=stable' && break; sleep 1; done" ||
			die "the fake version server did not start"
		g 'sudo bulwark check --json' >"$run/check.json" 2>&1 || {
			cat "$run/check.json" >&2
			g 'sudo journalctl -u bulwark-agent -u bw-fake-version --no-pager -n 30' >&2 || true
			die "bulwark check failed"
		}
	}

	log "install with agent $old"
	installer --no-caddy --jmap-url "$jmap" --channel off --version "$version" --yes >"$run/first.log" 2>&1 || {
		cat "$run/first.log" >&2
		die "the installer failed"
	}
	check "the webmail answers /api/ready" 'curl -fsS -o /dev/null http://127.0.0.1:3000/api/ready'
	wait_until "agent $old runs and writes its heartbeat" 60 agent_is "$old"

	# The releases come over HTTPS with a certificate the guest trusts, the
	# version server over plain HTTP on 127.0.0.1, as dev.json allows.
	g "set -e
	   cd /tmp/bw && mkdir -p rel/$new rel/$broken rel/$forged rel/$renamed
	   cp new/$asset new/$asset.sigstore.json rel/$new/
	   cp broken/$asset broken/$asset.sigstore.json rel/$broken/
	   cp new/$asset rel/$forged/ && cp broken/$asset.sigstore.json rel/$forged/
	   cp new/$asset new/$asset.sigstore.json rel/$renamed/
	   echo [] > candidates.json
	   openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout rel.key -out rel.crt \
	     -subj /CN=127.0.0.1 -addext subjectAltName=IP:127.0.0.1 -days 2 2>/dev/null
	   sudo cp rel.crt /usr/local/share/ca-certificates/bw-test-release.crt && sudo update-ca-certificates >/dev/null 2>&1"
	cat >"$run/rel-server.py" <<'EOF'
import functools, http.server, ssl
h = functools.partial(http.server.SimpleHTTPRequestHandler, directory="/tmp/bw/rel")
s = http.server.ThreadingHTTPServer(("127.0.0.1", 8443), h)
c = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
c.load_cert_chain("/tmp/bw/rel.crt", "/tmp/bw/rel.key")
s.socket = c.wrap_socket(s.socket, server_side=True)
s.serve_forever()
EOF
	gput "$run/rel-server.py" /tmp/bw/rel-server.py
	g 'sudo systemd-run --unit bw-rel --quiet python3 /tmp/bw/rel-server.py'
	# Attestation checks stay on; only the refs differ from a release's
	# refs/tags/<version>, because the dry runs ran on branches.
	refs=$(python3 -c 'import json,sys; print(json.dumps(sys.argv[1].split()))' "${SELFUPDATE_REFS:-refs/heads/main}")
	printf '{"versionServer": "http://127.0.0.1:8090", "releaseDownload": "https://127.0.0.1:8443", "agentRefs": %s}\n' "$refs" >"$run/dev.json"
	gput "$run/dev.json" /tmp/bw/dev.json
	g 'sudo install -m 0600 -o root -g root /tmp/bw/dev.json /etc/bulwark/dev.json && sudo rm -f /var/lib/bulwark/control/out/heartbeat.json && sudo systemctl restart bulwark-agent'
	wait_until "agent $old is back with dev.json" 60 agent_is "$old"

	log "self-update to $new"
	announce "$new"
	wait_until "agent $new runs and writes its heartbeat" 180 agent_is "$new"
	wait_until "the guard kept $new and removed the marker" 200 no_marker
	check "the guard says $new is up" "sudo journalctl -u bulwark-agent-guard --no-pager | grep -q 'agent $new is up'"
	py "sys.exit(not (l[\"action\"] == \"self-update\" and l[\"from\"] == \"$old\" and l[\"to\"] == \"$new\" and l[\"result\"] == \"ok\"))" ||
		die "the last run is not the self-update $old -> $new"
	printf 'ok    the last run is the self-update %s -> %s, ok\n' "$old" "$new" >&2
	check "the previous binary is $old" "sudo /usr/local/bin/bulwark.previous version --json | grep -q '\"$old\"'"
	run_id=$(py 'print(l["id"])')
	g "sudo bulwark logs --run $run_id" | tee "$run/selfupdate.log" >&2
	grep -q 'build provenance verified' "$run/selfupdate.log" || die "the run log has no verified build provenance"
	check "the webmail still answers" 'curl -fsS -o /dev/null http://127.0.0.1:3000/api/ready'

	log "a forged bundle ($forged)"
	announce "$forged"
	wait_until "$forged is refused: attestation-failed" 120 last_is "$forged" failed attestation-failed
	skipped "$forged" || die "$forged is not skipped"
	agent_is "$new" || die "the agent is no longer $new"

	log "a binary that says another version ($renamed)"
	announce "$renamed"
	wait_until "$renamed is refused: selfcheck-failed" 120 last_is "$renamed" failed selfcheck-failed
	skipped "$renamed" || die "$renamed is not skipped"
	agent_is "$new" || die "the agent is no longer $new"

	log "a build that exits at start ($broken)"
	announce "$broken"
	wait_until "$broken is installed" 120 broken_on
	wait_until "the guard put $new back" 240 agent_is "$new"
	wait_until "the guard finished" 60 no_marker
	check "the broken agent exited at start" "sudo journalctl -u bulwark-agent --no-pager | grep -q 'broken on purpose'"
	check "the guard says $broken wrote no heartbeat" "sudo journalctl -u bulwark-agent-guard --no-pager | grep -q 'agent $broken wrote no heartbeat, back to $new'"
	last_is "$broken" failed heartbeat-missing || die "the last run is not $broken, failed with heartbeat-missing"
	printf 'ok    the last run is %s, failed: heartbeat-missing\n' "$broken" >&2
	skipped "$broken" || die "$broken is not skipped"
	before=$(runs)
	announce "$broken"
	sleep 20
	[ "$(runs)" = "$before" ] || die "a check tried $broken again"
	agent_is "$new" || die "the agent is no longer $new"
	printf 'ok    a later check does not try %s again\n' "$broken" >&2
	check "the webmail still answers" 'curl -fsS -o /dev/null http://127.0.0.1:3000/api/ready'
	g 'sudo journalctl -u bulwark-agent -u bulwark-agent-guard --no-pager -o short-iso | grep -E "agent .* (starting|is available)|now running agent|broken on purpose|is up|no heartbeat"' >&2 || true
	;;
updates-page)
	# A believable install for the docs' screenshots of the console's
	# Updates page: the webmail image in UPDATES_PAGE_IMAGE (a branch
	# image of main) served as releases 1.23.2 and 1.24.0 from a registry
	# in the guest that answers as ghcr.io, so the run logs name the
	# production image. 1.24.0 came as an update from 1.23.2, and 1.24.1,
	# announced but not installed, is the same build with a shared store
	# address that leads nowhere: it never gets ready. Run with KEEP=1,
	# forward a port to the guest's 127.0.0.1:3000 and open the setup link.
	[ "${KEEP:-}" = 1 ] || die "updates-page sets up a guest to look at; run it with KEEP=1"
	image=${UPDATES_PAGE_IMAGE:-ghcr.io/bulwarkmail/webmail-beta:latest}
	log "Docker, $image and a registry that answers as ghcr.io"
	g '. /etc/os-release && sudo install -d -m 0755 /etc/apt/keyrings &&
	   sudo curl -fsSL -o /etc/apt/keyrings/docker.asc https://download.docker.com/linux/$ID/gpg &&
	   echo "deb [signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$ID $VERSION_CODENAME stable" | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null &&
	   sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-ce docker-ce-cli containerd.io >/dev/null'
	g "sudo docker pull -q '$image' >/dev/null && sudo docker pull -q registry:2 >/dev/null"
	g 'mkdir -p /tmp/bw/reg && cd /tmp/bw/reg &&
	   openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=ghcr.io -addext subjectAltName=DNS:ghcr.io -keyout key.pem -out cert.pem 2>/dev/null &&
	   sudo cp cert.pem /usr/local/share/ca-certificates/bw-fake-ghcr.crt && sudo update-ca-certificates >/dev/null &&
	   sudo install -d /etc/docker/certs.d/ghcr.io && sudo cp cert.pem /etc/docker/certs.d/ghcr.io/ca.crt &&
	   echo "127.0.0.1 ghcr.io" | sudo tee -a /etc/hosts >/dev/null &&
	   sudo docker run -d --name bw-registry --restart always -p 127.0.0.1:443:443 -v /tmp/bw/reg:/certs:ro \
	     -e REGISTRY_HTTP_ADDR=0.0.0.0:443 -e REGISTRY_HTTP_TLS_CERTIFICATE=/certs/cert.pem -e REGISTRY_HTTP_TLS_KEY=/certs/key.pem registry:2 >/dev/null && sleep 2'
	# The broken release names itself 1.24.1, as a real one would.
	cat >"$run/Dockerfile.broken" <<'DOCKERFILE'
FROM ghcr.io/bulwarkmail/webmail:1.24.0
USER root
RUN sed -i 's/"version": "[^"]*"/"version": "1.24.1"/' /app/package.json
USER nextjs
ENV REDIS_URL=redis://:9f2c41d07be3a856@redis:6379/0
DOCKERFILE
	gput "$run/Dockerfile.broken" /tmp/bw/Dockerfile.broken
	g "for v in 1.23.2 1.24.0; do sudo docker tag '$image' ghcr.io/bulwarkmail/webmail:\$v && sudo docker push -q ghcr.io/bulwarkmail/webmail:\$v >/dev/null; done &&
	   mkdir -p /tmp/bw/broken && cp /tmp/bw/Dockerfile.broken /tmp/bw/broken/Dockerfile &&
	   sudo docker build -q -t ghcr.io/bulwarkmail/webmail:1.24.1 /tmp/bw/broken >/dev/null &&
	   sudo docker push -q ghcr.io/bulwarkmail/webmail:1.24.1 >/dev/null &&
	   sudo docker image rm -f '$image' ghcr.io/bulwarkmail/webmail:1.23.2 ghcr.io/bulwarkmail/webmail:1.24.0 ghcr.io/bulwarkmail/webmail:1.24.1 >/dev/null"
	g 'echo "[{\"version\": \"1.24.0\", \"releasedAt\": \"2026-12-15T10:00:00Z\"}]" > /tmp/bw/candidates.json &&
	   sudo systemd-run --unit bw-fake-version --quiet python3 /tmp/bw/fake-version.py 127.0.0.1 8090 /tmp/bw/candidates.json '"$version"' &&
	   sudo install -d -m 0755 /etc/bulwark &&
	   printf "%s\n" "{\"versionServer\": \"http://127.0.0.1:8090\", \"allowUnsigned\": true}" | sudo tee /etc/bulwark/dev.json >/dev/null &&
	   sudo chmod 0600 /etc/bulwark/dev.json'
	# The setup wizard tests the JMAP server from inside the container,
	# which can't reach the guest's loopback: serve it on the Docker bridge.
	g 'sudo systemd-run --unit bw-fake-jmap-bridge --quiet python3 /tmp/bw/fake-jmap.py 172.17.0.1 8080 && sleep 1'
	log "install 1.23.2, update to 1.24.0"
	installer --no-caddy --hostname mail.example.com --jmap-url http://172.17.0.1:8080 --channel stable --version 1.23.2 --yes | tee "$run/first.log" >&2
	g 'sudo ufw allow from 172.17.0.0/16 to 172.17.0.1 port 8080 proto tcp >/dev/null'
	g 'sudo bulwark update --version 1.24.0' >&2
	g 'echo "[{\"version\": \"1.24.0\", \"releasedAt\": \"2026-12-15T10:00:00Z\"}, {\"version\": \"1.24.1\", \"autoInstallAfter\": \"$(date -u -d tomorrow +%Y-%m-%dT02:00:00Z)\"}]" > /tmp/bw/candidates.json && sudo bulwark check >/dev/null'
	check "1.24.1 is available" "sudo bulwark status | grep -q 1.24.1"
	grep -o 'http[^ ]*/setup#token=[0-9a-f]*' "$run/first.log" | tail -1 >&2 || true
	;;
*) die "unknown scenario $scenario" ;;
esac

log "$distro $scenario passed in $(($(date +%s) - start)) s (after boot)"

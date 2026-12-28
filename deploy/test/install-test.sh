#!/usr/bin/env bash
# Runs deploy/install.sh up to the point where it would install, against a
# release in a directory (file:// URLs) and a fake gh, and checks what it
# says and refuses. Nothing is installed: the fake `install` stops the run.
# The whole installer runs in installer-guest.sh.
#
#   deploy/test/install-test.sh
#
# LIVE=1 adds the latest release on GitHub with this machine's own gh, which
# needs no login.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
script="$here/../install.sh"
t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
pass=0

die() {
	printf 'FAILED: %s\n' "$*" >&2
	exit 1
}
ok() {
	pass=$((pass + 1))
	printf 'ok    %s\n' "$*"
}

rel="$t/release"
mkdir -p "$rel" "$t/bin" "$t/live-bin"
head -c 65536 /dev/urandom >"$rel/bulwark-linux-amd64"
(cd "$rel" && sha256sum bulwark-linux-amd64 >SHA256SUMS)
cp -r "$rel" "$t/signed"
echo '{}' >"$t/signed/bulwark-linux-amd64.sigstore.json"

# The script insists on root and a supported architecture.
cat >"$t/bin/id" <<'EOF'
#!/bin/sh
if [ "$1" = -u ]; then echo 0; else /usr/bin/id "$@"; fi
EOF
# shellcheck disable=SC2016
printf '#!/bin/sh\nif [ "$1" = -m ]; then echo x86_64; else echo Linux; fi\n' >"$t/bin/uname"
printf '#!/bin/sh\necho "reached the install" >&2\nexit 9\n' >"$t/bin/install"
cp "$t/bin/id" "$t/bin/uname" "$t/bin/install" "$t/live-bin/"
# FAKE_GH: unset, a gh that can't check signatures; ok or bad, its verdict;
# offline, one that gets no keys; login, one that wants a login first.
cat >"$t/bin/gh" <<'EOF'
#!/bin/sh
echo "gh $*" >>"$FAKE_LOG"
case "$FAKE_GH:$2" in
ok:* | bad:trusted-root) exit 0 ;;
offline:--help) echo "  trusted-root: Output trusted_root.jsonl contents" && exit 0 ;;
offline:*) echo "Failed to verify the TUF repository: network is unreachable" >&2 ;;
login:--help) echo "  trusted-root: Output trusted_root.jsonl contents" && exit 0 ;;
login:*) exit 4 ;;
esac
exit 1
EOF
chmod +x "$t"/bin/* "$t"/live-bin/*

# run <name> <status> <text on stderr> [env...]
run() {
	local n=$1 want=$2 text=$3 status=0
	shift 3
	: >"$t/$n.log"
	env PATH="$t/bin:$PATH" FAKE_LOG="$t/$n.log" BULWARK_DOWNLOAD_BASE="file://$rel" "$@" sh "$script" </dev/null >"$t/$n.err" 2>&1 || status=$?
	if [ "$status" != "$want" ] || ! grep -qF -- "$text" "$t/$n.err"; then
		cat "$t/$n.err" >&2
		die "$n: exit $status, want $want with: $text"
	fi
}
reached() { grep -q "reached the install" "$t/$1.err"; }

run nogh 9 "against SHA256SUMS only; its signature needs the GitHub CLI (gh)."
ok "without a gh that can check signatures it says so in one line and goes on"

run nobundle 9 "against SHA256SUMS only; there is no bulwark-linux-amd64.sigstore.json" FAKE_GH=ok
ok "a download location of one's own may lack the signature"

run signed 9 "against SHA256SUMS and its signature." FAKE_GH=ok BULWARK_DOWNLOAD_BASE="file://$t/signed"
grep -qE -- '--repo bulwarkmail/webmail --deny-self-hosted-runners --cert-identity-regex \^https://github\\\.com/bulwarkmail/webmail/\\\.github/workflows/agent-release\\\.yml@refs/' "$t/signed.log" ||
	die "gh was asked for another signer: $(cat "$t/signed.log")"
ok "with a signature the signer has to be the agent's release workflow"

run forged 1 "is not from Bulwark's release workflow" FAKE_GH=bad BULWARK_DOWNLOAD_BASE="file://$t/signed"
if reached forged; then die "installed a binary with a wrong signature"; fi
ok "a wrong signature installs nothing"

run offline 1 "This machine is offline" FAKE_GH=offline BULWARK_DOWNLOAD_BASE="file://$t/signed"
if reached offline; then die "installed a binary whose signature could not be checked"; fi
grep -q "network is unreachable" "$t/offline.err" || die "gh's own reason is missing"
ok "a gh that gets no keys installs nothing and says why"

run login 9 "against SHA256SUMS only; its signature needs the GitHub CLI (gh)." FAKE_GH=login BULWARK_DOWNLOAD_BASE="file://$t/signed"
ok "a gh that wants a login first counts as none"

run mirror 9 "against SHA256SUMS only; there is no bulwark-linux-amd64.sigstore.json" FAKE_GH=offline
ok "a mirror without signatures works offline"

cp -r "$t/signed" "$t/bad"
sed -i 's/^./x/' "$t/bad/SHA256SUMS"
run checksum 1 "does not match SHA256SUMS" FAKE_GH=ok BULWARK_DOWNLOAD_BASE="file://$t/bad"
if reached checksum; then die "installed a binary with a wrong checksum"; fi
ok "a checksum mismatch installs nothing"

run version 1 "BULWARK_VERSION is a release" BULWARK_VERSION='1.25.0/../..'
ok "a version that is none is refused"

if [ "${LIVE:-}" = 1 ]; then
	live() { run "$1" "$2" "$3" PATH="$t/live-bin:$PATH" BULWARK_DOWNLOAD_BASE="" "${@:4}"; }
	live latest 9 "against SHA256SUMS and its signature."
	live pinned 9 "against SHA256SUMS and its signature." BULWARK_VERSION=1.25.0
	ok "the latest release and 1.25.0 carry a signature that verifies"
	mkdir "$t/swapped"
	curl -fsSL -o "$t/swapped/bulwark-linux-amd64.sigstore.json" https://github.com/bulwarkmail/webmail/releases/download/1.25.0/bulwark-linux-amd64.sigstore.json
	cp "$rel"/* "$t/swapped/"
	live swapped 1 "is not from Bulwark's release workflow" BULWARK_DOWNLOAD_BASE="file://$t/swapped"
	ok "another binary next to 1.25.0's signature is refused"
fi

echo "install.sh: $pass checks passed (nothing was installed)"

#!/bin/sh
# Bulwark Webmail installer.
#
#   curl -fsSL https://bulwarkmail.org/install.sh | sh
#   curl -fsSL https://bulwarkmail.org/install.sh | sh -s -- --hostname webmail.example.com --jmap-url https://jmap.example.com
#   sh install.sh --hostname webmail.example.com --jmap-url https://jmap.example.com
#
# Downloads the bulwark binary of the latest release (or BULWARK_VERSION),
# checks it against the release's SHA256SUMS and, with the GitHub CLI
# installed, its build provenance, installs it and runs `bulwark setup`
# with the arguments given here. `bulwark setup --help` lists them. Needs
# curl or wget; installs nothing itself.
#
# BULWARK_DOWNLOAD_BASE replaces the download location (tests, mirrors).
#
# Everything runs from main, called on the last line, so a download cut
# off halfway runs nothing.

set -eu

bulwark_install() {
	base_default="https://github.com/bulwarkmail/webmail/releases"

	say() { printf '%s\n' "$*" >&2; }
	die() {
		say "bulwark install: $*"
		exit 1
	}

	# Root, or sudo when this is a file that can run again.
	if [ "$(id -u)" != "0" ]; then
		if [ -f "$0" ] && command -v sudo >/dev/null 2>&1; then
			say "Running as root with sudo."
			exec sudo env BULWARK_VERSION="${BULWARK_VERSION:-}" BULWARK_DOWNLOAD_BASE="${BULWARK_DOWNLOAD_BASE:-}" sh "$0" "$@"
		fi
		die "run the installer as root: curl -fsSL https://bulwarkmail.org/install.sh | sudo sh"
	fi

	supported="Debian 12 or 13, or Ubuntu 22.04 or 24.04, on amd64 or arm64"
	[ "$(uname -s)" = "Linux" ] || die "this is $(uname -s); Bulwark's installer needs $supported"
	case "$(uname -m)" in
	x86_64 | amd64) arch=amd64 ;;
	aarch64 | arm64) arch=arm64 ;;
	*) die "this machine is $(uname -m); Bulwark's installer needs $supported" ;;
	esac
	[ -r /etc/os-release ] || die "no /etc/os-release; Bulwark's installer needs $supported"
	osr() {
		awk -F= -v k="$1" '$1 == k { v = substr($0, length(k) + 2); gsub(/^["\047]|["\047]$/, "", v); print v; exit }' /etc/os-release
	}
	os_id=$(osr ID)
	os_version=$(osr VERSION_ID)
	os_name=$(osr PRETTY_NAME)
	[ -n "$os_name" ] || os_name="$os_id $os_version"
	case "$os_id:$os_version" in
	debian:12 | debian:13 | ubuntu:22.04 | ubuntu:24.04) ;;
	*) die "this machine runs $os_name; Bulwark's installer needs $supported" ;;
	esac

	# Releases come over HTTPS, also after a redirect; another location may
	# be plain HTTP or a directory.
	proto='=https'
	[ -z "${BULWARK_DOWNLOAD_BASE:-}" ] || proto='=https,http,file'
	if command -v curl >/dev/null 2>&1; then
		fetch() { curl -fsSL --proto "$proto" --retry 3 -o "$2" "$1"; }
	elif command -v wget >/dev/null 2>&1; then
		# wget follows a redirect to plain HTTP and has no option against it
		# for single files, so plain HTTP goes to a proxy that isn't there.
		fetch() {
			if [ -n "${BULWARK_DOWNLOAD_BASE:-}" ]; then
				wget -q -O "$2" "$1"
			else
				wget -q -e http_proxy=http://127.0.0.1:9/ -O "$2" "$1"
			fi
		}
	else
		die "neither curl nor wget is installed; install one (apt-get install curl) and run the installer again"
	fi
	command -v sha256sum >/dev/null 2>&1 || die "sha256sum is missing (coreutils)"

	version="${BULWARK_VERSION:-}"
	case "$version" in
	*[!0-9A-Za-z.-]*) die "BULWARK_VERSION is a release like 1.25.0" ;;
	esac
	if [ -n "${BULWARK_DOWNLOAD_BASE:-}" ]; then
		url="${BULWARK_DOWNLOAD_BASE%/}"
	elif [ -n "$version" ]; then
		url="$base_default/download/$version"
	else
		url="$base_default/latest/download"
	fi

	tmp=$(mktemp -d)
	trap 'rm -rf "$tmp"' EXIT INT TERM
	asset="bulwark-linux-$arch"
	say "Downloading $asset from $url"
	fetch "$url/$asset" "$tmp/$asset" || die "could not download $url/$asset"
	fetch "$url/SHA256SUMS" "$tmp/SHA256SUMS" || die "could not download $url/SHA256SUMS"

	want=$(awk -v f="$asset" '$2 == f || $2 == "*" f { print $1 }' "$tmp/SHA256SUMS")
	[ -n "$want" ] || die "SHA256SUMS has no line for $asset"
	got=$(sha256sum "$tmp/$asset" | awk '{ print $1 }')
	[ "$want" = "$got" ] || die "the checksum of $asset does not match SHA256SUMS; the download is broken or was changed. Nothing was installed"

	# SHA256SUMS lies next to the binary, so it shows a broken download, not
	# who built the binary. The bundle next to it does: the GitHub CLI checks
	# that this release's workflow signed it, with Sigstore's keys, which it
	# gets first. A gh that is too old for that, or wants a login (status 4),
	# can't check; one that only doesn't get the keys stops the install.
	gh=ready gh_status=0
	if ! command -v gh >/dev/null 2>&1; then
		gh=none
	else
		gh attestation trusted-root </dev/null >/dev/null 2>"$tmp/gh.err" || gh_status=$?
		if [ "$gh_status" != 0 ]; then
			gh=none
			if [ "$gh_status" != 4 ] && gh attestation --help </dev/null 2>/dev/null | grep trusted-root >/dev/null; then gh=nokeys; fi
		fi
	fi
	if [ "$gh" = none ]; then
		say "Checked $asset against SHA256SUMS only; its signature needs the GitHub CLI (gh)."
	elif ! fetch "$url/$asset.sigstore.json" "$tmp/bundle.json"; then
		[ -n "${BULWARK_DOWNLOAD_BASE:-}" ] || die "could not download $url/$asset.sigstore.json, the signature. Nothing was installed"
		say "Checked $asset against SHA256SUMS only; there is no $asset.sigstore.json at $url."
	elif [ "$gh" = nokeys ]; then
		say "gh: $(head -n 1 "$tmp/gh.err" | cut -c 1-300)"
		die "could not check the signature of $asset: the GitHub CLI (gh) did not get the keys for it. This machine is offline, a firewall is in the way, or the server refuses it for now (rate limit). Nothing was installed. Make sure it reaches https://tuf-repo-cdn.sigstore.dev and https://tuf-repo.github.com, or wait a few minutes, and run the installer again"
	else
		ref='tags/v?[0-9][0-9A-Za-z.-]*'
		[ -z "$version" ] || ref="tags/v?$(printf '%s' "$version" | sed 's/[.]/\\./g')"
		[ -z "${BULWARK_DOWNLOAD_BASE:-}" ] || ref='[^ ]+'
		gh attestation verify "$tmp/$asset" --bundle "$tmp/bundle.json" --repo bulwarkmail/webmail --deny-self-hosted-runners \
			--cert-identity-regex "^https://github\\.com/bulwarkmail/webmail/\\.github/workflows/agent-release\\.yml@refs/$ref\$" </dev/null >&2 ||
			die "the signature of $asset is not from Bulwark's release workflow; the file was changed. Nothing was installed. Please report it at https://github.com/bulwarkmail/webmail/security"
		say "Checked $asset against SHA256SUMS and its signature."
	fi

	install -d -m 0755 /usr/local/bin
	install -m 0755 "$tmp/$asset" /usr/local/bin/bulwark.new
	mv -f /usr/local/bin/bulwark.new /usr/local/bin/bulwark
	rm -rf "$tmp"
	trap - EXIT INT TERM

	exec /usr/local/bin/bulwark setup "$@"
}

bulwark_install "$@"

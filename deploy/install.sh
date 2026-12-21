#!/bin/sh
# Bulwark Webmail installer.
#
#   curl -fsSL https://bulwarkmail.org/install.sh | sh
#   curl -fsSL https://bulwarkmail.org/install.sh | sh -s -- --hostname mail.example.com --jmap-url https://jmap.example.com
#   sh install.sh --hostname mail.example.com --jmap-url https://jmap.example.com
#
# Downloads the bulwark binary of the latest release (or BULWARK_VERSION),
# checks it against the release's SHA256SUMS, installs it and runs
# `bulwark setup` with the arguments given here. `bulwark setup --help`
# lists them. Needs curl or wget; installs nothing itself.
#
# BULWARK_DOWNLOAD_BASE replaces the download location (tests).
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

	if command -v curl >/dev/null 2>&1; then
		fetch() { curl -fsSL --proto '=https,http' --retry 3 -o "$2" "$1"; }
	elif command -v wget >/dev/null 2>&1; then
		fetch() { wget -q -O "$2" "$1"; }
	else
		die "neither curl nor wget is installed; install one (apt-get install curl) and run the installer again"
	fi
	command -v sha256sum >/dev/null 2>&1 || die "sha256sum is missing (coreutils)"

	version="${BULWARK_VERSION:-}"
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

	install -d -m 0755 /usr/local/bin
	install -m 0755 "$tmp/$asset" /usr/local/bin/bulwark.new
	mv -f /usr/local/bin/bulwark.new /usr/local/bin/bulwark
	rm -rf "$tmp"
	trap - EXIT INT TERM

	exec /usr/local/bin/bulwark setup "$@"
}

bulwark_install "$@"

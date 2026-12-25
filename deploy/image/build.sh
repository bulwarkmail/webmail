#!/usr/bin/env bash
# Builds the Bulwark Webmail machine image for one architecture with Packer
# in QEMU, and converts it. The same script runs locally and in CI
# (.github/workflows/images.yml).
#
#   deploy/image/build.sh <amd64|arm64> <out dir>
#
# Writes to <out dir>:
#   bulwark-webmail-<version>-<arch>.qcow2      both architectures
#   bulwark-webmail-<version>-amd64.ova         amd64 (deploy/image/convert.sh)
#   bulwark-webmail-<version>-amd64.vhdx.zip    amd64
#
# Environment:
#   BULWARK_VERSION  the release: the image's name and the binary's version
#                    (default: VERSION)
#   BULWARK_WEBMAIL  the webmail release the image carries (default:
#                    BULWARK_VERSION; a dry run's 0.0.0-dryrun.N has none)
#   BULWARK_BIN      the bulwark binary for <arch> (default: built from deploy/agent)
#   WORK             downloads and the build (default /var/tmp/bulwark-image-build)
#   PACKER           the packer binary (default: packer on PATH)
#   ACCEL            kvm or tcg (default: kvm when /dev/kvm is usable)
#   CONVERT=0        only the qcow2
set -euo pipefail

arch=${1:?usage: build.sh <amd64|arm64> <out dir>}
out=${2:?usage: build.sh <amd64|arm64> <out dir>}
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
WORK=${WORK:-/var/tmp/bulwark-image-build}
PACKER=${PACKER:-packer}
version=${BULWARK_VERSION:-$(tr -d '[:space:]' <"$repo/VERSION")}
webmail=${BULWARK_WEBMAIL:-$version}
name="bulwark-webmail-$version-$arch"

case "$arch" in
amd64 | arm64) ;;
*)
	echo "build.sh: arch is amd64 or arm64" >&2
	exit 2
	;;
esac
if [ -z "${ACCEL:-}" ]; then
	ACCEL=tcg
	if [ -r /dev/kvm ] && [ -w /dev/kvm ]; then ACCEL=kvm; fi
fi

log() { printf '\n== %s\n' "$*" >&2; }

mkdir -p "$WORK/base" "$out"
out=$(cd "$out" && pwd)
build=$(mktemp -d "$WORK/build-$arch-XXXXXX")
trap 'rm -rf "$build"' EXIT

# --- the binary ---------------------------------------------------------
if [ -n "${BULWARK_BIN:-}" ]; then
	cp "$BULWARK_BIN" "$build/bulwark"
else
	log "building bulwark $version for $arch"
	(cd "$repo/deploy/agent" && CGO_ENABLED=0 GOOS=linux GOARCH=$arch go build -trimpath \
		-ldflags "-s -w -buildid= -X main.version=$version" -o "$build/bulwark" ./cmd/bulwark)
fi
chmod 0755 "$build/bulwark"

# --- Debian's cloud image, checked against its SHA512SUMS ----------------
base_url="https://cloud.debian.org/images/cloud/trixie/latest"
base_name="debian-13-genericcloud-$arch.qcow2"
curl -fsSL --retry 3 -o "$build/SHA512SUMS" "$base_url/SHA512SUMS"
want=$(awk -v f="$base_name" '$2 == f { print $1 }' "$build/SHA512SUMS")
[ -n "$want" ] || {
	echo "build.sh: Debian's SHA512SUMS has no $base_name" >&2
	exit 1
}
base="$WORK/base/$base_name"
if [ ! -s "$base" ] || [ "$(sha512sum "$base" | cut -d' ' -f1)" != "$want" ]; then
	log "downloading $base_name"
	curl -fsSL --retry 3 -o "$base.part" "$base_url/$base_name"
	mv "$base.part" "$base"
fi
[ "$(sha512sum "$base" | cut -d' ' -f1)" = "$want" ] || {
	echo "build.sh: $base_name does not match Debian's SHA512SUMS" >&2
	exit 1
}

# --- Packer -------------------------------------------------------------
# A throwaway login for the build; the seal removes the user and the key.
ssh-keygen -q -t ed25519 -N "" -C bulwark-image-build -f "$build/key"
# Packer's debug log goes to a file; it has QEMU's own errors when the
# machine does not start.
export PACKER_PLUGIN_PATH="$WORK/packer-plugins" PACKER_LOG=1 PACKER_LOG_PATH="$build/packer.log" CHECKPOINT_DISABLE=1
"$PACKER" init "$here/bulwark.pkr.hcl" >&2
efi_code=/usr/share/AAVMF/AAVMF_CODE.fd
efi_vars=/usr/share/AAVMF/AAVMF_VARS.fd
if [ "$arch" = arm64 ]; then
	cp "$efi_vars" "$build/efivars.fd"
	efi_vars="$build/efivars.fd"
fi
log "building $name (webmail $webmail) with $ACCEL"
start=$(date +%s)
"$PACKER" build -color=false \
	-var "arch=$arch" -var "version=$version" -var "webmail=$webmail" -var "binary=$build/bulwark" \
	-var "base_image=$base" -var "base_sha512=$want" -var "output_dir=$build/out" -var "accelerator=$ACCEL" \
	-var "ssh_public_key=$(cat "$build/key.pub")" -var "ssh_private_key_file=$build/key" \
	-var "efi_code=$efi_code" -var "efi_vars=$efi_vars" \
	"$here/bulwark.pkr.hcl" || {
	grep -a -e 'Executing /' -e 'Qemu stderr' "$build/packer.log" | grep -v -e 'pw.conf' | tail -20 >&2 || true
	tail -60 "$build/out-console.log" >&2 2>/dev/null || true
	exit 1
}
# The seal powers the machine off whether it worked or not; its verdict is
# on the serial console.
grep -aq "bulwark image seal: sealed" "$build/out-console.log" || {
	grep -a "bulwark image seal" "$build/out-console.log" >&2 || echo "build.sh: the seal left no verdict on the console" >&2
	exit 1
}
log "built in $(($(date +%s) - start)) s"

# --- outputs ------------------------------------------------------------
qemu-img convert -O qcow2 -c "$build/out/$name.qcow2" "$out/$name.qcow2"
qemu-img check "$out/$name.qcow2" >&2
if [ "$arch" = amd64 ] && [ "${CONVERT:-1}" = 1 ]; then
	log "converting to OVA and VHDX"
	"$here/convert.sh" "$out/$name.qcow2" "$out" "$version" >&2
fi
ls -l "$out" >&2

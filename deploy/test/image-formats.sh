#!/usr/bin/env bash
# Checks the converted amd64 images without their hypervisors: the OVA's
# layout, manifest and OVF, qemu-img check on every disk, and a boot of the
# OVA's VMDK (SATA, e1000, as the OVF says; SeaBIOS and OVMF) and of the
# VHDX (OVMF, as Hyper-V generation 2 boots, also with Secure Boot and
# Microsoft's keys) in QEMU up to the first boot's question on the serial
# console.
#
#   deploy/test/image-formats.sh <dir with the .ova and .vhdx.zip>
#
# Needs qemu-system-x86_64, qemu-img, unzip and OVMF
# (/usr/share/OVMF/OVMF_CODE_4M.fd). WORK (default
# /var/tmp/bulwark-image-formats) holds the unpacked disks.
set -euo pipefail

dir=$(cd "${1:?usage: image-formats.sh <dir>}" && pwd)
WORK=${WORK:-/var/tmp/bulwark-image-formats}
ova=$(ls "$dir"/bulwark-webmail-*-amd64.ova)
vhdxzip=$(ls "$dir"/bulwark-webmail-*-amd64.vhdx.zip)
name=$(basename "$ova" .ova)
run=$(mktemp -d "$WORK.XXXXXX")
trap 'kill "$(cat "$run/qemu.pid" 2>/dev/null)" 2>/dev/null || true; rm -rf "$run"' EXIT
ok() { printf 'ok    %s\n' "$*"; }
die() {
	printf 'FAILED: %s\n' "$*" >&2
	exit 1
}

# --- the OVA ------------------------------------------------------------------
[ "$(tar -tf "$ova" | head -1)" = "$name.ovf" ] || die "the OVF is not the first file in the OVA"
[ "$(tar -tf "$ova" | sed -n 2p)" = "$name.mf" ] || die "the manifest is not the second file"
tar -xf "$ova" -C "$run"
(cd "$run" && sed -E 's/^SHA256\((.*)\)= (.*)$/\2  \1/' "$name.mf" | sha256sum --quiet -c -) || die "the manifest does not match"
ok "OVA: descriptor first, manifest second, SHA-256 sums match"
python3 - "$run" "$name" <<'EOF' || die "the OVF"
import json, subprocess, sys, xml.etree.ElementTree as ET
run, name = sys.argv[1:]
ns = {"o": "http://schemas.dmtf.org/ovf/envelope/1",
      "r": "http://schemas.dmtf.org/wbem/wscim/1/cim-schema/2/CIM_ResourceAllocationSettingData"}
o = "{http://schemas.dmtf.org/ovf/envelope/1}"
env = ET.parse(f"{run}/{name}.ovf").getroot()
f = env.find("o:References/o:File", ns)
vmdk = f.get(o + "href")
import os
assert int(f.get(o + "size")) == os.path.getsize(f"{run}/{vmdk}"), "File size"
info = json.loads(subprocess.run(["qemu-img", "info", "--output=json", f"{run}/{vmdk}"], capture_output=True, check=True).stdout)
disk = env.find("o:DiskSection/o:Disk", ns)
assert int(disk.get(o + "capacity")) == info["virtual-size"], (disk.get(o + "capacity"), info["virtual-size"])
assert disk.get(o + "format").endswith("#streamOptimized")
assert info["format-specific"]["data"]["create-type"] == "streamOptimized", info["format-specific"]
items = {i.find("r:ResourceType", ns).text: i for i in env.iterfind(".//o:VirtualHardwareSection/o:Item", ns)}
assert items["3"].find("r:VirtualQuantity", ns).text == "2"
assert items["4"].find("r:VirtualQuantity", ns).text == "2048"
assert items["20"].find("r:ResourceSubType", ns).text == "vmware.sata.ahci"
assert items["17"].find("r:Parent", ns).text == items["20"].find("r:InstanceID", ns).text
assert items["10"].find("r:ResourceSubType", ns).text == "E1000"
assert "15" not in items and "16" not in items, "an optical drive"
print(f"ok    OVF: 2 vCPU, 2048 MB, SATA disk {info['virtual-size'] >> 30} GiB streamOptimized, e1000, no optical drive")
EOF
vmdk="$run/$name-disk1.vmdk"
qemu-img check -q "$vmdk" || die "qemu-img check on the VMDK"
ok "qemu-img check: the VMDK"
unzip -q -d "$run" "$vhdxzip"
vhdx="$run/$name.vhdx"
qemu-img check -q -f vhdx "$vhdx" || die "qemu-img check on the VHDX"
[ "$(qemu-img info --output=json "$vhdx" | python3 -c 'import json,sys; print(json.load(sys.stdin)["format"])')" = vhdx ] || die "not a VHDX"
ok "qemu-img check: the VHDX"

# --- boots ----------------------------------------------------------------------
accel=(-accel tcg)
[ -w /dev/kvm ] && accel=(-accel kvm -cpu host)
code=/usr/share/OVMF/OVMF_CODE_4M.fd
vars=/usr/share/OVMF/OVMF_VARS_4M.fd
sb_code=/usr/share/OVMF/OVMF_CODE_4M.ms.fd
sb_vars=/usr/share/OVMF/OVMF_VARS_4M.ms.fd
# boot <label> <disk> <format> <bios|uefi> <disk device>
boot() {
	local label=$1 disk=$2 fmt=$3 fw=$4 dev=$5
	local overlay="$run/boot.qcow2" fwargs=()
	rm -f "$overlay" "$run/console.log"
	qemu-img create -q -f qcow2 -F "$fmt" -b "$disk" "$overlay"
	local machine=q35
	case "$fw" in
	uefi)
		cp "$vars" "$run/vars.fd"
		fwargs=(-drive "if=pflash,format=raw,readonly=on,file=$code" -drive "if=pflash,format=raw,file=$run/vars.fd")
		;;
	secureboot)
		# Microsoft's keys enrolled, as Hyper-V's "Microsoft UEFI
		# Certificate Authority" template has them.
		cp "$sb_vars" "$run/vars.fd"
		machine=q35,smm=on
		fwargs=(-global "driver=cfi.pflash01,property=secure,value=on"
			-drive "if=pflash,format=raw,readonly=on,file=$sb_code" -drive "if=pflash,format=raw,file=$run/vars.fd")
		;;
	esac
	local devargs=()
	case "$dev" in
	sata) devargs=(-drive "file=$overlay,if=none,id=d0,format=qcow2" -device "ahci,id=ahci" -device "ide-hd,drive=d0,bus=ahci.0" -nic "user,model=e1000") ;;
	scsi) devargs=(-drive "file=$overlay,if=none,id=d0,format=qcow2" -device virtio-scsi-pci -device "scsi-hd,drive=d0" -nic "user,model=virtio-net-pci") ;;
	esac
	local start
	start=$(date +%s)
	qemu-system-x86_64 -machine "$machine" "${accel[@]}" -m 2048 -smp 2 -display none "${fwargs[@]}" "${devargs[@]}" \
		-serial "file:$run/console.log" -pidfile "$run/qemu.pid" -daemonize
	for _ in $(seq 1 120); do
		if grep -aq "Hostname for the webmail" "$run/console.log" 2>/dev/null; then
			kill "$(cat "$run/qemu.pid")"
			sleep 1
			# No driver for the network adapter shows as a network that never
			# comes up.
			if grep -aq "Failed to start.*systemd-networkd-w" "$run/console.log"; then
				die "$label: the network did not come up (no driver for the adapter?)"
			fi
			ok "$label boots to the first boot's question in $(($(date +%s) - start)) s"
			return 0
		fi
		sleep 2
	done
	tail -30 "$run/console.log" >&2
	kill "$(cat "$run/qemu.pid")" || true
	die "$label did not reach the first boot's question"
}
boot "the OVA's VMDK, SeaBIOS, SATA + e1000" "$vmdk" vmdk bios sata
boot "the OVA's VMDK, OVMF, SATA + e1000" "$vmdk" vmdk uefi sata
boot "the VHDX, OVMF (generation 2), SCSI" "$vhdx" vhdx uefi scsi
boot "the VHDX, OVMF with Secure Boot and Microsoft's keys, SCSI" "$vhdx" vhdx secureboot scsi

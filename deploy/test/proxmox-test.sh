#!/usr/bin/env bash
# Runs deploy/proxmox.sh against fake qm, pvesm, pvesh and pveversion
# commands and checks the exact commands it runs on Proxmox VE 8, 9 and
# 7.1, the cleanup after a forced failure, and its refusals (checksum,
# signature, taken id, not a Proxmox node). Nothing here touches a real Proxmox node
# or this machine: the fakes log their arguments, downloads come from a
# directory through file:// URLs.
#
#   deploy/test/proxmox-test.sh
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
script="$here/../proxmox.sh"
t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
pass=0

die() {
	printf 'FAILED: %s\n' "$*" >&2
	exit 1
}

# --- a release directory ---------------------------------------------------
rel="$t/release"
mkdir -p "$rel"
head -c 1048576 /dev/urandom >"$rel/bulwark-webmail-9.9.9-amd64.qcow2"
head -c 1024 /dev/urandom >"$rel/bulwark-linux-amd64"
(cd "$rel" && sha256sum bulwark-linux-amd64 bulwark-webmail-9.9.9-amd64.qcow2 >SHA256SUMS)
ssh-keygen -q -t ed25519 -N "" -C test@example -f "$t/key"

# --- the fakes ---------------------------------------------------------------
bin="$t/bin"
mkdir -p "$bin" "$t/snippets"
cat >"$bin/pveversion" <<'EOF'
#!/bin/sh
case "$FAKE_PVE" in
9) echo "pve-manager/9.0.10/deadbeef (running kernel: 6.14.11-2-pve)" ;;
8) echo "pve-manager/8.4.1/2a5fa54a8503f96d (running kernel: 6.8.12-10-pve)" ;;
7.1) echo "pve-manager/7.1-12/b3c09de3 (running kernel: 5.13.19-6-pve)" ;;
esac
EOF
cat >"$bin/qm" <<'EOF'
#!/bin/sh
echo "qm $*" >>"$FAKE_LOG"
case "$1" in
importdisk) echo "Successfully imported disk as 'unused0:local-lvm:vm-$2-disk-0'" ;;
guest) echo '[{"name":"lo","ip-addresses":[{"ip-address":"127.0.0.1"}]},{"name":"enp6s18","ip-addresses":[{"ip-address-type":"ipv4","ip-address" : "192.0.2.50","prefix":24}]}]' ;;
esac
case " $* " in *" $FAKE_FAIL "*) echo "fake failure" >&2; exit 1 ;; esac
exit 0
EOF
cat >"$bin/pvesm" <<'EOF'
#!/bin/sh
echo "pvesm $*" >>"$FAKE_LOG"
case "$*" in
"status --content images")
	printf 'Name             Type     Status           Total            Used       Available        %%\n'
	printf 'local             dir     active        98497780        13104328        80343904   13.30%%\n'
	printf 'local-lvm     lvmthin     active       365760512        41123454       324637058   11.24%%\n'
	printf 'old-nfs           nfs   inactive               0               0               0    0.00%%\n' ;;
"status --content snippets")
	printf 'Name             Type     Status           Total            Used       Available        %%\n'
	[ -n "$FAKE_NO_SNIPPETS" ] || printf 'local             dir     active        98497780        13104328        80343904   13.30%%\n' ;;
"status --storage local-lvm")
	printf 'Name             Type     Status           Total            Used       Available        %%\n'
	printf 'local-lvm     lvmthin     active       365760512        41123454        %s   11.24%%\n' "${FAKE_AVAIL:-324637058}" ;;
path*) echo "$FAKE_SNIPPETS/$(echo "$2" | sed 's#.*/##')" ;;
esac
EOF
cat >"$bin/pvesh" <<'EOF'
#!/bin/sh
echo "pvesh $*" >>"$FAKE_LOG"
case "$*" in
"get /cluster/nextid") echo 105 ;;
"get /cluster/nextid --vmid "*)
	if [ "$4" = "$FAKE_TAKEN" ]; then echo "400 Parameter verification failed. vmid: VM $4 already exists" >&2; exit 2; fi
	echo "$4" ;;
"get /nodes/"*"/network --type any_bridge --output-format json")
	echo '[{"active":1,"iface":"vmbr1","type":"bridge"},{"active":1,"iface":"vmbr0","type":"bridge"}]' ;;
esac
EOF
# FAKE_GH: unset, a gh that can't check signatures; ok or bad, its verdict;
# offline, one that gets no keys; login, one that wants a login first.
cat >"$bin/gh" <<'EOF'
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
# proxmox.sh insists on root; uname -m decides the image.
cat >"$bin/id" <<'EOF'
#!/bin/sh
if [ "$1" = -u ]; then echo 0; else /usr/bin/id "$@"; fi
EOF
printf '#!/bin/sh\necho x86_64\n' >"$bin/uname"
printf '#!/bin/sh\necho pve1\n' >"$bin/hostname"
chmod +x "$bin"/*

# run <name> <pve> [env...] -- [flags...]: runs proxmox.sh, keeps status,
# stderr and the fakes' log.
run() {
	local n=$1 pve=$2
	shift 2
	local envs=()
	while [ "$1" != -- ]; do
		envs+=("$1")
		shift
	done
	shift
	: >"$t/$n.log"
	set +e
	env PATH="$bin:$PATH" FAKE_PVE="$pve" FAKE_LOG="$t/$n.log" FAKE_SNIPPETS="$t/snippets" TMPDIR="$t" \
		BULWARK_DOWNLOAD_BASE="file://$rel" "${envs[@]}" bash "$script" "$@" </dev/null >"$t/$n.out" 2>"$t/$n.err"
	echo $? >"$t/$n.status"
	set -e
}
expect_status() {
	[ "$(cat "$t/$1.status")" = "$2" ] || {
		cat "$t/$1.err" >&2
		die "$1: exit $(cat "$t/$1.status"), want $2"
	}
}
expect_err() { grep -qF "$2" "$t/$1.err" || {
	cat "$t/$1.err" >&2
	die "$1: stderr lacks: $2"
}; }
# The commands that change something, in order.
changes() { grep -vE '^(gh |pvesm status|pvesm path|pvesh get|qm guest)' "$t/$1.log" | sed "s#$t#\$T#g" || true; }
left() {
	local d
	for d in "$t"/bulwark-proxmox-*; do
		[ -e "$d" ] && die "$1: the download was left behind"
	done
	return 0
}
ok() {
	pass=$((pass + 1))
	printf 'ok    %s\n' "$*"
}

# same_commands <run> <name>: the run changed the host with the commands in $want.
same_commands() {
	local got
	got=$(changes "$1" | sed -E 's#bulwark-proxmox-[A-Za-z0-9]{6}#bulwark-proxmox-XXXXXX#g')
	[ "$got" = "$want" ] || {
		diff <(echo "$want") <(echo "$got") >&2 || true
		die "$2: other commands"
	}
}

flags=(--yes --vmid 123 --storage local-lvm --bridge vmbr0 --hostname mail.example.com
	--jmap-url https://jmap.example.com --ssh-key "$t/key.pub")

# --- Proxmox VE 8 and 9 -------------------------------------------------------
for pve in 8 9; do
	run "pve$pve" "$pve" -- "${flags[@]}"
	expect_status "pve$pve" 0
	want="qm create 123 --name mail.example.com --ostype l26 --cores 2 --memory 2048 --scsihw virtio-scsi-single --net0 virtio,bridge=vmbr0 --serial0 socket --vga serial0 --agent enabled=1 --onboot 1 --tags bulwark --machine q35 --bios seabios --cpu x86-64-v2-AES
qm set 123 --scsi0 local-lvm:0,import-from=\$T/bulwark-proxmox-XXXXXX/bulwark-webmail-9.9.9-amd64.qcow2,discard=on,ssd=1,iothread=1
qm set 123 --boot order=scsi0
qm disk resize 123 scsi0 20G
qm set 123 --ide2 local-lvm:cloudinit --ipconfig0 ip=dhcp,ip6=auto --ciuser admin
qm set 123 --sshkeys \$T/bulwark-proxmox-XXXXXX/key.pub
qm set 123 --cicustom vendor=local:snippets/bulwark-123.yaml
qm start 123"
	same_commands "pve$pve" "Proxmox VE $pve"
	grep -q '"jmapUrl": "https://jmap.example.com"' "$t/snippets/bulwark-123.yaml" || die "the snippet lacks the JMAP URL"
	expect_err "pve$pve" "The VM's address: 192.0.2.50"
	left "Proxmox VE $pve"
	rm -f "$t/snippets/bulwark-123.yaml"
	ok "Proxmox VE $pve: creates, imports, resizes, adds cloud-init, starts; removes the download"
done

# --- Proxmox VE 7.1: no import-from --------------------------------------------
run pve71 7.1 -- --yes --vmid 124 --storage local-lvm --bridge vmbr1 --no-start
expect_status pve71 0
want="qm create 124 --name bulwark --ostype l26 --cores 2 --memory 2048 --scsihw virtio-scsi-single --net0 virtio,bridge=vmbr1 --serial0 socket --vga serial0 --agent enabled=1 --onboot 1 --tags bulwark --machine q35 --bios seabios --cpu x86-64-v2-AES
qm importdisk 124 \$T/bulwark-proxmox-XXXXXX/bulwark-webmail-9.9.9-amd64.qcow2 local-lvm
qm set 124 --scsi0 local-lvm:vm-124-disk-0,discard=on,ssd=1,iothread=1
qm set 124 --boot order=scsi0
qm resize 124 scsi0 20G"
same_commands pve71 "Proxmox VE 7.1"
ok "Proxmox VE 7.1: importdisk and attach, no cloud-init drive without answers, not started"

# --- a failing step removes the VM it created and the download ----------------
run fail 8 FAKE_FAIL=resize -- "${flags[@]}"
expect_status fail 1
expect_err fail "growing the disk to 20G failed"
expect_err fail "Removing VM 123, which this run created."
tail -2 "$t/fail.log" | grep -qx "qm destroy 123 --purge 1 --destroy-unreferenced-disks 1" || die "the VM was not removed: $(tail -3 "$t/fail.log")"
left "the failed run"
ok "a failed resize removes VM 123 and the download"

run failcreate 8 FAKE_FAIL=create -- "${flags[@]}"
expect_status failcreate 1
grep -q "qm destroy" "$t/failcreate.log" && die "removed a VM it did not create"
ok "a failed qm create removes nothing (the id may belong to someone else)"

# --- refusals -----------------------------------------------------------------
cp -r "$rel" "$t/bad"
sed -i '/qcow2/{s/^0/1/;t;s/^./0/}' "$t/bad/SHA256SUMS"
run checksum 8 BULWARK_DOWNLOAD_BASE="file://$t/bad" -- "${flags[@]}"
expect_status checksum 1
expect_err checksum "does not match SHA256SUMS"
grep -q "^qm create" "$t/checksum.log" && die "created a VM from an image with a wrong checksum"
ok "a checksum mismatch creates nothing"

# --- the signature -------------------------------------------------------------
expect_err pve8 "against SHA256SUMS only; its signature needs the GitHub CLI (gh)."
ok "without a gh that can check signatures it says that only the checksum was checked"

run nobundle 8 FAKE_GH=ok -- "${flags[@]}"
expect_status nobundle 0
expect_err nobundle "against SHA256SUMS only; there is no bulwark-webmail-9.9.9-amd64.qcow2.sigstore.json"
ok "a download location of one's own may lack the signature"

cp -r "$rel" "$t/signed"
echo '{}' >"$t/signed/bulwark-webmail-9.9.9-amd64.qcow2.sigstore.json"
run signed 8 FAKE_GH=ok BULWARK_DOWNLOAD_BASE="file://$t/signed" -- "${flags[@]}"
expect_status signed 0
expect_err signed "against SHA256SUMS and its signature."
grep -qE -- '^gh attestation verify .*/bulwark-webmail-9.9.9-amd64.qcow2 --bundle .* --repo bulwarkmail/webmail --deny-self-hosted-runners --cert-identity-regex \^https://github\\.com/bulwarkmail/webmail/\\.github/workflows/images\\.yml@refs/' "$t/signed.log" ||
	die "gh was asked for another signer: $(grep '^gh attestation verify' "$t/signed.log")"
ok "with a signature the signer has to be the release's image workflow"

run forged 8 FAKE_GH=bad BULWARK_DOWNLOAD_BASE="file://$t/signed" -- "${flags[@]}"
expect_status forged 1
expect_err forged "is not from Bulwark's release workflow"
grep -q "^qm create" "$t/forged.log" && die "created a VM from an image with a wrong signature"
left "the forged image"
ok "a wrong signature creates nothing"

run offline 8 FAKE_GH=offline BULWARK_DOWNLOAD_BASE="file://$t/signed" -- "${flags[@]}"
expect_status offline 1
expect_err offline "This node is offline"
grep -q "^qm create" "$t/offline.log" && die "created a VM from an image whose signature could not be checked"
left "the unchecked image"
ok "a gh that gets no keys creates nothing and says why"

run version 8 -- "${flags[@]}" --version '9.9.9/../x'
expect_status version 1
expect_err version "version is a release like"
ok "a version that is none is refused"

run taken 8 FAKE_TAKEN=123 -- "${flags[@]}"
expect_status taken 1
expect_err taken "VM id 123 is taken"
grep -q "^qm " "$t/taken.log" && die "touched VM 123"
ok "a taken id is refused before anything runs"

mkdir -p "$t/bin-nopve"
cp "$bin/id" "$bin/uname" "$bin/hostname" "$t/bin-nopve/"
run nopve 8 PATH="$t/bin-nopve:/usr/bin:/bin" -- --yes
expect_status nopve 1
expect_err nopve "this is not a Proxmox VE node"
ok "outside Proxmox VE it says so"

run storage 8 -- --yes --vmid 125 --storage old-nfs
expect_status storage 1
expect_err storage 'storage "old-nfs" does not take VM disks or is not active'
ok "an inactive storage is refused"

run space 8 FAKE_AVAIL=1048576 -- --yes --vmid 125
expect_status space 1
expect_err space "storage local-lvm has 1 GB free, the VM's disk needs 20G"
ok "too little space is refused"

run nosnip 8 FAKE_NO_SNIPPETS=1 -- "${flags[@]}" --no-start
expect_status nosnip 0
expect_err nosnip "no storage takes snippets"
grep -q -- "--cicustom" "$t/nosnip.log" && die "cicustom without a snippet storage"
ok "without a snippet storage the JMAP URL is left to the console"

# --- a static address, and a VM name that is not the hostname -------------------
run static 9 -- "${flags[@]}" --name webmail-vm --ip 192.0.2.10/24 --gateway 192.0.2.1 --dns "192.0.2.53 192.0.2.54" --no-start
expect_status static 0
grep -qx "qm set 123 --ide2 local-lvm:cloudinit --ipconfig0 ip=192.0.2.10/24,gw=192.0.2.1 --ciuser admin" "$t/static.log" || die "the static address did not reach cloud-init"
grep -qx "qm set 123 --nameserver 192.0.2.53 192.0.2.54" "$t/static.log" || die "the DNS servers did not reach cloud-init"
grep -q '{"jmapUrl": "https://jmap.example.com", "hostname": "mail.example.com"}' "$t/snippets/bulwark-123.yaml" || die "the snippet lacks the hostname of a VM with another name"
rm -f "$t/snippets/bulwark-123.yaml"
ok "a static address and DNS go to cloud-init; the hostname goes into the snippet when the VM has another name"

run nogw 9 -- --yes --vmid 125 --ip 192.0.2.10/24
expect_status nogw 1
expect_err nogw "ip needs --gateway"
grep -q "^qm " "$t/nogw.log" && die "--ip without --gateway created something"
ok "--ip without --gateway is refused"

run download 8 BULWARK_DOWNLOAD_BASE="file://$t/nothing" -- "${flags[@]}"
expect_status download 1
expect_err download "could not download"
ok "a failed download says so"

echo "proxmox.sh: $pass checks passed (fake Proxmox VE, not a real node)"

#!/usr/bin/env bash
# Bulwark Webmail on Proxmox VE: creates a VM from the release's machine
# image. Run it in the node's shell as root:
#
#   bash -c "$(curl -fsSL https://bulwarkmail.org/proxmox.sh)"
#   bash -c "$(curl -fsSL https://bulwarkmail.org/proxmox.sh)" proxmox.sh --vmid 120 --hostname mail.example.com --jmap-url https://jmap.example.com --yes
#
# Asks for the VM id, storage and bridge (or takes them as flags), and
# optionally the hostname, the JMAP server and an SSH key for cloud-init.
# Downloads the qcow2 for the node's architecture and the release's
# SHA256SUMS, checks the image (with the GitHub CLI installed also its build
# provenance), creates and starts the VM. Anything it
# created goes again when a step fails; it never touches an existing VM.
#
#   --vmid ID          VM id (default: the next free one)
#   --storage NAME     storage for the disk (default: local-lvm, local-zfs or local)
#   --bridge NAME      network bridge (default: vmbr0)
#   --name NAME        VM name (default: the hostname, or bulwark)
#   --hostname NAME    the webmail's hostname (cloud-init)
#   --jmap-url URL     your mail server's JMAP URL (cloud-init, needs a
#                      storage with the "snippets" content type)
#   --ssh-key FILE     public key for the user admin (cloud-init); SSH stays
#                      off without one
#   --ip ADDRESS       static address with prefix length, like 192.0.2.10/24
#                      (cloud-init; default: DHCP)
#   --gateway ADDRESS  the gateway, needed with --ip
#   --dns ADDRESSES    DNS servers for --ip, separated by spaces (default:
#                      the node's)
#   --memory MB        default 2048
#   --cores N          default 2
#   --disk-size SIZE   default 20G
#   --version X        release to install (default: the latest)
#   --start, --no-start  start the VM when it is created (default: start)
#   --yes              ask nothing, take the defaults
#
# BULWARK_DOWNLOAD_BASE replaces the download location (tests, mirrors);
# TMPDIR is where the image is downloaded to (default /var/tmp).

bulwark_proxmox() {
	set -euo pipefail
	local base_default="https://github.com/bulwarkmail/webmail/releases"
	local vmid="" storage="" bridge="" name="" hostname="" jmap_url="" ssh_key="" ip="" gateway="" dns=""
	local memory=2048 cores=2 disk_size=20G version="" start=1 yes=0
	local created=0 work="" snippet="" arch="" pve_major=0 pve_minor=0

	say() { printf '%s\n' "$*" >&2; }
	words() { printf '%s' "$1" | tr '\n' ' '; }
	die() {
		say ""
		say "bulwark proxmox: $1"
		[ -n "${2:-}" ] && say "  $2"
		exit 1
	}
	# Runs on exit, also after this function returned: the variables may be
	# gone by then.
	cleanup() {
		local status=$?
		trap - EXIT INT TERM
		if [ "$status" -ne 0 ] && [ "${created:-0}" = 1 ]; then
			say "Removing VM $vmid, which this run created."
			qm stop "$vmid" --skiplock 1 >/dev/null 2>&1 || true
			# A VM that stays needs its cloud-init file to start.
			if qm destroy "$vmid" --purge 1 --destroy-unreferenced-disks 1 >/dev/null 2>&1; then
				if [ -n "${snippet:-}" ]; then rm -f "$snippet"; fi
			else
				say "  Could not remove it; remove it in the web UI (VM $vmid > More > Remove)."
			fi
		fi
		if [ -n "${work:-}" ]; then rm -rf "$work"; fi
		exit "$status"
	}
	trap cleanup EXIT
	trap 'exit 130' INT TERM

	while [ $# -gt 0 ]; do
		local flag=$1 value=""
		case "$flag" in
		--start) start=1 ;;
		--no-start) start=0 ;;
		--yes | -y) yes=1 ;;
		-h | --help)
			cat <<'EOF'
Usage: bash -c "$(curl -fsSL https://bulwarkmail.org/proxmox.sh)" proxmox.sh [flags]

Creates a Bulwark Webmail VM on this Proxmox VE node from the release's
machine image.

  --vmid ID          VM id (default: the next free one)
  --storage NAME     storage for the disk (default: local-lvm, local-zfs or local)
  --bridge NAME      network bridge (default: vmbr0)
  --name NAME        VM name (default: the hostname, or bulwark)
  --hostname NAME    the webmail's hostname (cloud-init)
  --jmap-url URL     your mail server's JMAP URL (cloud-init; needs a storage
                     with the content type "snippets")
  --ssh-key FILE     public key for the user admin (cloud-init)
  --ip ADDRESS       static address with prefix length, like 192.0.2.10/24
                     (cloud-init; default: DHCP)
  --gateway ADDRESS  the gateway, needed with --ip
  --dns ADDRESSES    DNS servers for --ip, separated by spaces (default: the node's)
  --memory MB        default 2048
  --cores N          default 2
  --disk-size SIZE   default 20G
  --version X        release to install (default: the latest)
  --start, --no-start
  --yes              ask nothing, take the defaults
EOF
			exit 0
			;;
		--vmid | --storage | --bridge | --name | --hostname | --jmap-url | --ssh-key | --ip | --gateway | --dns | --memory | --cores | --disk-size | --version)
			[ $# -ge 2 ] || die "$flag needs a value"
			value=$2
			shift
			case "$flag" in
			--vmid) vmid=$value ;;
			--storage) storage=$value ;;
			--bridge) bridge=$value ;;
			--name) name=$value ;;
			--hostname) hostname=$value ;;
			--jmap-url) jmap_url=$value ;;
			--ssh-key) ssh_key=$value ;;
			--ip) ip=$value ;;
			--gateway) gateway=$value ;;
			--dns) dns=$value ;;
			--memory) memory=$value ;;
			--cores) cores=$value ;;
			--disk-size) disk_size=$value ;;
			--version) version=$value ;;
			esac
			;;
		*) die "unknown flag $flag" "Run with --help for the flags." ;;
		esac
		shift
	done

	# --- the node ---------------------------------------------------------
	[ "$(id -u)" = 0 ] || die "run this as root in the Proxmox VE node's shell" "In the web UI: the node > Shell, or ssh root@<node>."
	local tool
	for tool in pveversion qm pvesm pvesh; do
		command -v "$tool" >/dev/null 2>&1 || die "this is not a Proxmox VE node ($tool is missing)" "Run it in the shell of a Proxmox VE node: the node > Shell in the web UI."
	done
	local pv
	pv=$(pveversion)
	if [[ "$pv" =~ pve-manager/([0-9]+)\.([0-9]+) ]]; then
		pve_major=${BASH_REMATCH[1]}
		pve_minor=${BASH_REMATCH[2]}
	else
		die "pveversion says \"$pv\", which this script does not know" "It needs Proxmox VE 7 or newer."
	fi
	if [ "$pve_major" -lt 7 ]; then
		die "Proxmox VE $pve_major.$pve_minor is too old" "Update the node to Proxmox VE 8 or 9."
	fi
	case "$(uname -m)" in
	x86_64) arch=amd64 ;;
	aarch64) arch=arm64 ;;
	*) die "this node is $(uname -m); the image is for amd64 and arm64" ;;
	esac
	command -v curl >/dev/null 2>&1 || die "curl is missing" "apt install curl"
	local node
	node=$(hostname)

	ask() { # ask <question> <default> -> answer
		local q=$1 def=$2 a=""
		if [ "$yes" = 1 ] || [ ! -r /dev/tty ]; then
			printf '%s' "$def"
			return
		fi
		if [ -n "$def" ]; then printf '%s [%s]: ' "$q" "$def" >/dev/tty; else printf '%s: ' "$q" >/dev/tty; fi
		IFS= read -r a </dev/tty || a=""
		printf '%s' "${a:-$def}"
	}

	# --- answers ----------------------------------------------------------
	if [ -z "$vmid" ]; then
		vmid=$(ask "VM id" "$(pvesh get /cluster/nextid)")
	fi
	[[ "$vmid" =~ ^[1-9][0-9]{2,8}$ ]] || die "VM id \"$vmid\" is not a number from 100 up"
	if ! pvesh get /cluster/nextid --vmid "$vmid" >/dev/null 2>&1; then
		die "VM id $vmid is taken" "Pick a free id, or leave --vmid out for the next free one ($(pvesh get /cluster/nextid 2>/dev/null || echo '?'))."
	fi

	local storages
	storages=$(pvesm status --content images 2>/dev/null | awk 'NR > 1 && $3 == "active" { print $1 }')
	[ -n "$storages" ] || die "no active storage on this node takes VM disks" "Add one under Datacenter > Storage with the content type \"Disk image\"."
	if [ -z "$storage" ]; then
		local def="" s
		for s in local-lvm local-zfs local; do
			if printf '%s\n' "$storages" | grep -qx "$s"; then def=$s && break; fi
		done
		[ -n "$def" ] || def=$(printf '%s\n' "$storages" | head -1)
		[ "$yes" = 1 ] || say "Storages for VM disks: $(words "$storages")"
		storage=$(ask "Storage" "$def")
	fi
	printf '%s\n' "$storages" | grep -qx "$storage" ||
		die "storage \"$storage\" does not take VM disks or is not active" "These do: $(words "$storages")"

	local bridges
	bridges=$(pvesh get "/nodes/$node/network" --type any_bridge --output-format json 2>/dev/null |
		grep -o '"iface":"[^"]*"' | cut -d'"' -f4 | sort)
	[ -n "$bridges" ] || die "this node has no network bridge" "Add one under the node > System > Network (Linux Bridge)."
	if [ -z "$bridge" ]; then
		local defb=vmbr0
		printf '%s\n' "$bridges" | grep -qx vmbr0 || defb=$(printf '%s\n' "$bridges" | head -1)
		[ "$yes" = 1 ] || say "Bridges: $(words "$bridges")"
		bridge=$(ask "Bridge" "$defb")
	fi
	printf '%s\n' "$bridges" | grep -qx "$bridge" || die "there is no bridge \"$bridge\" on this node" "These exist: $(words "$bridges")"

	if [ "$yes" != 1 ]; then
		say ""
		say "Optional, for cloud-init. Left empty, the VM's console asks on the first start."
		[ -n "$hostname" ] || hostname=$(ask "Hostname for the webmail (like mail.example.com)" "")
		[ -n "$jmap_url" ] || jmap_url=$(ask "Your mail server's JMAP URL (like https://mail.example.com)" "")
		[ -n "$ssh_key" ] || ssh_key=$(ask "SSH public key file for the user admin" "")
	fi
	hostname=$(printf '%s' "$hostname" | tr '[:upper:]' '[:lower:]')
	if [ -n "$hostname" ] && ! [[ "$hostname" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$ ]]; then
		die "\"$hostname\" is not a hostname like mail.example.com"
	fi
	if [ -n "$jmap_url" ]; then
		case "$jmap_url" in http://* | https://*) ;; *) jmap_url="https://$jmap_url" ;; esac
		[[ "$jmap_url" =~ ^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~%/-]*)?$ ]] ||
			die "\"$jmap_url\" is not a JMAP server URL like https://mail.example.com"
	fi
	local key_line=""
	if [ -n "$ssh_key" ]; then
		if [ -f "$ssh_key" ]; then key_line=$(head -1 "$ssh_key"); else key_line=$ssh_key; fi
		[[ "$key_line" =~ ^(ssh-(ed25519|rsa)|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh.com|sk-ecdsa-sha2-nistp256@openssh.com)\ [A-Za-z0-9+/=]+(\ .*)?$ ]] ||
			die "\"$ssh_key\" is not an SSH public key or a file with one" "Give the .pub file, like --ssh-key ~/.ssh/id_ed25519.pub"
	fi
	local v4='((25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])'
	if [ -n "$ip" ]; then
		[[ "$ip" =~ ^$v4/([1-9]|[12][0-9]|3[0-2])$ ]] || die "--ip is an IPv4 address with its prefix length, like 192.0.2.10/24"
		[ -n "$gateway" ] || die "--ip needs --gateway" "Like --ip 192.0.2.10/24 --gateway 192.0.2.1"
		[[ "$gateway" =~ ^$v4$ ]] || die "--gateway is an IPv4 address, like 192.0.2.1"
		if [ -n "$dns" ] && ! [[ "$dns" =~ ^$v4(\ $v4)*$ ]]; then die "--dns is one or more IPv4 addresses separated by spaces, like \"192.0.2.53 192.0.2.54\""; fi
	elif [ -n "$gateway$dns" ]; then
		die "--gateway and --dns only go with --ip"
	fi
	if ! [[ "$memory" =~ ^[0-9]+$ ]] || [ "$memory" -lt 1024 ]; then die "--memory is megabytes, at least 1024"; fi
	if ! [[ "$cores" =~ ^[1-9][0-9]*$ ]]; then die "--cores is a number"; fi
	if ! [[ "$disk_size" =~ ^[0-9]+G$ ]] || [ "${disk_size%G}" -lt 10 ]; then die "--disk-size is like 20G, at least 10G"; fi
	[ -n "$name" ] || name=${hostname:-bulwark}
	[[ "$name" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "\"$name\" is not a VM name (letters, digits, dots and dashes)"

	# A snippet storage carries the JMAP URL to cloud-init, and the hostname
	# when the VM has another name: cloud-init's own hostname is the VM's name.
	local snippet_storage="" ci_hostname=""
	if [ -n "$hostname" ] && [ "$name" != "$hostname" ]; then ci_hostname=$hostname; fi
	if [ -n "$jmap_url$ci_hostname" ]; then
		snippet_storage=$(pvesm status --content snippets 2>/dev/null | awk 'NR > 1 && $3 == "active" { print $1; exit }')
		if [ -z "$snippet_storage" ]; then
			if [ -n "$jmap_url" ]; then
				say "Note: no storage takes snippets, so the JMAP URL can't go through cloud-init; the VM's console asks for it."
			fi
			if [ -n "$ci_hostname" ]; then
				say "Note: no storage takes snippets, so the hostname can't go through cloud-init next to another VM name; the VM's console asks for it."
				say "      (Without --name the VM is named after the hostname, which passes it.)"
			fi
			say "      (Datacenter > Storage > local > Content: add Snippets, to pass it next time.)"
			jmap_url=""
			ci_hostname=""
		fi
	fi

	# Room for the disk.
	local avail_kib need_kib
	avail_kib=$(pvesm status --storage "$storage" 2>/dev/null | awk 'NR == 2 { print $6 }')
	need_kib=$((${disk_size%G} * 1024 * 1024))
	if [[ "$avail_kib" =~ ^[0-9]+$ ]] && [ "$avail_kib" -lt "$need_kib" ]; then
		die "storage $storage has $((avail_kib / 1024 / 1024)) GB free, the VM's disk needs $disk_size" "Pick another storage (--storage) or a smaller --disk-size."
	fi

	# --- download ---------------------------------------------------------
	# Releases come over HTTPS, also after a redirect; another location may
	# be plain HTTP or a directory.
	local url proto='=https'
	if [ -n "${BULWARK_DOWNLOAD_BASE:-}" ]; then
		url=${BULWARK_DOWNLOAD_BASE%/}
		proto='=https,http,file'
	elif [ -n "$version" ]; then
		url="$base_default/download/$version"
	else
		url="$base_default/latest/download"
	fi
	work=$(mktemp -d "${TMPDIR:-/var/tmp}/bulwark-proxmox-XXXXXX")
	local tmp_free
	tmp_free=$(df -Pk "$work" | awk 'NR == 2 { print $4 }')
	if [ "$tmp_free" -lt $((4 * 1024 * 1024)) ]; then
		die "$(dirname "$work") has $((tmp_free / 1024)) MB free; the download needs about 4 GB" "Free some space there, or run with TMPDIR set to a directory with room."
	fi
	say "Downloading the release's SHA256SUMS from $url"
	curl -fsSL --proto "$proto" --retry 3 -o "$work/SHA256SUMS" "$url/SHA256SUMS" ||
		die "could not download $url/SHA256SUMS" "Check the node's internet access$([ -n "$version" ] && printf ' and that release %s exists' "$version")."
	local asset want
	asset=$(awk -v a="$arch" '$2 ~ "^\\*?bulwark-webmail-[0-9A-Za-z.-]*-" a "\\.qcow2$" { sub(/^\*/, "", $2); print $2; exit }' "$work/SHA256SUMS")
	[ -n "$asset" ] || die "the release has no machine image for $arch" "Releases before the machine images have none; pick a newer one with --version."
	want=$(awk -v f="$asset" '$2 == f || $2 == "*" f { print $1; exit }' "$work/SHA256SUMS")
	say "Downloading $asset"
	curl -fL --proto "$proto" --retry 3 --progress-bar -o "$work/$asset" "$url/$asset" ||
		die "could not download $url/$asset" "Check the node's internet access and run the script again."
	local got
	got=$(sha256sum "$work/$asset" | cut -d' ' -f1)
	[ "$got" = "$want" ] || die "the checksum of $asset does not match SHA256SUMS; the download is broken or was changed" "Nothing was created. Run the script again; if it happens again, report it at https://github.com/bulwarkmail/webmail/issues"
	# SHA256SUMS lies next to the image, so it shows a broken download, not
	# who built the image. The bundle next to it does: the GitHub CLI checks
	# that this release's workflow signed it. A gh that can't (too old, or it
	# doesn't get Sigstore's trust root) fails at the first command, which
	# doesn't depend on the download.
	if ! command -v gh >/dev/null 2>&1 || ! gh attestation trusted-root </dev/null >/dev/null 2>&1; then
		say "Checked $asset against SHA256SUMS only; its signature needs the GitHub CLI (gh)."
	elif ! curl -fsSL --proto "$proto" --retry 3 -o "$work/bundle.json" "$url/$asset.sigstore.json"; then
		[ -n "${BULWARK_DOWNLOAD_BASE:-}" ] || die "could not download $url/$asset.sigstore.json, the signature" "Nothing was created. Run the script again."
		say "Checked $asset against SHA256SUMS only; there is no $asset.sigstore.json at $url."
	else
		local ref='tags/v?[0-9][0-9A-Za-z.-]*'
		[ -z "$version" ] || ref="tags/v?${version//./\\.}"
		[ -z "${BULWARK_DOWNLOAD_BASE:-}" ] || ref='[^ ]+'
		gh attestation verify "$work/$asset" --bundle "$work/bundle.json" --repo bulwarkmail/webmail --deny-self-hosted-runners \
			--cert-identity-regex "^https://github\\.com/bulwarkmail/webmail/\\.github/workflows/images\\.yml@refs/$ref\$" </dev/null >&2 ||
			die "the signature of $asset is not from Bulwark's release workflow; the file was changed" "Nothing was created. Please report it at https://github.com/bulwarkmail/webmail/security"
		say "Checked $asset against SHA256SUMS and its signature."
	fi

	# --- the VM -----------------------------------------------------------
	local create=(qm create "$vmid" --name "$name" --ostype l26 --cores "$cores" --memory "$memory"
		--scsihw virtio-scsi-single --net0 "virtio,bridge=$bridge" --serial0 socket --vga serial0
		--agent enabled=1 --onboot 1 --tags bulwark)
	if [ "$arch" = amd64 ]; then
		create+=(--machine q35 --bios seabios --cpu x86-64-v2-AES)
	else
		create+=(--arch aarch64 --machine virt --bios ovmf --cpu host --efidisk0 "$storage:1,efitype=4m")
	fi
	say "Creating VM $vmid"
	"${create[@]}" >/dev/null || die "qm create failed" "Nothing was created; the message above says why."
	created=1
	local disk_opts="discard=on,ssd=1,iothread=1"
	if [ "$pve_major" -gt 7 ] || [ "$pve_minor" -ge 2 ]; then
		qm set "$vmid" --scsi0 "$storage:0,import-from=$work/$asset,$disk_opts" >/dev/null ||
			die "importing the disk into $storage failed" "VM $vmid is removed again; the message above says why."
	else
		# Before 7.2 there is no import-from: import, then attach.
		local imported volume
		imported=$(qm importdisk "$vmid" "$work/$asset" "$storage") ||
			die "importing the disk into $storage failed" "VM $vmid is removed again; the message above says why."
		volume=$(printf '%s\n' "$imported" | grep -o "'[^']*:[^']*'" | tail -1 | tr -d "'")
		# "Successfully imported disk as 'unused0:local-lvm:vm-123-disk-0'"
		volume=${volume#unused[0-9]:}
		volume=${volume#unused[0-9][0-9]:}
		[ -n "$volume" ] || die "qm importdisk did not name the imported disk"
		qm set "$vmid" --scsi0 "$volume,$disk_opts" >/dev/null || die "attaching the disk failed"
	fi
	qm set "$vmid" --boot order=scsi0 >/dev/null || die "setting the boot disk failed"
	local resize=(qm disk resize)
	[ "$pve_major" -ge 8 ] || resize=(qm resize)
	"${resize[@]}" "$vmid" scsi0 "$disk_size" >/dev/null ||
		die "growing the disk to $disk_size failed" "VM $vmid is removed again; check the storage's free space."

	if [ -n "$hostname$jmap_url$key_line$ip" ]; then
		local ipconfig="ip=dhcp,ip6=auto"
		[ -z "$ip" ] || ipconfig="ip=$ip,gw=$gateway"
		qm set "$vmid" --ide2 "$storage:cloudinit" --ipconfig0 "$ipconfig" --ciuser admin >/dev/null ||
			die "adding the cloud-init drive failed"
		if [ -n "$dns" ]; then
			qm set "$vmid" --nameserver "$dns" >/dev/null || die "setting the DNS servers failed"
		fi
		if [ -n "$key_line" ]; then
			printf '%s\n' "$key_line" >"$work/key.pub"
			qm set "$vmid" --sshkeys "$work/key.pub" >/dev/null || die "setting the SSH key failed"
		fi
		if [ -n "$jmap_url$ci_hostname" ]; then
			local spath answers=""
			[ -z "$jmap_url" ] || answers="\"jmapUrl\": \"$jmap_url\""
			[ -z "$ci_hostname" ] || answers="${answers:+$answers, }\"hostname\": \"$ci_hostname\""
			spath=$(pvesm path "$snippet_storage:snippets/bulwark-$vmid.yaml")
			mkdir -p "$(dirname "$spath")"
			snippet=$spath
			cat >"$spath" <<EOF
#cloud-config
# Written by bulwarkmail.org/proxmox.sh for VM $vmid.
write_files:
  - path: /etc/bulwark/firstboot.json
    permissions: "0644"
    content: |
      {$answers}
EOF
			qm set "$vmid" --cicustom "vendor=$snippet_storage:snippets/bulwark-$vmid.yaml" >/dev/null ||
				die "passing the answers to cloud-init failed"
		fi
	fi

	created=2
	rm -rf "$work"
	work=""
	if [ "$start" = 1 ]; then
		qm start "$vmid" >/dev/null || die "VM $vmid was created but does not start" "Start it in the web UI to see why."
	fi

	say ""
	say "VM $vmid ($name) is ready."
	say "Its console shows the first start: the web UI > VM $vmid > Console, or \`qm terminal $vmid\` (Ctrl+O leaves it)."
	if [ -z "$hostname" ] || [ -z "$jmap_url" ]; then
		say "The console asks for what cloud-init did not get, then installs updates and the webmail."
	else
		say "The first start installs updates and the webmail; then point $hostname at the VM's address."
	fi
	if [ "$start" = 1 ]; then
		local addr=""
		for _ in $(seq 1 30); do
			addr=$(qm guest cmd "$vmid" network-get-interfaces 2>/dev/null |
				grep -o '"ip-address" *: *"[0-9.]*"' | grep -o '[0-9.]*"$' | tr -d '"' |
				grep -v -e '^127\.' -e '^172\.1[7-9]\.' | head -1) || true
			[ -n "$addr" ] && break
			sleep 2
		done
		if [ -n "$addr" ]; then
			say "The VM's address: $addr"
			if [ -n "$hostname" ]; then say "The webmail will be at https://$hostname once that name points at $addr."; fi
		else
			say "The guest agent reported no address within a minute; the console shows it once the VM is up."
		fi
	fi
}

bulwark_proxmox "$@"

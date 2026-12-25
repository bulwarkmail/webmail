#!/usr/bin/env bash
# Converts the built amd64 image into the formats other hypervisors take:
#
#   deploy/image/convert.sh <image.qcow2> <out dir> <version>
#
#   bulwark-webmail-<version>-amd64.ova        VirtualBox 7, VMware ESXi and
#                                              Workstation: streamOptimized
#                                              VMDK on SATA, e1000, 2 vCPU,
#                                              2 GB, BIOS boot, no ISO
#   bulwark-webmail-<version>-amd64.vhdx.zip   Hyper-V generation 2 (UEFI);
#                                              zipped, since the disk is larger
#                                              than a release asset may be
#
# The disk boots with BIOS and with UEFI (Debian's cloud image has both
# boot loaders), so the OVA uses BIOS, which every importer defaults to,
# and Hyper-V uses UEFI, which generation 2 requires. Secure Boot needs the
# "Microsoft UEFI Certificate Authority" template in Hyper-V.
set -euo pipefail

src=${1:?usage: convert.sh <image.qcow2> <out dir> <version>}
out=${2:?usage: convert.sh <image.qcow2> <out dir> <version>}
version=${3:?usage: convert.sh <image.qcow2> <out dir> <version>}
name="bulwark-webmail-$version-amd64"
max_asset=$((2 * 1024 * 1024 * 1024 - 1))

mkdir -p "$out"
tmp=$(mktemp -d "$out/.convert-XXXXXX")
trap 'rm -rf "$tmp"' EXIT

capacity=$(qemu-img info --output=json "$src" | python3 -c 'import json,sys; print(json.load(sys.stdin)["virtual-size"])')

# --- OVA ------------------------------------------------------------------
vmdk="$name-disk1.vmdk"
qemu-img convert -O vmdk -o subformat=streamOptimized,adapter_type=ide "$src" "$tmp/$vmdk"
vmdk_size=$(stat -c %s "$tmp/$vmdk")
cat >"$tmp/$name.ovf" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<Envelope xmlns="http://schemas.dmtf.org/ovf/envelope/1" xmlns:ovf="http://schemas.dmtf.org/ovf/envelope/1" xmlns:rasd="http://schemas.dmtf.org/wbem/wscim/1/cim-schema/2/CIM_ResourceAllocationSettingData" xmlns:vssd="http://schemas.dmtf.org/wbem/wscim/1/cim-schema/2/CIM_VirtualSystemSettingData" xmlns:vmw="http://www.vmware.com/schema/ovf" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <References>
    <File ovf:href="$vmdk" ovf:id="file1" ovf:size="$vmdk_size"/>
  </References>
  <DiskSection>
    <Info>Virtual disk</Info>
    <Disk ovf:capacity="$capacity" ovf:capacityAllocationUnits="byte" ovf:diskId="vmdisk1" ovf:fileRef="file1" ovf:format="http://www.vmware.com/interfaces/specifications/vmdk.html#streamOptimized"/>
  </DiskSection>
  <NetworkSection>
    <Info>Logical network</Info>
    <Network ovf:name="VM Network">
      <Description>The network the webmail is reached on</Description>
    </Network>
  </NetworkSection>
  <VirtualSystem ovf:id="$name">
    <Info>Bulwark Webmail $version</Info>
    <Name>Bulwark Webmail $version</Name>
    <AnnotationSection>
      <Info>Description</Info>
      <Annotation>Bulwark Webmail $version on Debian 13. The console asks for the hostname, the network and the JMAP server on the first start. https://bulwarkmail.org/docs</Annotation>
    </AnnotationSection>
    <OperatingSystemSection ovf:id="96" vmw:osType="debian11_64Guest">
      <Info>Guest operating system</Info>
      <Description>Debian GNU/Linux 13 (64-bit)</Description>
    </OperatingSystemSection>
    <VirtualHardwareSection>
      <Info>2 vCPU, 2 GB memory, one SATA disk, one e1000 network adapter</Info>
      <System>
        <vssd:ElementName>Virtual Hardware Family</vssd:ElementName>
        <vssd:InstanceID>0</vssd:InstanceID>
        <vssd:VirtualSystemIdentifier>$name</vssd:VirtualSystemIdentifier>
        <vssd:VirtualSystemType>vmx-14</vssd:VirtualSystemType>
      </System>
      <Item>
        <rasd:AllocationUnits>hertz * 10^6</rasd:AllocationUnits>
        <rasd:Description>Number of virtual CPUs</rasd:Description>
        <rasd:ElementName>2 virtual CPUs</rasd:ElementName>
        <rasd:InstanceID>1</rasd:InstanceID>
        <rasd:ResourceType>3</rasd:ResourceType>
        <rasd:VirtualQuantity>2</rasd:VirtualQuantity>
      </Item>
      <Item>
        <rasd:AllocationUnits>byte * 2^20</rasd:AllocationUnits>
        <rasd:Description>Memory size</rasd:Description>
        <rasd:ElementName>2048 MB of memory</rasd:ElementName>
        <rasd:InstanceID>2</rasd:InstanceID>
        <rasd:ResourceType>4</rasd:ResourceType>
        <rasd:VirtualQuantity>2048</rasd:VirtualQuantity>
      </Item>
      <Item>
        <rasd:Address>0</rasd:Address>
        <rasd:Description>SATA controller</rasd:Description>
        <rasd:ElementName>SATA controller 0</rasd:ElementName>
        <rasd:InstanceID>3</rasd:InstanceID>
        <rasd:ResourceSubType>vmware.sata.ahci</rasd:ResourceSubType>
        <rasd:ResourceType>20</rasd:ResourceType>
      </Item>
      <Item>
        <rasd:AddressOnParent>0</rasd:AddressOnParent>
        <rasd:ElementName>Hard disk 1</rasd:ElementName>
        <rasd:HostResource>ovf:/disk/vmdisk1</rasd:HostResource>
        <rasd:InstanceID>4</rasd:InstanceID>
        <rasd:Parent>3</rasd:Parent>
        <rasd:ResourceType>17</rasd:ResourceType>
      </Item>
      <Item>
        <rasd:AutomaticAllocation>true</rasd:AutomaticAllocation>
        <rasd:Connection>VM Network</rasd:Connection>
        <rasd:Description>E1000 ethernet adapter on "VM Network"</rasd:Description>
        <rasd:ElementName>Network adapter 1</rasd:ElementName>
        <rasd:InstanceID>5</rasd:InstanceID>
        <rasd:ResourceSubType>E1000</rasd:ResourceSubType>
        <rasd:ResourceType>10</rasd:ResourceType>
      </Item>
    </VirtualHardwareSection>
  </VirtualSystem>
</Envelope>
EOF
(cd "$tmp" && for f in "$name.ovf" "$vmdk"; do printf 'SHA256(%s)= %s\n' "$f" "$(sha256sum "$f" | cut -d' ' -f1)"; done >"$name.mf")
# The descriptor comes first in an OVA, the manifest next.
(cd "$tmp" && tar --format=ustar --owner=0 --group=0 --mode=0644 -cf "$name.ova" "$name.ovf" "$name.mf" "$vmdk")
mv "$tmp/$name.ova" "$out/$name.ova"

# --- VHDX -----------------------------------------------------------------
qemu-img convert -O vhdx -o subformat=dynamic "$src" "$tmp/$name.vhdx"
(cd "$tmp" && TZ=UTC touch -t 202601010000 "$name.vhdx" && zip -q -9 -X "$name.vhdx.zip" "$name.vhdx")
mv "$tmp/$name.vhdx.zip" "$out/$name.vhdx.zip"

for f in "$out/$name.ova" "$out/$name.vhdx.zip"; do
	size=$(stat -c %s "$f")
	if [ "$size" -gt "$max_asset" ]; then
		echo "convert.sh: $(basename "$f") is $size bytes, more than a release asset may be" >&2
		exit 1
	fi
	printf '%s\t%s\n' "$size" "$(basename "$f")"
done

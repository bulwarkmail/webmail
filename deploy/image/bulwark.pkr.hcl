# The Bulwark Webmail machine image: Debian 13's official genericcloud
# image with Docker, Caddy, unattended-upgrades, ufw, the QEMU guest agent,
# the bulwark binary and this release's webmail image, sealed so that every
# machine made from it gets its own host keys and machine-id and nobody can
# log in until the admin sets a key or password. deploy/image/build.sh runs
# this and converts the result; it passes every variable.
#
# The build machine logs in through a NoCloud seed with a throwaway key and
# the user packer; `bulwark image seal` removes both before the machine
# powers off.

packer {
  required_plugins {
    qemu = {
      version = "= 1.1.8"
      source  = "github.com/hashicorp/qemu"
    }
  }
}

variable "arch" {
  type        = string
  description = "amd64 or arm64"
  validation {
    condition     = contains(["amd64", "arm64"], var.arch)
    error_message = "The arch is amd64 or arm64."
  }
}

variable "version" {
  type        = string
  description = "The release (1.24.0): the image's name."
}

variable "webmail" {
  type        = string
  description = "The webmail release the image carries (1.24.0)."
}

variable "binary" {
  type        = string
  description = "Path of the bulwark binary for the arch."
}

variable "base_image" {
  type        = string
  description = "Path of Debian 13's genericcloud qcow2 for the arch, checked by build.sh."
}

variable "base_sha512" {
  type        = string
  description = "The base image's SHA-512 from Debian's SHA512SUMS."
}

variable "output_dir" {
  type = string
}

variable "ssh_public_key" {
  type      = string
  sensitive = true
}

variable "ssh_private_key_file" {
  type = string
}

variable "accelerator" {
  type        = string
  default     = "kvm"
  description = "kvm, or tcg where the build machine has no KVM."
}

variable "disk_size" {
  type        = string
  default     = "6G"
  description = "The image's disk; machines grow it to their own disk's size on the first boot."
}

variable "efi_code" {
  type    = string
  default = "/usr/share/AAVMF/AAVMF_CODE.fd"
}

variable "efi_vars" {
  type    = string
  default = "/usr/share/AAVMF/AAVMF_VARS.fd"
}

locals {
  name      = "bulwark-webmail-${var.version}-${var.arch}"
  arm64     = var.arch == "arm64"
  user_data = <<-EOF
    #cloud-config
    users:
      - name: packer
        sudo: ALL=(ALL) NOPASSWD:ALL
        shell: /bin/bash
        lock_passwd: true
        ssh_authorized_keys:
          - ${var.ssh_public_key}
    package_update: false
    package_upgrade: false
    EOF
}

source "qemu" "bulwark" {
  iso_url          = var.base_image
  iso_checksum     = "sha512:${var.base_sha512}"
  disk_image       = true
  use_backing_file = false
  format           = "qcow2"
  disk_size        = var.disk_size
  disk_interface   = "virtio"
  # Freed blocks go back to the host, so the sealed image is small.
  disk_discard       = "unmap"
  disk_detect_zeroes = "unmap"
  skip_compaction    = false
  disk_compression   = true
  net_device         = "virtio-net"
  accelerator        = var.accelerator
  cpus               = 2
  memory             = 2048
  headless           = true

  qemu_binary  = local.arm64 ? "qemu-system-aarch64" : "qemu-system-x86_64"
  machine_type = local.arm64 ? "virt" : "q35"
  # arm64 boots UEFI only; amd64 builds with SeaBIOS, the image boots both.
  efi_boot          = local.arm64
  efi_firmware_code = local.arm64 ? var.efi_code : null
  efi_firmware_vars = local.arm64 ? var.efi_vars : null
  # The build's console goes next to the output, for when it hangs.
  qemuargs = [
    ["-cpu", var.accelerator == "kvm" ? "host" : "max"],
    ["-serial", "file:${var.output_dir}-console.log"],
  ]

  cd_content = {
    "user-data" = local.user_data
    "meta-data" = "instance-id: bulwark-image-build\nlocal-hostname: bulwark-build\n"
  }
  cd_label = "cidata"

  communicator         = "ssh"
  ssh_username         = "packer"
  ssh_private_key_file = var.ssh_private_key_file
  ssh_timeout          = "30m"
  # The seal removes the user packer and its key, then powers off.
  shutdown_command = "sudo /usr/local/bin/bulwark image seal --poweroff"
  shutdown_timeout = "30m"

  output_directory = var.output_dir
  vm_name          = "${local.name}.qcow2"
}

build {
  sources = ["source.qemu.bulwark"]

  provisioner "file" {
    source      = var.binary
    destination = "/tmp/bulwark"
  }

  provisioner "shell" {
    inline = [
      "sudo cloud-init status --wait >/dev/null || true",
      "sudo install -m 0755 /tmp/bulwark /usr/local/bin/bulwark",
      "rm -f /tmp/bulwark",
      "sudo /usr/local/bin/bulwark image prepare --version ${var.webmail}",
    ]
  }

  # On amd64 prepare swaps the cloud kernel for Debian's generic one (the
  # cloud kernel has no e1000 for VirtualBox and VMware); the build boots it
  # once, and prepare checks again on it.
  provisioner "shell" {
    inline            = ["sudo systemctl reboot"]
    expect_disconnect = true
    skip_clean        = true
  }

  provisioner "shell" {
    pause_before = "15s"
    inline = [
      "uname -r",
      "sudo /usr/local/bin/bulwark image prepare --version ${var.webmail}",
    ]
  }
}

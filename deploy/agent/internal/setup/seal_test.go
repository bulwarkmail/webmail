package setup

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A tree the way the image build leaves it before the seal.
func builtTree(t *testing.T) string {
	root := t.TempDir()
	writeTree(t, root, map[string]string{
		"etc/ssh/ssh_host_ed25519_key":                           "key",
		"etc/ssh/ssh_host_ed25519_key.pub":                       "pub",
		"etc/machine-id":                                         "0123456789abcdef0123456789abcdef\n",
		"var/lib/dbus/machine-id":                                "0123456789abcdef0123456789abcdef\n",
		"var/lib/systemd/random-seed":                            "seed",
		"var/lib/docker/engine-id":                               "id",
		"etc/passwd":                                             "root:x:0:0:root:/root:/bin/bash\npacker:x:1000:1000::/home/packer:/bin/bash\n",
		"etc/shadow":                                             "root:$6$abc$def:20000::::::\npacker:!:20000::::::\nnobody::20000::::::\n",
		"etc/sudoers.d/90-cloud-init-users":                      "packer ALL=(ALL) NOPASSWD:ALL\n",
		"etc/netplan/50-cloud-init.yaml":                         "network: {}\n",
		"var/lib/cloud/instance/user-data.txt":                   "#cloud-config\n",
		"var/lib/cloud/instances/packer/obj.pkl":                 "x",
		"root/.ssh/authorized_keys":                              "ssh-ed25519 AAAA\n",
		"var/lib/apt/lists/deb.debian.org_InRelease":             "x",
		"var/lib/apt/lists/lock":                                 "",
		"var/log/journal/abc/system.journal":                     "x",
		"var/log/dpkg.log":                                       "installed\n",
		"var/log/syslog.1":                                       "old\n",
		"etc/ufw/ufw.conf":                                       "# ufw\nENABLED=no\nLOGLEVEL=low\n",
		"etc/default/ufw":                                        "IPV6=yes\nDEFAULT_INPUT_POLICY=\"ACCEPT\"\n",
		"etc/bulwark/image.json":                                 "{}",
		"etc/bulwark/setup.json":                                 "{}",
		"var/lib/bulwark/state.json":                             "{}",
		"etc/systemd/system/multi-user.target.wants/ssh.service": "",
		"etc/systemd/system/sockets.target.wants/ssh.socket":     "",
		"etc/systemd/system/multi-user.target.wants/bulwark-firstboot.service": "",
		"tmp/packer-shell":                        "x",
		"boot/vmlinuz-6.12.122+deb13-cloud-amd64": "x",
	})
	return root
}

func TestSealChecklist(t *testing.T) {
	root := builtTree(t)
	before := strings.Join(CheckSealed(root), "\n")
	for _, want := range []string{
		"SSH host keys", "/etc/machine-id is not empty", "var/lib/dbus/machine-id", "engine-id", "root has a usable password",
		"nobody has a usable password", "user packer", "90-cloud-init-users", "50-cloud-init.yaml", "var/lib/cloud/instance",
		"root/.ssh", "ssh.service is not masked", "ssh.service is enabled", "ssh.socket is enabled", "apt lists",
		"the journal", "dpkg.log is not empty", "ufw is not enabled", "/etc/bulwark/setup.json", "DHCP fallback", "the cloud kernel is left",
	} {
		if !strings.Contains(before, want) {
			t.Errorf("the checklist misses %q:\n%s", want, before)
		}
	}
	if err := sealFiles(root); err != nil {
		t.Fatal(err)
	}
	// Removing users and kernels takes userdel and apt; everything else is
	// file work.
	os.Remove(filepath.Join(root, "boot/vmlinuz-6.12.122+deb13-cloud-amd64"))
	after := CheckSealed(root)
	if len(after) != 1 || !strings.Contains(after[0], "user packer") {
		t.Fatalf("after the seal:\n%s", strings.Join(after, "\n"))
	}
	shadow, _ := os.ReadFile(filepath.Join(root, "etc/shadow"))
	if !strings.Contains(string(shadow), "root:!$6$abc$def:") || !strings.Contains(string(shadow), "nobody:!*:") {
		t.Fatalf("%s", shadow)
	}
	if b, _ := os.ReadFile(filepath.Join(root, "var/log/dpkg.log")); len(b) != 0 {
		t.Fatal("dpkg.log kept its content")
	}
	if _, err := os.Stat(filepath.Join(root, "var/log/syslog.1")); err == nil {
		t.Fatal("a rotated log is left")
	}
	if _, err := os.Stat(filepath.Join(root, "var/lib/apt/lists/lock")); err != nil {
		t.Fatal("apt's lock file went too")
	}
	if v, _ := confValue(filepath.Join(root, "etc/default/ufw"), "DEFAULT_INPUT_POLICY"); v != "DROP" {
		t.Fatalf("ufw policy %q", v)
	}
	// Sealing twice is fine.
	if err := sealFiles(root); err != nil {
		t.Fatal(err)
	}
}

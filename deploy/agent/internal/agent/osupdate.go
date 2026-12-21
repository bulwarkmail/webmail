package agent

import (
	"errors"
	"os"
	"path/filepath"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
)

// AptConf is /etc/apt/apt.conf.d/52bulwark while OS updates are on:
// unattended-upgrades installs security updates daily, also from the
// Docker and Caddy repositories, and never reboots by itself; the agent
// reboots inside the maintenance window when osReboot is on.
const AptConf = `// Written by the Bulwark agent while OS updates are on. Turning them off
// (bulwark set os-updates off) removes this file.
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
Unattended-Upgrade::Origins-Pattern {
	"origin=Debian,codename=${distro_codename}-security,label=Debian-Security";
	"origin=Ubuntu,archive=${distro_codename}-security,label=Ubuntu";
	"origin=Docker,label=Docker CE";
	"origin=cloudsmith/caddy/stable";
};
Unattended-Upgrade::Automatic-Reboot "false";
`

// ApplyOSUpdates writes or removes the apt configuration.
func ApplyOSUpdates(p layout.Paths, on bool) error {
	path := p.AptConf()
	if !on {
		err := os.Remove(path)
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	if b, err := os.ReadFile(path); err == nil && string(b) == AptConf {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return control.WriteFileAtomic(path, []byte(AptConf), 0o644)
}

// RebootRequired reports whether a package asked for a reboot.
func RebootRequired(p layout.Paths) bool {
	_, err := os.Stat(p.RebootRequired())
	return err == nil
}

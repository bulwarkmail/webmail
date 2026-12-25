package setup

import (
	"bufio"
	"bytes"
	"fmt"
	"strings"
)

// OS is what /etc/os-release says about the machine.
type OS struct {
	ID        string // debian, ubuntu
	VersionID string // 12, 24.04
	Codename  string // bookworm, noble
	Pretty    string
}

// ParseOSRelease reads an os-release file.
func ParseOSRelease(b []byte) OS {
	vals := map[string]string{}
	sc := bufio.NewScanner(bytes.NewReader(b))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		v = strings.TrimSpace(v)
		if len(v) >= 2 && (v[0] == '"' || v[0] == '\'') && v[len(v)-1] == v[0] {
			v = v[1 : len(v)-1]
		}
		vals[strings.TrimSpace(k)] = v
	}
	o := OS{ID: vals["ID"], VersionID: vals["VERSION_ID"], Pretty: vals["PRETTY_NAME"]}
	o.Codename = vals["VERSION_CODENAME"]
	if o.Codename == "" {
		o.Codename = vals["UBUNTU_CODENAME"]
	}
	if o.Pretty == "" {
		o.Pretty = strings.TrimSpace(vals["NAME"] + " " + vals["VERSION_ID"])
	}
	return o
}

// supported maps distribution and version to the codename Docker's and
// the distribution's repositories use.
var supported = map[string]map[string]string{
	"debian": {"12": "bookworm", "13": "trixie"},
	"ubuntu": {"22.04": "jammy", "24.04": "noble"},
}

// SupportedText names what the installer runs on, for error messages.
const SupportedText = "Debian 12 or 13, or Ubuntu 22.04 or 24.04, on amd64 or arm64"

// Check returns an error that names the supported systems when o or arch
// is not one of them. It fills in a missing codename.
func (o *OS) Check(arch string) error {
	name := o.Pretty
	if name == "" {
		name = "an unknown system (no /etc/os-release)"
	}
	versions, ok := supported[o.ID]
	if !ok {
		return fmt.Errorf("this machine runs %s. Bulwark's installer needs %s", name, SupportedText)
	}
	code, ok := versions[o.VersionID]
	if !ok {
		return fmt.Errorf("this machine runs %s. Bulwark's installer needs %s", name, SupportedText)
	}
	if o.Codename == "" {
		o.Codename = code
	}
	if arch != "amd64" && arch != "arm64" {
		return fmt.Errorf("this machine is %s. Bulwark's installer needs %s", arch, SupportedText)
	}
	return nil
}

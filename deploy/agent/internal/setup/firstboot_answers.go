package setup

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/proxy"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/semver"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/settings"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/strictjson"
)

// FirstbootConfig is /etc/bulwark/firstboot.json, the first boot's
// answers. cloud-init writes it with write_files; hostname and network
// come from cloud-init's own keys, so only jmapUrl is needed there.
//
//	{
//	  "jmapUrl": "https://mail.example.com",  your mail server's JMAP URL
//	  "mailServer": "stalwart",              or "other": a server with IMAP, no jmapUrl then
//	  "hostname": "webmail.example.com",      only when cloud-init's fqdn is another name
//	  "proxy": "caddy",                       or "local": behind your own proxy (setup --no-caddy)
//	  "trustedProxies": ["10.0.0.5"],         your proxy on another machine, with "local" (setup --trusted-proxy)
//	  "email": "admin@example.com",           Let's Encrypt contact (optional)
//	  "channel": "stable",                    stable, beta or off
//	  "version": "1.24.0",                    install this webmail instead of the image's
//	  "skipDnsCheck": false,                  don't check that the hostname points here
//	  "updateWait": 600                       seconds to wait for the internet before
//	                                          starting without updates
//	}
type FirstbootConfig struct {
	JMAPURL        string   `json:"jmapUrl,omitempty"`
	MailServer     string   `json:"mailServer,omitempty"`
	Hostname       string   `json:"hostname,omitempty"`
	Proxy          string   `json:"proxy,omitempty"`
	TrustedProxies []string `json:"trustedProxies,omitempty"`
	Email          string   `json:"email,omitempty"`
	Channel        string   `json:"channel,omitempty"`
	Version        string   `json:"version,omitempty"`
	SkipDNSCheck   bool     `json:"skipDnsCheck,omitempty"`
	UpdateWait     *int     `json:"updateWait,omitempty"`
}

// DefaultUpdateWait is how long the first boot waits for the internet to
// install updates before it starts the image's webmail as it is.
const DefaultUpdateWait = 10 * time.Minute

// ParseFirstbootConfig reads firstboot.json strictly and checks every
// value with setup's own checks and messages.
func ParseFirstbootConfig(b []byte) (FirstbootConfig, error) {
	var c FirstbootConfig
	if err := strictjson.Unmarshal(b, &c); err != nil {
		return c, fmt.Errorf("firstboot.json: %w", err)
	}
	var problems []error
	if c.JMAPURL != "" {
		u, err := NormalizeJMAPURL(c.JMAPURL)
		if err != nil {
			problems = append(problems, fmt.Errorf("jmapUrl: %w", err))
		}
		c.JMAPURL = u
	}
	if c.MailServer != "" {
		if err := CheckMailServer(c.MailServer); err != nil {
			problems = append(problems, fmt.Errorf("mailServer %w", err))
		} else if c.MailServer == MailServerOther && c.JMAPURL != "" {
			problems = append(problems, errors.New("jmapUrl is for Stalwart; leave it out with mailServer other"))
		}
	}
	if c.Hostname != "" {
		c.Hostname = strings.TrimSuffix(strings.ToLower(strings.TrimSpace(c.Hostname)), ".")
		if err := CheckHostname(c.Hostname); err != nil {
			problems = append(problems, fmt.Errorf("hostname: %w", err))
		}
	}
	switch c.Proxy {
	case "", layout.ProxyCaddy, layout.ProxyLocal:
	default:
		problems = append(problems, fmt.Errorf("proxy is caddy or local, not %q", c.Proxy))
	}
	if len(c.TrustedProxies) > 0 {
		t, err := ParseTrustedProxies(c.TrustedProxies)
		if err != nil {
			problems = append(problems, fmt.Errorf("trustedProxies: %w", err))
		} else if c.Proxy != layout.ProxyLocal {
			problems = append(problems, errors.New(`trustedProxies needs "proxy": "local"`))
		}
		c.TrustedProxies = t
	}
	if c.Email != "" && !proxy.ValidEmail(c.Email) {
		problems = append(problems, fmt.Errorf("email %q is not an email address", c.Email))
	}
	switch c.Channel {
	case "", settings.ChannelStable, settings.ChannelBeta, settings.ChannelOff:
	default:
		problems = append(problems, errors.New("channel is stable, beta or off"))
	}
	if c.Version != "" && !semver.Valid(c.Version) {
		problems = append(problems, fmt.Errorf("version %q is not a release version like 1.24.0", c.Version))
	}
	if c.UpdateWait != nil && (*c.UpdateWait < 0 || *c.UpdateWait > 24*3600) {
		problems = append(problems, errors.New("updateWait is seconds between 0 and 86400"))
	}
	if len(problems) > 0 {
		return c, fmt.Errorf("firstboot.json: %w", errors.Join(problems...))
	}
	return c, nil
}

// CloudInitInfo is what cloud-init did on this boot.
type CloudInitInfo struct {
	// Active: a datasource (a NoCloud seed, Proxmox's cloud-init drive, a
	// cloud) answered, so hostname and network are cloud-init's.
	Active bool
	// Hostname is the fqdn, or the hostname, cloud-init was given.
	Hostname string
}

// ReadCloudInit looks at cloud-init's run directory below root. A
// datasource that answered makes cloud-init active: cloud-id names it from
// the init stage on (the first boot runs before cloud-init's final stage
// writes result.json); "none" does not count.
func ReadCloudInit(root string) CloudInitInfo {
	var ci CloudInitInfo
	j := func(p string) string { return filepath.Join(root, p) }
	var res struct {
		V1 struct {
			Datasource *string `json:"datasource"`
		} `json:"v1"`
	}
	if b, err := os.ReadFile(j("run/cloud-init/result.json")); err == nil && json.Unmarshal(b, &res) == nil && res.V1.Datasource != nil {
		ds := *res.V1.Datasource
		ci.Active = ds != "" && !strings.HasPrefix(ds, "DataSourceNone")
	}
	if b, err := os.ReadFile(j("run/cloud-init/cloud-id")); err == nil {
		id := strings.TrimSpace(string(b))
		ci.Active = id != "" && id != "none"
	}
	if _, err := os.Stat(j("run/cloud-init/disabled")); err == nil {
		ci.Active = false
	}
	var inst struct {
		V1 struct {
			LocalHostname string `json:"local_hostname"`
		} `json:"v1"`
	}
	if b, err := os.ReadFile(j("run/cloud-init/instance-data.json")); err == nil && json.Unmarshal(b, &inst) == nil {
		ci.Hostname = inst.V1.LocalHostname
	}
	var cc struct {
		Hostname string `json:"hostname"`
		FQDN     string `json:"fqdn"`
	}
	if b, err := os.ReadFile(j("run/cloud-init/combined-cloud-config.json")); err == nil && json.Unmarshal(b, &cc) == nil {
		switch {
		case cc.FQDN != "":
			ci.Hostname = cc.FQDN
		case strings.Contains(cc.Hostname, "."):
			ci.Hostname = cc.Hostname
		case cc.Hostname != "" && !strings.Contains(ci.Hostname, "."):
			ci.Hostname = cc.Hostname
		}
	}
	ci.Hostname = strings.TrimSuffix(strings.ToLower(strings.TrimSpace(ci.Hostname)), ".")
	return ci
}

// FirstbootAnswers are the answers the first boot runs setup with.
type FirstbootAnswers struct {
	Hostname       string     `json:"hostname,omitempty"`
	JMAPURL        string     `json:"jmapUrl"`
	MailServer     string     `json:"mailServer,omitempty"`
	Proxy          string     `json:"proxy"`
	TrustedProxies []string   `json:"trustedProxies,omitempty"`
	Email          string     `json:"email,omitempty"`
	Channel        string     `json:"channel,omitempty"`
	Version        string     `json:"version,omitempty"`
	SkipDNS        bool       `json:"skipDnsCheck,omitempty"`
	UpdateWait     int        `json:"updateWait"`
	Network        *StaticNet `json:"network,omitempty"`
	// Source says where the answers came from: "cloud-init", "file",
	// "console", or a mix joined with "+".
	Source string `json:"source"`
}

// Missing are the answers the console has to ask for.
type Missing struct {
	Hostname bool
	JMAPURL  bool
	// Network: cloud-init did not configure it, so the console offers
	// static addresses.
	Network bool
}

// Any reports whether the console has anything to ask.
func (m Missing) Any() bool { return m.Hostname || m.JMAPURL }

// MergeAnswers combines firstboot.json (cfg, nil when there is none) and
// cloud-init, and says what the console still has to ask.
func MergeAnswers(cfg *FirstbootConfig, ci CloudInitInfo) (FirstbootAnswers, Missing) {
	a := FirstbootAnswers{Proxy: layout.ProxyCaddy, UpdateWait: int(DefaultUpdateWait / time.Second)}
	var src []string
	if cfg != nil {
		src = append(src, "file")
		a.JMAPURL, a.Hostname, a.Email, a.Channel, a.Version, a.SkipDNS = cfg.JMAPURL, cfg.Hostname, cfg.Email, cfg.Channel, cfg.Version, cfg.SkipDNSCheck
		a.MailServer = cfg.MailServer
		if cfg.Proxy != "" {
			a.Proxy = cfg.Proxy
		}
		a.TrustedProxies = cfg.TrustedProxies
		if cfg.UpdateWait != nil {
			a.UpdateWait = *cfg.UpdateWait
		}
	}
	if a.Hostname == "" && ci.Active && CheckHostname(ci.Hostname) == nil {
		a.Hostname = ci.Hostname
		src = append(src, "cloud-init")
	}
	var m Missing
	m.Hostname = a.Hostname == "" && a.Proxy == layout.ProxyCaddy
	m.JMAPURL = a.JMAPURL == "" && a.MailServer != MailServerOther
	m.Network = !ci.Active && m.Any()
	if m.Any() {
		src = append(src, "console")
	}
	a.Source = strings.Join(src, "+")
	return a, m
}

// StaticNet is a static address the console set.
type StaticNet struct {
	Interface string   `json:"interface"`
	Address   string   `json:"address"` // 192.0.2.10/24
	Gateway   string   `json:"gateway"`
	DNS       []string `json:"dns"`
}

var ifaceRe = regexp.MustCompile(`^[a-zA-Z0-9_.:-]{1,15}$`)

// ParseStaticNet checks the console's answers for a static address and
// explains what is wrong.
func ParseStaticNet(iface, address, gateway, dns string) (*StaticNet, error) {
	if !ifaceRe.MatchString(iface) {
		return nil, fmt.Errorf("%q is not a network interface", iface)
	}
	pfx, err := netip.ParsePrefix(strings.TrimSpace(address))
	if err != nil {
		return nil, fmt.Errorf("%q is not an address with prefix length like 192.0.2.10/24", address)
	}
	if pfx.Bits() == 0 {
		return nil, fmt.Errorf("%q has no usable prefix length", address)
	}
	if pfx.Addr() == pfx.Masked().Addr() && pfx.Bits() < 31 && pfx.Addr().Is4() {
		return nil, fmt.Errorf("%s is the network's own address, not one for this machine", pfx.Addr())
	}
	gw, err := netip.ParseAddr(strings.TrimSpace(gateway))
	if err != nil {
		return nil, fmt.Errorf("%q is not a gateway address like 192.0.2.1", gateway)
	}
	if gw.Is4() != pfx.Addr().Is4() {
		return nil, fmt.Errorf("the gateway %s is not the same IP version as %s", gw, pfx.Addr())
	}
	if !pfx.Masked().Contains(gw) && !(gw.Is6() && gw.IsLinkLocalUnicast()) {
		return nil, fmt.Errorf("the gateway %s is not in %s", gw, pfx.Masked())
	}
	if gw == pfx.Addr() {
		return nil, fmt.Errorf("the gateway can't be this machine's own address")
	}
	n := &StaticNet{Interface: iface, Address: pfx.String(), Gateway: gw.String()}
	for _, d := range strings.FieldsFunc(dns, func(r rune) bool { return r == ' ' || r == ',' }) {
		a, err := netip.ParseAddr(d)
		if err != nil {
			return nil, fmt.Errorf("%q is not a DNS server address like 192.0.2.53", d)
		}
		n.DNS = append(n.DNS, a.String())
	}
	if len(n.DNS) == 0 {
		return nil, errors.New("give at least one DNS server, like 192.0.2.53")
	}
	return n, nil
}

// NetworkdFile is the systemd-networkd configuration for n. It sorts
// before the image's DHCP fallback.
func (n *StaticNet) NetworkdFile() string {
	var b strings.Builder
	b.WriteString("# Written by bulwark firstboot from the console's answers.\n")
	fmt.Fprintf(&b, "[Match]\nName=%s\n\n[Network]\nAddress=%s\nGateway=%s\n", n.Interface, n.Address, n.Gateway)
	for _, d := range n.DNS {
		fmt.Fprintf(&b, "DNS=%s\n", d)
	}
	return b.String()
}

// StaticNetFile is where NetworkdFile goes.
const StaticNetFile = "/etc/systemd/network/10-bulwark.network"

// SSHAccess reports whether an account below root can log in over SSH: a
// usable password hash, or an authorized key, for root or a regular user.
// The first boot starts sshd only then.
func SSHAccess(root string) bool {
	j := func(p string) string { return filepath.Join(root, p) }
	users := loginUsers(j("etc/passwd"))
	names := map[string]bool{"root": true}
	homes := []string{j("root")}
	for _, u := range users {
		names[u.name] = true
		homes = append(homes, filepath.Join(root, u.home))
	}
	if b, err := os.ReadFile(j("etc/shadow")); err == nil {
		for _, l := range strings.Split(string(b), "\n") {
			f := strings.Split(l, ":")
			if len(f) >= 2 && names[f[0]] && f[1] != "" && !strings.HasPrefix(f[1], "!") && !strings.HasPrefix(f[1], "*") {
				return true
			}
		}
	}
	for _, h := range homes {
		if b, err := os.ReadFile(filepath.Join(h, ".ssh/authorized_keys")); err == nil {
			for _, l := range strings.Split(string(b), "\n") {
				if l = strings.TrimSpace(l); l != "" && !strings.HasPrefix(l, "#") {
					return true
				}
			}
		}
	}
	return false
}

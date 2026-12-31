package setup

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"net/netip"
	"net/url"
	"strings"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/proxy"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/semver"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/settings"
)

// UsageError is a mistake on the command line (exit status 2).
type UsageError struct{ Msg string }

func (u UsageError) Error() string { return u.Msg }

// Options are setup's flags.
type Options struct {
	Hostname   string
	JMAPURL    string
	MailServer string
	NoCaddy    bool
	Caddy      bool
	// TrustedProxies are the addresses of the admin's proxy when it runs on
	// another machine; empty with the flag set means none.
	TrustedProxies []string
	Yes            bool
	Email          string
	Channel        string
	SkipDNS        bool
	SkipFirewall   bool
	JSON           bool
	Version        string
	// Set records which flags were given.
	Set map[string]bool

	// Set by the first boot of a machine image, not by flags.
	// Baked is the webmail image the machine image carries; setup runs it
	// from the local store when it installs that version.
	Baked *layout.Baked
	// SSHOff keeps SSH closed in the firewall: sshd stays off until the
	// admin sets a key or password.
	SSHOff bool
}

const SetupUsage = `Usage: bulwark setup [flags]

Installs Bulwark Webmail on this machine, or repairs and upgrades an
install. Asks for the hostname and the mail server; the flags answer for
unattended runs.

  --hostname NAME     the name the webmail is served on (webmail.example.com)
  --mail-server KIND  stalwart (default), or other: a server that speaks
                      IMAP. Setup then installs the mail proxy next to the
                      webmail; its settings follow in the browser
  --jmap-url URL      Stalwart's JMAP URL (https://mail.example.com)
  --no-caddy          this machine is behind your own proxy: the webmail
                      answers on http://127.0.0.1:3000, no certificates,
                      no public ports
  --trusted-proxy ADDRESS
                      your proxy runs on another machine: port 3000 also
                      answers to this IP address or network (10.0.0.0/24),
                      and to no other. Repeat it for several; the flags
                      replace the earlier ones, "none" removes them. Only
                      with --no-caddy. The proxy talks plain HTTP to this
                      machine, so use a private network or a VPN
  --caddy             let Caddy serve the hostname with a certificate,
                      also on an install that runs behind your own proxy
                      (with --hostname); 127.0.0.1:3000 keeps answering
  --email ADDRESS     contact address for Let's Encrypt (optional)
  --channel CHANNEL   update channel: stable (default), beta or off
  --version X         install webmail X instead of this installer's version
  --skip-dns-check    don't check that the hostname points at this machine
  --skip-firewall     leave the firewall alone
  --yes               don't ask before taking over an existing install
  --json              print the result as JSON
`

const UninstallUsage = `Usage: bulwark uninstall [--purge-data] [--yes] [--json]

Removes the agent, its units, the containers of the webmail and the mail
proxy, the Caddy
configuration and the firewall rules setup added. Docker, Caddy and the
data volumes stay. --purge-data removes the data volumes, the backups,
/etc/bulwark and the stopped container setup took over too.
`

// ParseSetup parses setup's arguments.
func ParseSetup(args []string) (Options, error) {
	o := Options{Set: map[string]bool{}}
	withValue := map[string]*string{
		"--hostname": &o.Hostname, "--jmap-url": &o.JMAPURL, "--email": &o.Email,
		"--channel": &o.Channel, "--version": &o.Version, "--mail-server": &o.MailServer,
	}
	bools := map[string]*bool{
		"--no-caddy": &o.NoCaddy, "--caddy": &o.Caddy, "--yes": &o.Yes, "-y": &o.Yes, "--skip-dns-check": &o.SkipDNS,
		"--skip-firewall": &o.SkipFirewall, "--json": &o.JSON,
	}
	var trusted []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "-h" || a == "--help" {
			return o, UsageError{SetupUsage}
		}
		name, val, has := strings.Cut(a, "=")
		p, ok := withValue[name]
		if name == "--trusted-proxy" {
			trusted = append(trusted, "")
			p, ok = &trusted[len(trusted)-1], true
		}
		if ok {
			if !has {
				if i+1 >= len(args) || strings.HasPrefix(args[i+1], "--") {
					return o, UsageError{name + " needs a value"}
				}
				i++
				val = args[i]
			}
			*p = strings.TrimSpace(val)
			o.Set[name] = true
			continue
		}
		if p, ok := bools[name]; ok && !has {
			*p = true
			if name == "-y" {
				name = "--yes"
			}
			o.Set[name] = true
			continue
		}
		return o, UsageError{fmt.Sprintf("setup does not take %q; run `bulwark setup --help`", a)}
	}
	if o.Caddy && o.NoCaddy {
		return o, UsageError{"--caddy and --no-caddy exclude each other"}
	}
	if o.Set["--mail-server"] {
		if err := CheckMailServer(o.MailServer); err != nil {
			return o, UsageError{"--mail-server " + err.Error()}
		}
		if o.MailServer == MailServerOther && o.Set["--jmap-url"] {
			return o, UsageError{"--jmap-url is for Stalwart; with --mail-server other the settings follow in the browser"}
		}
	}
	if o.Set["--trusted-proxy"] && !(len(trusted) == 1 && trusted[0] == "none") {
		var err error
		if o.TrustedProxies, err = ParseTrustedProxies(trusted); err != nil {
			return o, UsageError{"--trusted-proxy: " + err.Error()}
		}
	}
	if o.Set["--hostname"] {
		o.Hostname = strings.TrimSuffix(strings.ToLower(o.Hostname), ".")
		if err := CheckHostname(o.Hostname); err != nil {
			return o, UsageError{err.Error()}
		}
	}
	if o.Set["--jmap-url"] {
		u, err := NormalizeJMAPURL(o.JMAPURL)
		if err != nil {
			return o, UsageError{err.Error()}
		}
		o.JMAPURL = u
	}
	if o.Set["--email"] && !proxy.ValidEmail(o.Email) {
		return o, UsageError{fmt.Sprintf("--email %q is not an email address", o.Email)}
	}
	if o.Set["--channel"] {
		switch o.Channel {
		case settings.ChannelStable, settings.ChannelBeta, settings.ChannelOff:
		default:
			return o, UsageError{"--channel is stable, beta or off"}
		}
	}
	if o.Set["--version"] && !semver.Valid(o.Version) {
		return o, UsageError{fmt.Sprintf("--version %q is not a release version like 1.24.0", o.Version)}
	}
	return o, nil
}

// UninstallOptions are uninstall's flags.
type UninstallOptions struct {
	Purge bool
	Yes   bool
	JSON  bool
}

// ParseUninstall parses uninstall's arguments.
func ParseUninstall(args []string) (UninstallOptions, error) {
	var o UninstallOptions
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "-h" || a == "--help":
			return o, UsageError{UninstallUsage}
		case a == "--purge-data":
			o.Purge = true
		case a == "--yes" || a == "-y":
			o.Yes = true
		case a == "--json":
			o.JSON = true
		default:
			return o, UsageError{fmt.Sprintf("uninstall does not take %q; run `bulwark uninstall --help`", a)}
		}
	}
	return o, nil
}

// Kinds of mail server.
const (
	MailServerStalwart = "stalwart"
	MailServerOther    = "other"
)

// CheckMailServer explains what a kind of mail server can be.
func CheckMailServer(s string) error {
	if s != MailServerStalwart && s != MailServerOther {
		return fmt.Errorf("is stalwart or other, not %q", s)
	}
	return nil
}

// AskMailServer asks which mail server there is.
func AskMailServer(ask Asker) (string, error) {
	for tries := 0; tries < 5; tries++ {
		v, err := ask.Ask("Which mail server do you have? 1: Stalwart, 2: another one with IMAP (Dovecot, mailcow, a hosting provider)", "1")
		if err != nil {
			return "", err
		}
		switch strings.ToLower(strings.TrimSpace(v)) {
		case "1", MailServerStalwart:
			return MailServerStalwart, nil
		case "2", MailServerOther:
			return MailServerOther, nil
		}
		fmt.Fprintln(askOut(ask), "Answer 1 or 2.")
	}
	return "", UsageError{"no valid answer; pass --mail-server instead"}
}

// CheckHostname explains what is wrong with a hostname.
func CheckHostname(h string) error {
	switch {
	case h == "":
		return errors.New("the hostname is empty")
	case strings.Contains(h, "://") || strings.Contains(h, "/"):
		return fmt.Errorf("%q is a URL; give the hostname alone, like webmail.example.com", h)
	case !layout.ValidHostname(h):
		return fmt.Errorf("%q is not a hostname like webmail.example.com", h)
	case !strings.Contains(h, "."):
		return fmt.Errorf("%q needs a domain, like webmail.example.com", h)
	}
	return nil
}

// ParseTrustedProxies checks the addresses and networks of proxies on
// other machines and returns each once, in the form Caddy and ufw take.
func ParseTrustedProxies(list []string) ([]string, error) {
	var out []string
	for _, s := range list {
		s = strings.TrimSpace(s)
		pfx, err := netip.ParsePrefix(s)
		if err != nil {
			a, err := netip.ParseAddr(s)
			if err != nil || a.Zone() != "" {
				return nil, fmt.Errorf("%q is not an IP address or network like 10.0.0.5 or 10.0.0.0/24", s)
			}
			a = a.Unmap()
			pfx = netip.PrefixFrom(a, a.BitLen())
		}
		a := pfx.Addr()
		switch {
		case a.Is4In6():
			return nil, fmt.Errorf("write the network %s as an IPv4 network", s)
		case pfx.Bits() == 0:
			return nil, fmt.Errorf("%s is every address, so anyone could forge the client's address; give your proxy's", s)
		case pfx.Bits() < 8 || a.Is6() && pfx.Bits() < 16:
			return nil, fmt.Errorf("%s is too large a network to trust, any machine in it could forge the client's address; give your proxy's address or its own network", s)
		case pfx != pfx.Masked():
			return nil, fmt.Errorf("%s names one address and a whole network; write %s for the address or %s for the network", s, a, pfx.Masked())
		case a.IsLoopback():
			return nil, fmt.Errorf("%s is this machine itself, which is always let in", s)
		case a.IsUnspecified() || a.IsMulticast():
			return nil, fmt.Errorf("%s is not the address of a machine", s)
		}
		if pfx.IsSingleIP() {
			out = addUnique(out, a.String())
		} else {
			out = addUnique(out, pfx.String())
		}
	}
	return out, nil
}

// NormalizeJMAPURL checks a JMAP server URL and drops a trailing slash
// and a pasted /.well-known/jmap.
func NormalizeJMAPURL(s string) (string, error) {
	s = strings.TrimSpace(s)
	if s != "" && !strings.Contains(s, "://") {
		s = "https://" + s
	}
	u, err := url.Parse(s)
	if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", fmt.Errorf("%q is not a JMAP server URL like https://mail.example.com", s)
	}
	u.Path = strings.TrimSuffix(strings.TrimSuffix(u.Path, "/"), "/.well-known/jmap")
	u.Path = strings.TrimSuffix(u.Path, "/")
	u.RawPath = ""
	return u.String(), nil
}

// Asker asks the admin a question on a terminal.
type Asker interface {
	Ask(question, def string) (string, error)
}

// LineAsker reads answers line by line (from the terminal, /dev/tty when
// stdin is the pipe of `curl | sh`).
type LineAsker struct {
	In  *bufio.Reader
	Out io.Writer
}

func (l *LineAsker) Ask(question, def string) (string, error) {
	if def != "" {
		fmt.Fprintf(l.Out, "%s [%s]: ", question, def)
	} else {
		fmt.Fprintf(l.Out, "%s: ", question)
	}
	line, err := l.In.ReadString('\n')
	if err != nil && (line == "" || !errors.Is(err, io.EOF)) {
		return "", fmt.Errorf("no answer: %w", err)
	}
	line = strings.TrimSpace(line)
	if line == "" {
		return def, nil
	}
	return line, nil
}

// Answers are what setup needs to know, from flags, a previous run or the
// admin.
type Answers struct {
	Hostname string
	JMAPURL  string
	NoCaddy  bool
	// MailProxy: the mail server speaks IMAP.
	MailProxy bool
	// TrustedProxies stay on record with --caddy, for a move back.
	TrustedProxies []string
}

// Need says which answers setup still needs: hostname unless the proxy
// is local, the JMAP URL unless an adopted install brings its own.
type Need struct {
	Hostname bool
	JMAPURL  bool
}

// Resolve fills in the missing answers, asking when it can. prev holds a
// previous run's answers (or what an adopted install brings). With no
// asker and something missing it fails and names the flags to pass.
func Resolve(o Options, prev Answers, need Need, ask Asker) (Answers, error) {
	a := Answers{Hostname: prev.Hostname, JMAPURL: prev.JMAPURL, NoCaddy: prev.NoCaddy, MailProxy: prev.MailProxy, TrustedProxies: prev.TrustedProxies}
	if o.Set["--no-caddy"] {
		a.NoCaddy = true
	}
	if o.Set["--caddy"] {
		a.NoCaddy = false
	}
	if o.Set["--trusted-proxy"] {
		if !a.NoCaddy {
			return a, UsageError{"--trusted-proxy is for an install behind your own proxy; pass --no-caddy too"}
		}
		a.TrustedProxies = o.TrustedProxies
	}
	if o.Set["--hostname"] {
		a.Hostname = o.Hostname
	}
	if o.Set["--jmap-url"] {
		a.JMAPURL = o.JMAPURL
	}
	switch {
	case o.Set["--mail-server"] && o.MailServer == MailServerOther:
		a.MailProxy = true
	case o.Set["--mail-server"] && a.MailProxy:
		return a, UsageError{"this install has the mail proxy. To use Stalwart instead, enter its address in the admin dashboard; the proxy can stay"}
	case !o.Set["--mail-server"] && need.JMAPURL && a.JMAPURL == "" && !a.MailProxy && ask != nil:
		kind, err := AskMailServer(ask)
		if err != nil {
			return a, err
		}
		a.MailProxy = kind == MailServerOther
	}
	if a.MailProxy {
		need.JMAPURL = false
	}
	var missing []string
	if need.Hostname && a.Hostname == "" && !a.NoCaddy {
		missing = append(missing, "--hostname")
	}
	if need.JMAPURL && a.JMAPURL == "" {
		missing = append(missing, "--jmap-url")
	}
	if len(missing) == 0 {
		return a, nil
	}
	if ask == nil {
		hint := ""
		if need.JMAPURL {
			hint = "; for a mail server with IMAP pass --mail-server other instead of --jmap-url"
		}
		return a, UsageError{fmt.Sprintf("no terminal to ask on; pass %s (missing: %s)%s",
			strings.Join(needFlags(need, a.NoCaddy), " and "), strings.Join(missing, ", "), hint)}
	}
	for _, m := range missing {
		for tries := 0; ; tries++ {
			if tries == 5 {
				return a, UsageError{"no valid answer; pass " + m + " instead"}
			}
			switch m {
			case "--hostname":
				v, err := ask.Ask("Hostname for the webmail (like webmail.example.com)", "")
				if err != nil {
					return a, err
				}
				v = strings.TrimSuffix(strings.ToLower(v), ".")
				if err := CheckHostname(v); err != nil {
					fmt.Fprintln(askOut(ask), err)
					continue
				}
				a.Hostname = v
			case "--jmap-url":
				v, err := ask.Ask("Your mail server's JMAP URL (like https://mail.example.com)", "")
				if err != nil {
					return a, err
				}
				u, err := NormalizeJMAPURL(v)
				if err != nil {
					fmt.Fprintln(askOut(ask), err)
					continue
				}
				a.JMAPURL = u
			}
			break
		}
	}
	return a, nil
}

func needFlags(need Need, noCaddy bool) []string {
	var f []string
	if need.Hostname && !noCaddy {
		f = append(f, "--hostname")
	}
	if need.JMAPURL {
		f = append(f, "--jmap-url")
	}
	return f
}

func askOut(a Asker) io.Writer {
	if l, ok := a.(*LineAsker); ok {
		return l.Out
	}
	return io.Discard
}

// Confirm asks a yes/no question; the default is no.
func Confirm(ask Asker, question string) (bool, error) {
	v, err := ask.Ask(question+" (yes/no)", "no")
	if err != nil {
		return false, err
	}
	v = strings.ToLower(strings.TrimSpace(v))
	return v == "y" || v == "yes", nil
}

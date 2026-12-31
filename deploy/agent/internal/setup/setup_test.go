package setup

import (
	"bufio"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/state"
)

func TestParseOSRelease(t *testing.T) {
	cases := []struct {
		name, file, arch string
		ok               bool
		code             string
	}{
		{"debian 12", "PRETTY_NAME=\"Debian GNU/Linux 12 (bookworm)\"\nNAME=\"Debian GNU/Linux\"\nVERSION_ID=\"12\"\nVERSION_CODENAME=bookworm\nID=debian\n", "amd64", true, "bookworm"},
		{"debian 13", "PRETTY_NAME=\"Debian GNU/Linux 13 (trixie)\"\nVERSION_ID=\"13\"\nVERSION_CODENAME=trixie\nID=debian\n", "arm64", true, "trixie"},
		{"ubuntu 22.04", "NAME=\"Ubuntu\"\nVERSION_ID=\"22.04\"\nID=ubuntu\nID_LIKE=debian\nUBUNTU_CODENAME=jammy\n", "amd64", true, "jammy"},
		{"ubuntu 24.04", "PRETTY_NAME=\"Ubuntu 24.04.1 LTS\"\nVERSION_ID=\"24.04\"\nVERSION_CODENAME=noble\nID=ubuntu\n", "arm64", true, "noble"},
		{"ubuntu 20.04", "PRETTY_NAME=\"Ubuntu 20.04.6 LTS\"\nVERSION_ID=\"20.04\"\nID=ubuntu\n", "amd64", false, ""},
		{"debian testing", "PRETTY_NAME=\"Debian GNU/Linux forky/sid\"\nID=debian\n", "amd64", false, ""},
		{"fedora", "NAME='Fedora Linux'\nVERSION_ID=40\nID=fedora\n", "amd64", false, ""},
		{"armhf", "VERSION_ID=\"12\"\nID=debian\n", "arm", false, ""},
		{"empty", "", "amd64", false, ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			o := ParseOSRelease([]byte(c.file))
			err := o.Check(c.arch)
			if (err == nil) != c.ok {
				t.Fatalf("Check = %v, want ok %v", err, c.ok)
			}
			if err != nil && !strings.Contains(err.Error(), SupportedText) {
				t.Fatalf("error does not name what is supported: %v", err)
			}
			if c.ok && o.Codename != c.code {
				t.Fatalf("codename %q, want %q", o.Codename, c.code)
			}
		})
	}
	o := ParseOSRelease([]byte("PRETTY_NAME=\"Fedora Linux 40\"\nID=fedora\nVERSION_ID=40\n"))
	if err := o.Check("amd64"); err == nil || !strings.Contains(err.Error(), "Fedora Linux 40") {
		t.Fatalf("error does not name the system: %v", err)
	}
}

func TestParseSetupFlags(t *testing.T) {
	o, err := ParseSetup([]string{"--hostname", "Mail.Example.com.", "--jmap-url=mail.example.com/.well-known/jmap/", "--no-caddy", "-y", "--channel", "beta"})
	if err != nil {
		t.Fatal(err)
	}
	if o.Hostname != "mail.example.com" || o.JMAPURL != "https://mail.example.com" || !o.NoCaddy || !o.Yes || o.Channel != "beta" {
		t.Fatalf("got %+v", o)
	}
	for _, bad := range [][]string{
		{"--hostname"},
		{"--hostname", "--yes"},
		{"--hostname", "https://mail.example.com"},
		{"--hostname", "localhost"},
		{"--jmap-url", "ftp://x"},
		{"--jmap-url", "https://user:pw@mail.example.com"},
		{"--email", "not an address"},
		{"--email", "a@b.com\n}"},
		{"--channel", "nightly"},
		{"--version", "latest"},
		{"--frobnicate"},
		{"--yes=1"},
		{"--no-caddy", "--trusted-proxy"},
		{"--no-caddy", "--trusted-proxy", "proxy.example.com"},
		{"--no-caddy", "--trusted-proxy", "10.0.0.5", "--trusted-proxy", "none"},
	} {
		if _, err := ParseSetup(bad); err == nil {
			t.Errorf("%q: no error", bad)
		} else if !errors.As(err, new(UsageError)) {
			t.Errorf("%q: %v is not a usage error", bad, err)
		}
	}
}

func TestParseTrustedProxies(t *testing.T) {
	got, err := ParseTrustedProxies([]string{"10.0.0.5", " 10.0.0.5/32", "::ffff:10.0.0.5", "192.168.7.0/24", "10.0.0.0/8", "2001:DB8::5", "fd00::/64"})
	if err != nil || strings.Join(got, " ") != "10.0.0.5 192.168.7.0/24 10.0.0.0/8 2001:db8::5 fd00::/64" {
		t.Fatalf("got %q, %v", got, err)
	}
	for in, want := range map[string]string{
		"":                    "is not an IP address or network",
		"10.0.0.5\n}":         "is not an IP address or network",
		"fe80::1%eth0":        "is not an IP address or network",
		"0.0.0.0/0":           "every address",
		"::/0":                "every address",
		"0.0.0.0/1":           "too large a network",
		"2000::/3":            "too large a network",
		"10.0.0.5/24":         "write 10.0.0.5 for the address or 10.0.0.0/24 for the network",
		"127.0.0.1":           "this machine itself",
		"0.0.0.0":             "is not the address of a machine",
		"::ffff:10.0.0.0/120": "as an IPv4 network",
	} {
		if _, err := ParseTrustedProxies([]string{in}); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: %v, want %q", in, err, want)
		}
	}
}

func TestResolveTrustedProxies(t *testing.T) {
	remote := Answers{NoCaddy: true, TrustedProxies: []string{"10.0.0.5"}}
	for _, c := range []struct {
		args []string
		prev Answers
		want string
	}{
		{[]string{"--no-caddy", "--trusted-proxy", "10.0.0.5", "--trusted-proxy=10.0.0.6"}, Answers{}, "10.0.0.5 10.0.0.6"},
		{nil, remote, "10.0.0.5"},
		{[]string{"--trusted-proxy", "10.0.0.6"}, remote, "10.0.0.6"},
		{[]string{"--trusted-proxy", "none"}, remote, ""},
		{[]string{"--caddy", "--hostname", "mail.example.com"}, remote, "10.0.0.5"},
	} {
		o, err := ParseSetup(c.args)
		if err != nil {
			t.Fatalf("%q: %v", c.args, err)
		}
		a, err := Resolve(o, c.prev, Need{Hostname: true}, nil)
		if err != nil || strings.Join(a.TrustedProxies, " ") != c.want {
			t.Errorf("%q: got %q, %v, want %q", c.args, a.TrustedProxies, err, c.want)
		}
	}
	o, err := ParseSetup([]string{"--hostname", "mail.example.com", "--trusted-proxy", "10.0.0.5"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Resolve(o, Answers{}, Need{Hostname: true}, nil); err == nil || !strings.Contains(err.Error(), "--no-caddy") {
		t.Fatalf("--trusted-proxy with Caddy in front: %v", err)
	}
}

func TestTakeoverAsksForRemoteProxy(t *testing.T) {
	flags := func(args ...string) Options {
		o, err := ParseSetup(args)
		if err != nil {
			t.Fatal(err)
		}
		return o
	}
	for _, c := range []struct {
		name    string
		opts    Options
		ip      string
		noCaddy bool
		answers []string
		asked   int
		want    string
	}{
		{"on another machine", flags(), "0.0.0.0", true, []string{"10.0.0.5, 10.0.0.6", "yes"}, 2, "10.0.0.5 10.0.0.6"},
		{"on this machine", flags(), "", true, []string{"", "yes"}, 2, ""},
		{"a bad answer is asked again", flags(), "0.0.0.0", true, []string{"proxy", "10.0.0.5", "yes"}, 3, "10.0.0.5"},
		{"published to this machine only", flags(), "127.0.0.1", true, []string{"yes"}, 1, ""},
		{"Caddy serves the hostname", flags(), "0.0.0.0", false, []string{"yes"}, 1, ""},
		{"--trusted-proxy none", flags("--trusted-proxy", "none"), "0.0.0.0", true, []string{"yes"}, 1, ""},
		{"--yes", flags("--yes"), "0.0.0.0", true, nil, 0, ""},
	} {
		ask := &fakeAsker{answers: c.answers}
		r := &run{o: &out{w: io.Discard}, opts: c.opts, ask: ask, answers: Answers{NoCaddy: c.noCaddy},
			adopt: &Adoption{Container: "webmail", PublishedIP: c.ip, PublishedPort: "3000"}}
		if err := r.confirmAdoption(); err != nil {
			t.Errorf("%s: %v", c.name, err)
		}
		if got := strings.Join(r.answers.TrustedProxies, " "); got != c.want || len(ask.asked) != c.asked {
			t.Errorf("%s: got %q after %d questions, want %q after %d", c.name, got, len(ask.asked), c.want, c.asked)
		}
	}
}

func TestProxyRules(t *testing.T) {
	rules := ProxyRules([]string{"10.0.0.5", "fd00::/64"})
	if strings.Join(rules, "|") != "from 10.0.0.5 to any port 3000 proto tcp|from fd00::/64 to any port 3000 proto tcp" {
		t.Fatalf("got %q", rules)
	}
	if !closedByUninstall(rules[0]) || !closedByUninstall("443/tcp") || closedByUninstall("22/tcp") {
		t.Fatal("uninstall has to close the proxy's rule and keep SSH's")
	}
}

type fakeAsker struct {
	answers []string
	asked   []string
}

func (f *fakeAsker) Ask(q, def string) (string, error) {
	f.asked = append(f.asked, q)
	if len(f.answers) == 0 {
		return "", errors.New("no more answers")
	}
	a := f.answers[0]
	f.answers = f.answers[1:]
	if a == "" {
		return def, nil
	}
	return a, nil
}

func TestResolveAnswers(t *testing.T) {
	flags := func(args ...string) Options {
		o, err := ParseSetup(args)
		if err != nil {
			t.Fatal(err)
		}
		return o
	}
	fresh := Need{Hostname: true, JMAPURL: true}

	// Unattended without the flags: names the missing ones.
	_, err := Resolve(flags("--hostname", "mail.example.com"), Answers{}, fresh, nil)
	if err == nil || !strings.Contains(err.Error(), "missing: --jmap-url") || !strings.Contains(err.Error(), "--hostname and --jmap-url") {
		t.Fatalf("got %v", err)
	}
	// --no-caddy needs no hostname.
	a, err := Resolve(flags("--no-caddy", "--jmap-url", "https://j.example.com"), Answers{}, fresh, nil)
	if err != nil || !a.NoCaddy || a.Hostname != "" {
		t.Fatalf("got %+v, %v", a, err)
	}
	// A previous run's answers are kept; a flag replaces one.
	prev := Answers{Hostname: "old.example.com", JMAPURL: "https://j.example.com"}
	a, err = Resolve(flags("--hostname", "new.example.com"), prev, Need{Hostname: true}, nil)
	if err != nil || a.Hostname != "new.example.com" || a.JMAPURL != "https://j.example.com" {
		t.Fatalf("got %+v, %v", a, err)
	}
	// --caddy moves an install behind the admin's proxy to Caddy; it needs
	// a hostname, from the flag or the earlier run.
	local := Answers{JMAPURL: "https://j.example.com", NoCaddy: true}
	a, err = Resolve(flags("--caddy", "--hostname", "mail.example.com"), local, Need{Hostname: true}, nil)
	if err != nil || a.NoCaddy || a.Hostname != "mail.example.com" {
		t.Fatalf("got %+v, %v", a, err)
	}
	if _, err := Resolve(flags("--caddy"), local, Need{Hostname: true}, nil); err == nil || !strings.Contains(err.Error(), "missing: --hostname") {
		t.Fatalf("--caddy without a hostname: %v", err)
	}
	if a, err := Resolve(flags("--hostname", "mail.example.com"), local, Need{Hostname: true}, nil); err != nil || !a.NoCaddy {
		t.Fatalf("--hostname alone must keep the mode: %+v, %v", a, err)
	}
	if _, err := ParseSetup([]string{"--caddy", "--no-caddy"}); err == nil {
		t.Fatal("--caddy with --no-caddy accepted")
	}
	// Prompts: a bad answer is asked again.
	ask := &fakeAsker{answers: []string{"", "https://mail.example.com", "mail.example.com", "jmap.example.com"}}
	a, err = Resolve(flags(), Answers{}, fresh, ask)
	if err != nil || a.Hostname != "mail.example.com" || a.JMAPURL != "https://jmap.example.com" {
		t.Fatalf("got %+v, %v", a, err)
	}
	if len(ask.asked) != 4 {
		t.Fatalf("asked %d times: %q", len(ask.asked), ask.asked)
	}
	// Only what is missing is asked.
	ask = &fakeAsker{answers: []string{"1", "https://jmap.example.com"}}
	if _, err := Resolve(flags("--hostname", "mail.example.com"), Answers{}, fresh, ask); err != nil || len(ask.asked) != 2 {
		t.Fatalf("asked %q, %v", ask.asked, err)
	}
	if _, err := Resolve(flags("--hostname", "mail.example.com", "--jmap-url", "https://j.example.com"), Answers{}, fresh, &fakeAsker{}); err != nil {
		t.Fatalf("asked with every answer given: %v", err)
	}
}

func TestLineAsker(t *testing.T) {
	var out strings.Builder
	l := &LineAsker{In: bufio.NewReader(strings.NewReader("\n  yes  \n")), Out: &out}
	if v, _ := l.Ask("Channel", "stable"); v != "stable" {
		t.Fatalf("default: %q", v)
	}
	if ok, _ := Confirm(l, "Take it over?"); !ok {
		t.Fatal("yes not taken")
	}
	if _, err := l.Ask("More", ""); err == nil {
		t.Fatal("EOF without an answer must fail")
	}
}

func TestMergeDaemonJSON(t *testing.T) {
	out, changed, err := MergeDaemonJSON(nil)
	if err != nil || !changed || strings.TrimSpace(string(out)) != "{\n  \"live-restore\": true\n}" {
		t.Fatalf("empty: %q %v %v", out, changed, err)
	}
	in := []byte(`{"log-driver":"json-file","log-opts":{"max-size":"10m"},"registry-mirrors":["https://m.example.com"]}`)
	out, changed, err = MergeDaemonJSON(in)
	if err != nil || !changed {
		t.Fatal(changed, err)
	}
	var m map[string]any
	if err := json.Unmarshal(out, &m); err != nil {
		t.Fatal(err)
	}
	if m["live-restore"] != true || m["log-driver"] != "json-file" || m["log-opts"].(map[string]any)["max-size"] != "10m" || len(m["registry-mirrors"].([]any)) != 1 {
		t.Fatalf("keys lost: %s", out)
	}
	// Idempotent: the merged file needs no change.
	if again, changed, _ := MergeDaemonJSON(out); changed || string(again) != string(out) {
		t.Fatalf("second merge changed it")
	}
	// An explicit false is turned on.
	if out, changed, _ := MergeDaemonJSON([]byte(`{"live-restore": false}`)); !changed || !strings.Contains(string(out), `"live-restore": true`) {
		t.Fatalf("false not changed: %s", out)
	}
	if _, _, err := MergeDaemonJSON([]byte(`{"a":`)); err == nil || !strings.Contains(err.Error(), "not valid JSON") {
		t.Fatalf("broken file: %v", err)
	}
}

func TestCompareDNS(t *testing.T) {
	ip := netip.MustParseAddr
	local := []netip.Addr{ip("203.0.113.5"), ip("2001:db8::5"), ip("10.0.0.5")}
	if err := CompareDNS([]netip.Addr{ip("203.0.113.5")}, local).Error("mail.example.com"); err != nil {
		t.Fatal(err)
	}
	if err := CompareDNS([]netip.Addr{ip("203.0.113.5"), ip("2001:db8::5")}, local).Error("mail.example.com"); err != nil {
		t.Fatal(err)
	}
	// An IPv4-mapped answer counts as the address.
	if err := CompareDNS([]netip.Addr{ip("::ffff:203.0.113.5")}, local).Error("mail.example.com"); err != nil {
		t.Fatal(err)
	}
	// A right A record with a stale AAAA fails: Let's Encrypt tries IPv6.
	err := CompareDNS([]netip.Addr{ip("203.0.113.5"), ip("2001:db8::99")}, local).Error("mail.example.com")
	if err == nil || !strings.Contains(err.Error(), "points at 203.0.113.5, 2001:db8::99") || !strings.Contains(err.Error(), "this machine's addresses are 203.0.113.5, 2001:db8::5, 10.0.0.5") {
		t.Fatalf("got %v", err)
	}
	err = CompareDNS(nil, local).Error("mail.example.com")
	if err == nil || !strings.Contains(err.Error(), "no A or AAAA record") || !strings.Contains(err.Error(), "--skip-dns-check") {
		t.Fatalf("got %v", err)
	}
}

func TestParseSSAndConflicts(t *testing.T) {
	out := `LISTEN 0      511          0.0.0.0:80        0.0.0.0:*    users:(("nginx",pid=812,fd=6),("nginx",pid=811,fd=6))
LISTEN 0      511             [::]:80           [::]:*    users:(("nginx",pid=812,fd=7))
LISTEN 0      4096       127.0.0.1:3000      0.0.0.0:*    users:(("caddy",pid=900,fd=9))
LISTEN 0      4096       127.0.0.1:3001      0.0.0.0:*    users:(("docker-proxy",pid=950,fd=4))
LISTEN 0      128          0.0.0.0:2222      0.0.0.0:*    users:(("sshd",pid=600,fd=3))
LISTEN 0      4096               *:443             *:*    users:(("apache2",pid=700,fd=4))`
	ls := ParseSS(out)
	if len(ls) != 6 || ls[0].Process != "nginx" || ls[0].PID != 812 || ls[5].Port != 443 {
		t.Fatalf("got %+v", ls)
	}
	c := PortConflicts(ls, []int{80, 443, 3000, 3001, 3002}, map[string]bool{"caddy": true, "docker-proxy": true})
	// nginx holds 80 on IPv4 and IPv6: named once.
	if len(c) != 2 || c[0].Port != 80 || c[1].Process != "apache2" {
		t.Fatalf("got %+v", c)
	}
	msg := PortError(c, false).Error()
	if !strings.Contains(msg, "port 80 is in use by nginx (pid 812)") || !strings.Contains(msg, "--no-caddy") {
		t.Fatalf("got %s", msg)
	}
	if p := SSHPorts("port 2222\nport 22\naddressfamily any\n", ls, "198.51.100.1 50000 203.0.113.5 2222"); len(p) != 4 {
		t.Fatalf("ssh ports %v", p)
	}
	if got := FirewallPorts([]int{2222, 22, 2222}, false); strings.Join(got, " ") != "22/tcp 2222/tcp 80/tcp 443/tcp" {
		t.Fatalf("got %v", got)
	}
	if got := FirewallPorts(nil, true); strings.Join(got, " ") != "22/tcp" {
		t.Fatalf("no ssh port found must still allow 22: %v", got)
	}
}

func TestForeignFirewall(t *testing.T) {
	dockerAndUFW := `table ip filter {
	chain INPUT {
		type filter hook input priority filter; policy drop;
		counter packets 0 bytes 0 jump ufw-before-input
	}
	chain ufw-before-input {
		iif "lo" counter accept
	}
	chain DOCKER {
	}
}
table ip nat {
	chain DOCKER {
		iifname "docker0" counter return
	}
}`
	if r := ForeignFirewall(false, dockerAndUFW, nil); r != "" {
		t.Fatalf("ufw and docker flagged: %s", r)
	}
	debianDefault := `table inet filter {
	chain input {
		type filter hook input priority filter; policy accept;
	}
	chain forward {
		type filter hook forward priority filter; policy accept;
	}
}`
	if r := ForeignFirewall(false, debianDefault, nil); r != "" {
		t.Fatalf("empty default table flagged: %s", r)
	}
	hoster := debianDefault + `
table inet hoster_fw {
	chain input {
		type filter hook input priority filter; policy drop;
		tcp dport 22 accept
		ct state established,related accept
	}
}`
	if r := ForeignFirewall(false, hoster, nil); !strings.Contains(r, "inet hoster_fw") {
		t.Fatalf("got %q", r)
	}
	if r := ForeignFirewall(true, "", nil); r != "firewalld is active" {
		t.Fatalf("got %q", r)
	}

	// Legacy iptables rules don't show in nft's ruleset.
	ufwDocker := `*filter
:INPUT DROP [0:0]
:FORWARD DROP [0:0]
:OUTPUT ACCEPT [0:0]
:DOCKER - [0:0]
:ufw-before-input - [0:0]
:f2b-sshd - [0:0]
-A INPUT -p tcp -m multiport --dports 22 -j f2b-sshd
-A INPUT -j ufw-before-input
-A FORWARD -i docker0 ! -o docker0 -j ACCEPT
-A f2b-sshd -j RETURN
COMMIT
*nat
:POSTROUTING ACCEPT [0:0]
-A POSTROUTING -s 172.17.0.0/16 ! -o docker0 -j MASQUERADE
-A POSTROUTING -o eth0 -j MASQUERADE
COMMIT
`
	if r := ForeignFirewall(false, "", []IptablesDump{{"iptables-legacy-save", ufwDocker}}); r != "" {
		t.Fatalf("ufw, Docker, fail2ban and NAT flagged: %s", r)
	}
	// ufw's IPv6 chains are ufw6-*, also with its DROP policy.
	ufw6 := "*filter\n:INPUT DROP [0:0]\n:FORWARD DROP [0:0]\n:OUTPUT ACCEPT [0:0]\n:ufw6-before-input - [0:0]\n-A INPUT -j ufw6-before-input\nCOMMIT\n"
	if r := ForeignFirewall(false, "", []IptablesDump{{"ip6tables-nft-save", ufw6}}); r != "" {
		t.Fatalf("ufw's IPv6 rules flagged: %s", r)
	}
	hosterRules := "*filter\n:INPUT ACCEPT [0:0]\n-A INPUT -i lo -j ACCEPT\n-A INPUT -p tcp --dport 22 -j ACCEPT\n-A INPUT -j HOSTER-DROP\nCOMMIT\n"
	hosterPolicy := "*filter\n:INPUT DROP [0:0]\n:FORWARD ACCEPT [0:0]\nCOMMIT\n"
	for name, dump := range map[string]string{"rules": hosterRules, "policy": hosterPolicy} {
		r := ForeignFirewall(false, debianDefault, []IptablesDump{{"iptables-nft-save", ""}, {"ip6tables-legacy-save", dump}})
		if r != "iptables rules from another tool are loaded (ip6tables-legacy)" {
			t.Fatalf("hoster %s: got %q", name, r)
		}
	}
}

func jmapServer(t *testing.T, h http.HandlerFunc) *httptest.Server {
	s := httptest.NewServer(h)
	t.Cleanup(s.Close)
	return s
}

func TestCheckJMAP(t *testing.T) {
	ctx := context.Background()
	hc := &http.Client{Timeout: 2 * time.Second}
	ok := jmapServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/.well-known/jmap" {
			http.NotFound(w, r)
			return
		}
		w.Write([]byte(`{"capabilities":{"urn:ietf:params:jmap:core":{}}}`))
	})
	if err := CheckJMAP(ctx, hc, ok.URL); err != nil {
		t.Fatal(err)
	}
	auth := jmapServer(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(401) })
	if err := CheckJMAP(ctx, hc, auth.URL); err != nil {
		t.Fatalf("401 must count as reachable: %v", err)
	}
	prompt := jmapServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(401)
	})
	if err := CheckJMAP(ctx, hc, prompt.URL); err == nil || !strings.Contains(err.Error(), "asks for a password before") {
		t.Fatalf("a web server's password prompt: %v", err)
	}
	stalwart := func(scopes string) *httptest.Server {
		return jmapServer(t, func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/.well-known/oauth-authorization-server" {
				w.Write([]byte(`{"issuer":"https://m.example.com","token_endpoint":"https://m.example.com/auth/token","scopes_supported":[` + scopes + `]}`))
				return
			}
			w.WriteHeader(401)
		})
	}
	if err := CheckJMAP(ctx, hc, stalwart(`"openid"`).URL); err == nil || !strings.Contains(err.Error(), "older than 1.0.3") {
		t.Fatalf("an old Stalwart: %v", err)
	}
	if err := CheckJMAP(ctx, hc, stalwart(`"openid","urn:stalwart:oauth:scope:full"`).URL); err != nil {
		t.Fatalf("a supported Stalwart: %v", err)
	}
	html := jmapServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.Write([]byte("<html>hello</html>"))
	})
	if err := CheckJMAP(ctx, hc, html.URL); err == nil || !strings.Contains(err.Error(), "not with a JMAP session") {
		t.Fatalf("html: %v", err)
	}
	if err := CheckJMAP(ctx, hc, ok.URL+"/nope"); err == nil || !strings.Contains(err.Error(), "HTTP 404") {
		t.Fatalf("404: %v", err)
	}

	// Refused: a port nothing listens on.
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	addr := ln.Addr().String()
	ln.Close()
	if err := CheckJMAP(ctx, hc, "http://"+addr); err == nil || !strings.Contains(err.Error(), "refused") {
		t.Fatalf("refused: %v", err)
	}

	// TLS: httptest's certificate is from an unknown CA.
	tlsSrv := httptest.NewTLSServer(http.NotFoundHandler())
	defer tlsSrv.Close()
	if err := CheckJMAP(ctx, hc, tlsSrv.URL); err == nil || !strings.Contains(err.Error(), "unknown authority") {
		t.Fatalf("tls: %v", err)
	}
	// Trusted CA, wrong name.
	pool := tlsSrv.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	named := &http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool}}}
	wrong := strings.Replace(tlsSrv.URL, "127.0.0.1", "localhost", 1)
	if err := CheckJMAP(ctx, named, wrong); err == nil || !strings.Contains(err.Error(), "the certificate is for") {
		t.Fatalf("hostname: %v", err)
	}
	// HTTPS to a plain HTTP port.
	if err := CheckJMAP(ctx, hc, strings.Replace(ok.URL, "http://", "https://", 1)); err == nil || !strings.Contains(err.Error(), "does not speak TLS") {
		t.Fatalf("tls on http: %v", err)
	}

	// Timeout: a server that never answers.
	slow := jmapServer(t, func(w http.ResponseWriter, r *http.Request) { <-r.Context().Done() })
	short := &http.Client{Timeout: 200 * time.Millisecond}
	if err := CheckJMAP(ctx, short, slow.URL); err == nil || !strings.Contains(err.Error(), "did not answer") {
		t.Fatalf("timeout: %v", err)
	}

	// DNS.
	if err := CheckJMAP(ctx, hc, "https://nothing.invalid"); err == nil || !strings.Contains(err.Error(), "does not resolve") {
		t.Fatalf("dns: %v", err)
	}
}

func TestEnvFile(t *testing.T) {
	vars := ParseEnvFile([]byte("# comment\nJMAP_SERVER_URL=https://x\n\nexport BAD=1\nQUOTED=\"kept as is\"\nEMPTY=\n=nokey\n"))
	if len(vars) != 3 || vars[1].Value != `"kept as is"` || vars[2].Key != "EMPTY" {
		t.Fatalf("got %+v", vars)
	}
	vars = SetEnv(vars, "SESSION_SECRET", "s")
	vars = SetEnv(vars, "JMAP_SERVER_URL", "https://y")
	b, err := FormatEnvFile("# h\n", vars)
	if err != nil {
		t.Fatal(err)
	}
	if string(b) != "# h\nJMAP_SERVER_URL=https://y\nQUOTED=\"kept as is\"\nEMPTY=\nSESSION_SECRET=s\n" {
		t.Fatalf("got %q", b)
	}
	// A round trip changes nothing.
	b2, _ := FormatEnvFile("# h\n", ParseEnvFile(b))
	if string(b2) != string(b) {
		t.Fatalf("round trip: %q", b2)
	}
	// Of two lines with one key Docker uses the last, so that one stays.
	twice, _ := FormatEnvFile("", ParseEnvFile([]byte("JMAP_SERVER_URL=https://old\nA=1\nJMAP_SERVER_URL=https://new\n")))
	if string(twice) != "JMAP_SERVER_URL=https://new\nA=1\n" {
		t.Fatalf("repeated key: %q", twice)
	}
	if _, err := FormatEnvFile("", []EnvVar{{"PEM", "a\nb"}}); err == nil {
		t.Fatal("a line break must be refused")
	}
}

func TestCaddyVersionError(t *testing.T) {
	// Ubuntu's package prints the bare version, Caddy's own one a "v" and a hash.
	for _, out := range []string{"2.6.2\n", "v2.6.2 h1:wKoFIxpmOJLGl3QXoo6PNbYvGW4xLEgo32GPBEjWL8o=\n", "2.5.1"} {
		err := CaddyVersionError(out)
		if err == nil || !strings.Contains(err.Error(), "2.6.3 or newer") {
			t.Errorf("CaddyVersionError(%q) = %v, want the version it needs", out, err)
		}
	}
	for _, out := range []string{"2.6.3", "v2.10.0 h1:abc=", "", "(devel)", "unknown"} {
		if err := CaddyVersionError(out); err != nil {
			t.Errorf("CaddyVersionError(%q) = %v, want nil", out, err)
		}
	}
}

func TestClassifyCaddyfile(t *testing.T) {
	stock := `# The Caddyfile is an easy way to configure your Caddy web server.
#
# Unless the file starts with a global options block, the first
# uncommented line is always the address of your site.

:80 {
	# Set this path to your site's directory.
	root * /usr/share/caddy

	# Enable the static file server.
	file_server

	# Another common task is to set up a reverse proxy:
	# reverse_proxy localhost:8080
}

# Refer to the Caddy docs for more information:
# https://caddyserver.com/docs/caddyfile
`
	cases := map[string]CaddyfileKind{
		"":    CaddyfileNone,
		"\n ": CaddyfileNone,
		stock: CaddyfileStock,
		"# Written by bulwark setup. The Bulwark agent rewrites\n": CaddyfileOurs,
		"shop.example.com {\n\treverse_proxy 127.0.0.1:8000\n}\n":  CaddyfileOther,
		stock + "\nblog.example.com {\n\troot * /srv\n}\n":         CaddyfileOther,
	}
	for in, want := range cases {
		if got := ClassifyCaddyfile([]byte(in)); got != want {
			t.Errorf("%q: got %d, want %d", in, got, want)
		}
	}
}

func TestWriteIfChanged(t *testing.T) {
	p := filepath.Join(t.TempDir(), "etc", "bulwark", "webmail.env")
	changed, err := WriteIfChanged(p, []byte("A=1\n"), 0o600)
	if err != nil || !changed {
		t.Fatal(changed, err)
	}
	fi, _ := os.Stat(p)
	before := fi.ModTime()
	time.Sleep(10 * time.Millisecond)
	if changed, err := WriteIfChanged(p, []byte("A=1\n"), 0o600); err != nil || changed {
		t.Fatalf("same content written again: %v %v", changed, err)
	}
	if fi, _ := os.Stat(p); !fi.ModTime().Equal(before) {
		t.Fatal("file touched")
	}
	// A wrong mode is repaired.
	os.Chmod(p, 0o644)
	if changed, _ := WriteIfChanged(p, []byte("A=1\n"), 0o600); !changed {
		t.Fatal("mode not repaired")
	}
	if fi, _ := os.Stat(p); fi.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", fi.Mode().Perm())
	}
}

func TestSetupRecordRoundTrip(t *testing.T) {
	p := filepath.Join(t.TempDir(), "setup.json")
	r, err := LoadSetupRecord(p)
	if err != nil || r.Schema != 1 {
		t.Fatal(r, err)
	}
	r.JMAPURL = "https://j.example.com"
	r.Firewall = addUnique(addUnique(r.Firewall, "22/tcp"), "22/tcp")
	if err := r.Save(p); err != nil {
		t.Fatal(err)
	}
	got, err := LoadSetupRecord(p)
	if err != nil || got.JMAPURL != r.JMAPURL || len(got.Firewall) != 1 {
		t.Fatalf("got %+v, %v", got, err)
	}
}

func TestUninstallPlanKeepsData(t *testing.T) {
	root := t.TempDir()
	p := layout.Paths{Root: root}
	for _, d := range []string{p.BackupsDir(), p.StaticDir(), p.ControlDir(), p.EtcDir()} {
		os.MkdirAll(d, 0o755)
	}
	os.WriteFile(p.StateFile(), []byte("{}"), 0o600)
	in := &layout.Install{Schema: 1, Proxy: layout.ProxyLocal, DataLayout: layout.LayoutLegacy, EnvFile: "/etc/bulwark/webmail.env"}
	if err := in.Validate(); err != nil {
		t.Fatal(err)
	}
	in.Volumes["/app/data/license"] = "/srv/bulwark/license"
	plan := UninstallPlan{Install: in}
	removes := map[string]bool{}
	for _, x := range plan.RemovePaths(p) {
		removes[x] = true
	}
	for _, keep := range []string{p.BackupsDir(), p.EtcDir(), p.LibDir()} {
		if removes[keep] {
			t.Fatalf("removes %s", keep)
		}
	}
	for _, gone := range []string{p.StateFile(), p.StaticDir(), p.ControlDir(), p.Binary()} {
		if !removes[gone] {
			t.Fatalf("keeps %s", gone)
		}
	}
	if v := plan.Volumes(); len(v) != 6 || v[0] != "bulwark-settings" {
		t.Fatalf("volumes %v", v)
	}
	if b := plan.Binds(); len(b) != 1 || b[0] != "/srv/bulwark/license" {
		t.Fatalf("binds %v", b)
	}
	plan.Purge = true
	paths := strings.Join(plan.RemovePaths(p), "\n")
	if !strings.Contains(paths, p.BackupsDir()) || !strings.Contains(paths, p.EtcDir()) {
		t.Fatalf("purge keeps data:\n%s", paths)
	}
	cmd := RunAgainCommand(in, &state.Deployment{Image: state.Image{Channel: "stable", Repo: layout.StableImage, Version: "1.24.0", Digest: "sha256:aa"}})
	if !strings.Contains(cmd, "-v bulwark-settings:/app/data/settings") || !strings.Contains(cmd, "-v /srv/bulwark/license:/app/data/license") || !strings.HasSuffix(cmd, "ghcr.io/bulwarkmail/webmail:1.24.0") {
		t.Fatalf("got %s", cmd)
	}
	beta := RunAgainCommand(in, &state.Deployment{Image: state.Image{Channel: "beta", Repo: layout.BetaImage, Version: "1.25.0-beta.3", Digest: "sha256:bb"}})
	if !strings.HasSuffix(beta, " ghcr.io/bulwarkmail/webmail-beta@sha256:bb") {
		t.Fatalf("got %s", beta)
	}
}

func TestProxyDepth(t *testing.T) {
	cases := []struct {
		mode, cur string
		adopted   bool
		want      string
	}{
		{layout.ProxyCaddy, "", false, "1"},
		{layout.ProxyCaddy, "3", true, "1"},
		{layout.ProxyLocal, "", false, "2"},
		// The old container sat behind nginx (default 1); Caddy comes in between.
		{layout.ProxyLocal, "", true, "2"},
		{layout.ProxyLocal, "2", true, "3"},
		{layout.ProxyLocal, "junk", true, "2"},
		// The webmail reads the number the value starts with.
		{layout.ProxyLocal, "3 # CDN, nginx, proxy", true, "4"},
	}
	for _, c := range cases {
		if got := ProxyDepth(c.mode, c.cur, c.adopted); got != c.want {
			t.Errorf("%+v: got %s", c, got)
		}
	}
}

// A Compose install taken over behind its own proxy keeps its proxy depth
// when it moves to --caddy and back to --no-caddy (#2262).
func TestProxyDepthSurvivesCaddyRoundTrip(t *testing.T) {
	root := t.TempDir()
	p := layout.Paths{Root: root}
	if err := os.MkdirAll(filepath.Join(root, "etc/bulwark"), 0o755); err != nil {
		t.Fatal(err)
	}
	in := func(mode string) *layout.Install {
		return &layout.Install{Hostname: "mail.example.com", Proxy: mode, EnvFile: "/etc/bulwark/webmail.env"}
	}
	var rec SetupRecord
	step := func(prev *layout.Install, mode string, adopt *Adoption) string {
		t.Helper()
		r := &run{o: &out{w: io.Discard}, p: p, prevInstall: prev, in: in(mode), adopt: adopt, rec: rec}
		if err := r.writeEnv(); err != nil {
			t.Fatal(err)
		}
		rec = r.rec
		b, err := os.ReadFile(filepath.Join(root, "etc/bulwark/webmail.env"))
		if err != nil {
			t.Fatal(err)
		}
		v, _ := EnvValue(ParseEnvFile(b), "TRUSTED_PROXY_DEPTH")
		return v
	}
	// CDN and nginx in front of the old container; Caddy comes in between.
	adopt := &Adoption{Container: "webmail", Env: []EnvVar{{"TRUSTED_PROXY_DEPTH", "2"}}}
	if got := step(nil, layout.ProxyLocal, adopt); got != "3" {
		t.Fatalf("after the takeover: %s, want 3", got)
	}
	if got := step(in(layout.ProxyLocal), layout.ProxyCaddy, nil); got != "1" {
		t.Fatalf("with --caddy: %s, want 1", got)
	}
	if got := step(in(layout.ProxyCaddy), layout.ProxyLocal, nil); got != "3" {
		t.Fatalf("back to --no-caddy: %s, want 3", got)
	}
	// The admin's own value, with a comment the webmail reads past.
	if _, err := WriteIfChanged(filepath.Join(root, "etc/bulwark/webmail.env"), []byte("TRUSTED_PROXY_DEPTH=4 # CDN, WAF, nginx, proxy\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	step(in(layout.ProxyLocal), layout.ProxyCaddy, nil)
	if got := step(in(layout.ProxyCaddy), layout.ProxyLocal, nil); got != "4" {
		t.Fatalf("back to --no-caddy after a comment: %s, want 4", got)
	}
}

package setup

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
)

func TestParseFirstbootConfig(t *testing.T) {
	c, err := ParseFirstbootConfig([]byte(`{"jmapUrl":"mail.example.com/.well-known/jmap","hostname":"Webmail.Example.com.","proxy":"local","updateWait":30}`))
	if err != nil {
		t.Fatal(err)
	}
	if c.JMAPURL != "https://mail.example.com" || c.Hostname != "webmail.example.com" || c.Proxy != "local" || *c.UpdateWait != 30 {
		t.Fatalf("%+v", c)
	}
	for in, want := range map[string]string{
		`{"jmapUrl":"https://x.example.com","extra":1}`:                            "unknown",
		`{"jmapUrl":"ftp://mail.example.com"}`:                                     `is not a JMAP server URL like https://mail.example.com`,
		`{"hostname":"https://mail.example.com"}`:                                  `is a URL; give the hostname alone`,
		`{"hostname":"mail"}`:                                                      `needs a domain`,
		`{"proxy":"nginx"}`:                                                        `proxy is caddy or local`,
		`{"trustedProxies":["10.0.0.5"]}`:                                          "needs \"proxy\": \"local\"",
		`{"proxy":"local","trustedProxies":["proxy"]}`:                             "is not an IP address or network",
		`{"channel":"nightly"}`:                                                    `channel is stable, beta or off`,
		`{"version":"latest"}`:                                                     `is not a release version`,
		`{"updateWait":-1}`:                                                        `updateWait`,
		`{"email":"not-an-address","hostname":"a.example.com"}`:                    `is not an email address`,
		`{"jmapUrl":"https://mail.example.com","jmapUrl":"https://b.example.com"}`: "duplicate",
	} {
		if _, err := ParseFirstbootConfig([]byte(in)); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v, want %q", in, err, want)
		}
	}
	// Every problem at once.
	_, err = ParseFirstbootConfig([]byte(`{"hostname":"mail","proxy":"nginx"}`))
	if err == nil || !strings.Contains(err.Error(), "needs a domain") || !strings.Contains(err.Error(), "proxy is") {
		t.Fatalf("%v", err)
	}
}

func TestFirstbootTrustedProxies(t *testing.T) {
	c, err := ParseFirstbootConfig([]byte(`{"jmapUrl":"https://mail.example.com","proxy":"local","trustedProxies":["10.0.0.5"]}`))
	if err != nil {
		t.Fatal(err)
	}
	a, _ := MergeAnswers(&c, CloudInitInfo{})
	o := (&firstboot{answers: a, st: &layout.FirstbootState{}}).setupOptions(context.Background())
	got, err := Resolve(o, Answers{}, Need{Hostname: true}, nil)
	if err != nil || !got.NoCaddy || strings.Join(got.TrustedProxies, " ") != "10.0.0.5" {
		t.Fatalf("got %+v, %v", got, err)
	}
}

func writeTree(t *testing.T, root string, files map[string]string) {
	t.Helper()
	for p, c := range files {
		full := filepath.Join(root, p)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(c), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func TestReadCloudInit(t *testing.T) {
	root := t.TempDir()
	writeTree(t, root, map[string]string{
		"run/cloud-init/cloud-id":                   "nocloud\n",
		"run/cloud-init/instance-data.json":         `{"v1":{"cloud_name":"unknown","local_hostname":"bulwark"}}`,
		"run/cloud-init/combined-cloud-config.json": `{"hostname":"bulwark","fqdn":"Webmail.Example.com"}`,
	})
	if ci := ReadCloudInit(root); !ci.Active || ci.Hostname != "webmail.example.com" {
		t.Fatalf("%+v", ci)
	}
	// Proxmox without a domain: the VM's name.
	writeTree(t, root, map[string]string{"run/cloud-init/combined-cloud-config.json": `{"hostname":"vm101"}`})
	if ci := ReadCloudInit(root); !ci.Active || ci.Hostname != "vm101" {
		t.Fatalf("%+v", ci)
	}
	// No datasource: cloud-init did not run, or fell back to none.
	early := t.TempDir()
	writeTree(t, early, map[string]string{"run/cloud-init/result.json": `{"v1":{"datasource":"DataSourceNoCloud [seed=/dev/vdb]","errors":[]}}`})
	if ci := ReadCloudInit(early); !ci.Active {
		t.Fatal("result.json alone")
	}
	if ci := ReadCloudInit(t.TempDir()); ci.Active {
		t.Fatalf("%+v", ci)
	}
	none := t.TempDir()
	writeTree(t, none, map[string]string{"run/cloud-init/cloud-id": "none\n"})
	if ci := ReadCloudInit(none); ci.Active {
		t.Fatalf("%+v", ci)
	}
}

func TestMergeAnswers(t *testing.T) {
	cfg := &FirstbootConfig{JMAPURL: "https://mail.example.com"}
	// cloud-init's fqdn and firstboot.json's JMAP URL: nothing to ask.
	a, m := MergeAnswers(cfg, CloudInitInfo{Active: true, Hostname: "webmail.example.com"})
	if m.Any() || m.Network || a.Hostname != "webmail.example.com" || a.Source != "file+cloud-init" || a.UpdateWait != 600 || a.Proxy != "caddy" {
		t.Fatalf("%+v %+v", a, m)
	}
	// A hostname without a domain is no answer.
	_, m = MergeAnswers(cfg, CloudInitInfo{Active: true, Hostname: "vm101"})
	if !m.Hostname || m.JMAPURL || m.Network {
		t.Fatalf("%+v", m)
	}
	// Behind the admin's own proxy the hostname is optional.
	wait := 0
	a, m = MergeAnswers(&FirstbootConfig{JMAPURL: "https://mail.example.com", Proxy: "local", UpdateWait: &wait}, CloudInitInfo{})
	if m.Any() || a.UpdateWait != 0 {
		t.Fatalf("%+v %+v", a, m)
	}
	// Nothing at all: the console asks everything, the network too.
	a, m = MergeAnswers(nil, CloudInitInfo{})
	if !m.Hostname || !m.JMAPURL || !m.Network || a.Source != "console" {
		t.Fatalf("%+v %+v", a, m)
	}
	// cloud-init without answers: its network stays.
	_, m = MergeAnswers(nil, CloudInitInfo{Active: true})
	if m.Network {
		t.Fatalf("%+v", m)
	}
}

func TestParseStaticNet(t *testing.T) {
	n, err := ParseStaticNet("enp0s2", "10.0.2.15/24", "10.0.2.2", "10.0.2.3, 1.1.1.1")
	if err != nil {
		t.Fatal(err)
	}
	want := "[Match]\nName=enp0s2\n\n[Network]\nAddress=10.0.2.15/24\nGateway=10.0.2.2\nDNS=10.0.2.3\nDNS=1.1.1.1\n"
	if !strings.HasSuffix(n.NetworkdFile(), want) {
		t.Fatalf("%q", n.NetworkdFile())
	}
	if _, err := ParseStaticNet("ens3", "2001:db8::10/64", "fe80::1", "2001:db8::53"); err != nil {
		t.Fatalf("IPv6 with a link-local gateway: %v", err)
	}
	for _, c := range []struct{ addr, gw, dns, want string }{
		{"10.0.2.15", "10.0.2.2", "10.0.2.3", "prefix length"},
		{"10.0.2.0/24", "10.0.2.2", "10.0.2.3", "the network's own address"},
		{"10.0.2.15/24", "10.0.3.1", "10.0.2.3", "is not in 10.0.2.0/24"},
		{"10.0.2.15/24", "10.0.2.15", "10.0.2.3", "own address"},
		{"10.0.2.15/24", "gateway", "10.0.2.3", "not a gateway address"},
		{"10.0.2.15/24", "2001:db8::1", "10.0.2.3", "same IP version"},
		{"10.0.2.15/24", "10.0.2.2", "", "at least one DNS server"},
		{"10.0.2.15/24", "10.0.2.2", "dns.example.com", "not a DNS server address"},
	} {
		if _, err := ParseStaticNet("enp0s2", c.addr, c.gw, c.dns); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%+v: %v", c, err)
		}
	}
	if _, err := ParseStaticNet("en p0", "10.0.2.15/24", "10.0.2.2", "10.0.2.3"); err == nil {
		t.Error("an interface name with a space")
	}
}

// script is a Prompter that answers from a list and records the output.
type script struct {
	answers []string
	out     strings.Builder
	asked   []string
}

func (s *script) Write(p []byte) (int, error) { return s.out.Write(p) }
func (s *script) AskTimeout(ctx context.Context, q, def string, d time.Duration) (string, error) {
	s.asked = append(s.asked, q)
	if len(s.answers) == 0 {
		return "", errors.New("script ran out of answers at " + q)
	}
	a := s.answers[0]
	s.answers = s.answers[1:]
	if a == "" {
		return def, nil
	}
	return a, nil
}
func (s *script) AskSecret(ctx context.Context, q string) (string, error) { return s.AskNoDefault(q) }

func (s *script) Private(text, instead string) { s.Write([]byte(text)) }
func (s *script) AskNoDefault(q string) (string, error) {
	v, err := s.AskTimeout(context.Background(), q, "", 0)
	return v, err
}

func TestDialogConsolePath(t *testing.T) {
	s := &script{answers: []string{
		"https://webmail.example.com", // a URL, not a hostname
		"webmail.example.com",
		"static",
		"10.0.2.15", "10.0.2.2", "10.0.2.3", // no prefix length: asked again
		"static", "10.0.2.15/24", "10.0.2.2", "10.0.2.3",
		"ftp://mail.example.com", // not a JMAP URL
		"http://10.0.2.2:1",      // unreachable
		"http://10.0.2.2:20808",  // reachable
	}}
	var applied *StaticNet
	d := dialog{con: s, tries: 5,
		ifaces:   func() []string { return []string{"enp0s2"} },
		applyNet: func(n *StaticNet) error { applied = n; return nil },
		checkJMAP: func(u string) error {
			if strings.HasSuffix(u, ":1") {
				return fmt.Errorf("%s refused the connection: nothing listens there on that port", u)
			}
			return nil
		},
	}
	var a FirstbootAnswers
	if err := d.ask(context.Background(), &a, Missing{Hostname: true, JMAPURL: true, Network: true}); err != nil {
		t.Fatalf("%v\n%s", err, s.out.String())
	}
	if a.Hostname != "webmail.example.com" || a.JMAPURL != "http://10.0.2.2:20808" || a.Network == nil || applied == nil || applied.Address != "10.0.2.15/24" {
		t.Fatalf("%+v %+v", a, applied)
	}
	out := s.out.String()
	// The console says what setup's flags would say.
	_, hostErr := ParseSetup([]string{"--hostname", "https://webmail.example.com"})
	_, jmapErr := ParseSetup([]string{"--jmap-url", "ftp://mail.example.com"})
	for _, want := range []string{hostErr.Error(), jmapErr.Error(), "prefix length", "refused the connection", "ok    enp0s2 has 10.0.2.15/24"} {
		if !strings.Contains(out, want) {
			t.Errorf("output lacks %q:\n%s", want, out)
		}
	}
}

func TestDialogDHCPKeepsNetwork(t *testing.T) {
	s := &script{answers: []string{"", "https://mail.example.com"}}
	d := dialog{con: s, tries: 3, ifaces: func() []string { return nil },
		applyNet:  func(*StaticNet) error { t.Fatal("applied a static address"); return nil },
		checkJMAP: func(string) error { return nil }}
	a := FirstbootAnswers{Hostname: "webmail.example.com"}
	if err := d.ask(context.Background(), &a, Missing{JMAPURL: true, Network: true}); err != nil {
		t.Fatal(err)
	}
	if a.Network != nil || a.JMAPURL != "https://mail.example.com" {
		t.Fatalf("%+v", a)
	}
}

func TestSSHAccess(t *testing.T) {
	base := map[string]string{
		"etc/passwd": "root:x:0:0:root:/root:/bin/bash\ndebian:x:1000:1000::/home/debian:/bin/bash\n",
		"etc/shadow": "root:*:20000::::::\ndebian:!:20000::::::\nsshd:!*:20000::::::\n",
	}
	root := t.TempDir()
	writeTree(t, root, base)
	if SSHAccess(root) {
		t.Fatal("locked accounts without keys")
	}
	writeTree(t, root, map[string]string{"home/debian/.ssh/authorized_keys": "# none\n\n"})
	if SSHAccess(root) {
		t.Fatal("a comment is no key")
	}
	writeTree(t, root, map[string]string{"home/debian/.ssh/authorized_keys": "ssh-ed25519 AAAAC3Nza test\n"})
	if !SSHAccess(root) {
		t.Fatal("cloud-init's key")
	}
	pw := t.TempDir()
	writeTree(t, pw, base)
	writeTree(t, pw, map[string]string{"etc/shadow": "root:*:1::::::\ndebian:$6$salt$hash:1::::::\n"})
	if !SSHAccess(pw) {
		t.Fatal("a password set by cloud-init (Proxmox cipassword)")
	}
}

// The steps resume after a restart: finished ones don't run again, a
// failed one runs again until it passes.
func TestFirstbootResumes(t *testing.T) {
	p := layout.Paths{Root: t.TempDir()}
	os.MkdirAll(p.EtcDir(), 0o755)
	st, _ := p.LoadFirstbootState()
	st.Done[stepSystem] = time.Now()
	st.Done[stepAnswers] = time.Now()
	s := &script{}
	fb := &firstboot{p: p, con: s, st: st, answers: FirstbootAnswers{JMAPURL: "https://mail.example.com", Proxy: "caddy", Hostname: "webmail.example.com"},
		sleep: func(context.Context, time.Duration) error { return nil }}
	var ran []string
	setupFails := 1
	fb.run = map[string]func(context.Context) error{
		stepSystem:  func(context.Context) error { ran = append(ran, stepSystem); return nil },
		stepAnswers: func(context.Context) error { ran = append(ran, stepAnswers); return nil },
		stepUpdates: func(context.Context) error { ran = append(ran, stepUpdates); return nil },
		stepSetup: func(context.Context) error {
			ran = append(ran, stepSetup)
			if setupFails > 0 {
				setupFails--
				return fail("start Caddy", errors.New("port 443 is taken"), "")
			}
			return nil
		},
	}
	if err := fb.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(ran, " "); got != "updates setup setup" {
		t.Fatalf("ran %s", got)
	}
	if !strings.Contains(s.out.String(), "FAIL  start Caddy: port 443 is taken") {
		t.Fatalf("%s", s.out.String())
	}
	if _, err := os.Stat(p.FirstbootDoneFile()); err != nil {
		t.Fatal("no done marker")
	}
	// A second start finds everything done and changes nothing.
	again, err := p.LoadFirstbootState()
	if err != nil || len(again.Done) != 4 || again.FinishedAt == nil {
		t.Fatalf("%+v %v", again, err)
	}
	var b FirstbootAnswers
	if err := json.Unmarshal(again.Answers, &b); err != nil || b.Hostname != "webmail.example.com" {
		t.Fatalf("answers not kept: %s", again.Answers)
	}
	ran = nil
	fb2 := &firstboot{p: p, con: &script{}, st: again, run: fb.run, sleep: fb.sleep}
	if err := fb2.Run(context.Background()); err != nil || len(ran) != 0 {
		t.Fatalf("ran %v, %v", ran, err)
	}
}

// A preflight failure on the console offers to skip the DNS check.
func TestFirstbootPreflightSkipDNS(t *testing.T) {
	p := layout.Paths{Root: t.TempDir()}
	st, _ := p.LoadFirstbootState()
	for _, s := range []string{stepSystem, stepAnswers, stepUpdates} {
		st.Done[s] = time.Now()
	}
	s := &script{answers: []string{"s"}}
	fb := &firstboot{p: p, con: s, hasConsole: true, st: st, answers: FirstbootAnswers{Hostname: "webmail.example.com", JMAPURL: "https://mail.example.com", Proxy: "caddy"},
		sleep: func(context.Context, time.Duration) error { return nil }}
	calls := 0
	fb.run = map[string]func(context.Context) error{stepSetup: func(context.Context) error {
		calls++
		if !fb.answers.SkipDNS {
			return &StepError{Step: "preflight", Err: errors.New("webmail.example.com has no A or AAAA record. ... To go on anyway: --skip-dns-check")}
		}
		return nil
	}}
	if err := fb.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if calls != 2 || !fb.answers.SkipDNS {
		t.Fatalf("calls %d, %+v", calls, fb.answers)
	}
	if !strings.Contains(s.asked[0], "s to skip the DNS check") {
		t.Fatalf("%v", s.asked)
	}
}

// Without a console the first boot reads a firstboot.json that is written
// while it waits.
func TestFirstbootReadsAFileWrittenWhileItWaits(t *testing.T) {
	p := layout.Paths{Root: t.TempDir()}
	os.MkdirAll(p.EtcDir(), 0o755)
	waits := 0
	fb := &firstboot{p: p, con: &script{}, sleep: func(context.Context, time.Duration) error {
		if waits++; waits > 3 {
			return errors.New("still waiting")
		}
		return os.WriteFile(p.FirstbootFile(), []byte(`{"jmapUrl": "https://mail.example.com"}`), 0o600)
	}}
	if err := fb.getAnswers(context.Background()); !errors.Is(err, errAgain) {
		t.Fatal(err)
	}
}

// A change of firstboot.json interrupts the console once; after it, or
// after the file was read, the questions wait for their answers.
func TestFirstbootChangeInterruptsOnce(t *testing.T) {
	p := layout.Paths{Root: t.TempDir()}
	os.MkdirAll(p.EtcDir(), 0o755)
	changed := configChanged(p)
	os.WriteFile(p.FirstbootFile(), []byte(`{`), 0o600)
	if !changed() || changed() {
		t.Fatal("one change must be reported once")
	}
	os.WriteFile(p.FirstbootFile(), []byte(`{"jmap`), 0o600)
	fb := &firstboot{p: p, con: &script{}, hasConsole: true, changed: changed}
	fb.getAnswers(context.Background())
	if changed() {
		t.Fatal("the file getAnswers read is reported as changed")
	}
}

// The stop signal ends the wait for a password, so the service stops at once.
func TestAskSecretEndsWithItsContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	c := &Console{lines: make(chan consoleLine), Log: io.Discard}
	if _, err := c.AskSecret(ctx, "Password"); !errors.Is(err, context.Canceled) {
		t.Fatalf("got %v", err)
	}
}

// The setup link shows on the console, not in the journal, which users
// without root rights may read.
func TestSetupLinkStaysOutOfTheJournal(t *testing.T) {
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	var journal strings.Builder
	fb := &firstboot{con: &Console{ttys: []*os.File{w}, Log: &journal}}
	link := "https://webmail.example.com/setup#token=" + strings.Repeat("a", 64)
	fb.showSetupLink(link)
	w.Close()
	screen, _ := io.ReadAll(r)
	if !strings.Contains(string(screen), "\n  "+link+"\n") {
		t.Fatalf("the console does not show the link:\n%s", screen)
	}
	if strings.Contains(journal.String(), "token=") || !strings.Contains(journal.String(), "sudo bulwark setup") {
		t.Fatalf("journal:\n%s", journal.String())
	}
}

// The banner holds the setup link, so only root reads it; one written for
// everyone before is narrowed also when its text stays.
func TestIssueFileIsForRoot(t *testing.T) {
	p := layout.Paths{Root: t.TempDir()}
	os.MkdirAll(filepath.Dir(p.IssueFile()), 0o755)
	os.WriteFile(p.IssueFile(), []byte("banner"), 0o644)
	if err := writeIssueFile(p, "banner"); err != nil {
		t.Fatal(err)
	}
	fi, err := os.Stat(p.IssueFile())
	if err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("%v %v", fi.Mode(), err)
	}
}

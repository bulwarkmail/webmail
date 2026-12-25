package setup

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/api"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
)

func TestMailServerAnswers(t *testing.T) {
	fresh := Need{Hostname: true, JMAPURL: true}
	parse := func(args ...string) Options {
		o, err := ParseSetup(args)
		if err != nil {
			t.Fatal(err)
		}
		return o
	}
	// Unattended: the flag stands in for the JMAP URL.
	a, err := Resolve(parse("--hostname", "mail.example.com", "--mail-server", "other"), Answers{}, fresh, nil)
	if err != nil || !a.MailProxy || a.JMAPURL != "" {
		t.Fatalf("got %+v, %v", a, err)
	}
	// Asked: the second answer needs no JMAP URL.
	ask := &fakeAsker{answers: []string{"dovecot", "2", "mail.example.com"}}
	a, err = Resolve(parse(), Answers{}, fresh, ask)
	if err != nil || !a.MailProxy || a.Hostname != "mail.example.com" || len(ask.asked) != 3 {
		t.Fatalf("got %+v, %v, asked %q", a, err, ask.asked)
	}
	// An install from before keeps what it has, and is not asked.
	for _, had := range []bool{false, true} {
		a, err = Resolve(parse(), Answers{Hostname: "mail.example.com", MailProxy: had}, Need{Hostname: true}, &fakeAsker{})
		if err != nil || a.MailProxy != had {
			t.Fatalf("had %v: got %+v, %v", had, a, err)
		}
	}
	if _, err := Resolve(parse("--mail-server", "stalwart"), Answers{Hostname: "mail.example.com", MailProxy: true}, Need{Hostname: true}, nil); err == nil {
		t.Fatal("the mail proxy was dropped without a word")
	}
	for _, bad := range [][]string{{"--mail-server", "exchange"}, {"--mail-server", "other", "--jmap-url", "https://j.example.com"}} {
		if _, err := ParseSetup(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestMailProxyFiles(t *testing.T) {
	p := layout.Paths{Root: t.TempDir()}
	if err := WriteMailProxyFiles(p); err != nil {
		t.Fatal(err)
	}
	mode := func(path string, want os.FileMode) {
		t.Helper()
		fi, err := os.Stat(path)
		if err != nil || fi.Mode().Perm() != want {
			t.Fatalf("%s: %v, %v; want %v", path, fi.Mode().Perm(), err, want)
		}
	}
	// The token is readable in the containers, so the way to it is closed.
	mode(p.MailProxyEnv(), 0o600)
	mode(p.MailProxyDir(), 0o700)
	mode(p.MailProxyToken(), 0o644)
	env, _ := os.ReadFile(p.MailProxyEnv())
	token, _ := os.ReadFile(p.MailProxyToken())
	vars := ParseEnvFile(env)
	vault, _ := EnvValue(vars, "VAULT_KEY")
	session, _ := EnvValue(vars, "SESSION_HMAC_KEY")
	if len(vault) != 44 || len(session) != 44 || vault == session || len(strings.TrimSpace(string(token))) < 32 {
		t.Fatalf("keys of %d and %d characters, token of %d", len(vault), len(session), len(token))
	}
	// A second run changes none of them: other keys would lose every login.
	if err := WriteMailProxyFiles(p); err != nil {
		t.Fatal(err)
	}
	env2, _ := os.ReadFile(p.MailProxyEnv())
	token2, _ := os.ReadFile(p.MailProxyToken())
	if string(env2) != string(env) || string(token2) != string(token) {
		t.Fatal("a second run made new keys")
	}
}

func TestUninstallTakesTheMailProxysVolume(t *testing.T) {
	in := &layout.Install{Schema: 1, Proxy: layout.ProxyLocal, DataLayout: layout.LayoutSingle, EnvFile: "/etc/bulwark/webmail.env", MailProxy: true}
	if err := in.Validate(); err != nil {
		t.Fatal(err)
	}
	if v := (UninstallPlan{Install: in}).Volumes(); len(v) != 2 || v[1] != layout.MailProxyVolume {
		t.Fatalf("got %q", v)
	}
	if c := (UninstallPlan{Install: in}).Containers(); !slices.Contains(c, layout.ContainerMailProxy) {
		t.Fatalf("the mail proxy stays: %q", c)
	}
	in.MailProxy = false
	if v := (UninstallPlan{Install: in}).Volumes(); len(v) != 1 {
		t.Fatalf("without a mail proxy: %q", v)
	}
	if c := (UninstallPlan{Install: in}).Containers(); slices.Contains(c, layout.ContainerMailProxy) {
		t.Fatalf("someone else's container is removed: %q", c)
	}
}

func TestConsoleAnswerImap(t *testing.T) {
	d := dialog{con: &script{answers: []string{"IMAP"}}, tries: 1,
		checkJMAP: func(string) error { t.Fatal("asked a JMAP server"); return nil }}
	a := FirstbootAnswers{Hostname: "webmail.example.com", JMAPURL: "https://old.example.com"}
	if err := d.ask(context.Background(), &a, Missing{JMAPURL: true}); err != nil || a.MailServer != MailServerOther || a.JMAPURL != "" {
		t.Fatalf("%+v, %v", a, err)
	}
	cfg, err := ParseFirstbootConfig([]byte(`{"mailServer":"other","hostname":"webmail.example.com"}`))
	if err != nil {
		t.Fatal(err)
	}
	if a, m := MergeAnswers(&cfg, CloudInitInfo{}); m.Any() || a.MailServer != MailServerOther {
		t.Fatalf("%+v, still missing %+v", a, m)
	}
}

// A setup that fails after the mail proxy went in must not leave the agent
// stopped, or the webmail gets no more updates.
func TestFailedSetupStartsTheAgentAgain(t *testing.T) {
	dir := t.TempDir()
	log := filepath.Join(dir, "log")
	if err := os.WriteFile(filepath.Join(dir, "systemctl"), []byte("#!/bin/sh\necho \"$@\" >> "+log+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+":"+os.Getenv("PATH"))
	broken := errors.New("broken")
	for _, stopped := range []bool{true, false} {
		os.WriteFile(log, nil, 0o600)
		r := &run{}
		err := r.runSteps(context.Background(), []func(context.Context) error{
			func(context.Context) error { r.agentStopped = stopped; return nil },
			func(context.Context) error { return broken },
		})
		if b, _ := os.ReadFile(log); err != broken || strings.Contains(string(b), "start bulwark-agent") != stopped {
			t.Fatalf("stopped %v: %v, systemctl got %q", stopped, err, b)
		}
	}
}

func TestSetupWaitsForARunningUpdate(t *testing.T) {
	p := layout.Paths{Root: t.TempDir()}
	if err := os.MkdirAll(filepath.Dir(p.Socket()), 0o755); err != nil {
		t.Fatal(err)
	}
	l, err := net.Listen("unix", p.Socket())
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	states := make(chan string, 2)
	states <- control.StateUpdating
	states <- control.StateIdle
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			c.Read(make([]byte, 1024))
			data, _ := json.Marshal(control.Status{State: <-states})
			json.NewEncoder(c).Encode(api.Line{OK: true, Data: data})
			c.Close()
		}
	}()
	r := &run{p: p, o: &out{w: io.Discard}}
	if err := r.waitForAgent(context.Background(), time.Millisecond); err != nil || len(states) != 0 {
		t.Fatalf("%v, went on with %d answers left", err, len(states))
	}
}

package setup

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
)

// uninstallRig is an install below a temporary root. The commands uninstall
// runs are scripts, the only ones on PATH, that write down their arguments.
type uninstallRig struct {
	p   layout.Paths
	bin string
}

func newUninstallRig(t *testing.T, in *layout.Install, rec SetupRecord) uninstallRig {
	t.Helper()
	u := uninstallRig{p: layout.Paths{Root: t.TempDir()}, bin: t.TempDir()}
	if err := in.Validate(); err != nil {
		t.Fatal(err)
	}
	b, err := json.Marshal(in)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := WriteIfChanged(u.p.InstallFile(), b, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := rec.Save(u.record()); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", u.bin)
	u.command(t, "systemctl", "")
	u.command(t, "ufw", "")
	u.command(t, "docker", "exit 1")
	return u
}

func (u uninstallRig) record() string { return filepath.Join(u.p.EtcDir(), "setup.json") }

func (u uninstallRig) command(t *testing.T, name, body string) {
	t.Helper()
	script := "#!/bin/sh\ncd '" + u.bin + "'\necho \"" + name + " $*\" >> log\n" + body + "\n"
	if err := os.WriteFile(filepath.Join(u.bin, name), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
}

// uninstall runs it and returns the commands it ran with name.
func (u uninstallRig) uninstall(purge bool, name string) (*UninstallResult, []string, error) {
	os.Remove(filepath.Join(u.bin, "log"))
	res, err := removeInstall(context.Background(), Env{Stdout: io.Discard}, UninstallOptions{Purge: purge, Yes: true}, &out{w: io.Discard}, u.p)
	b, _ := os.ReadFile(filepath.Join(u.bin, "log"))
	var ran []string
	for _, l := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(l, name+" ") {
			ran = append(ran, l)
		}
	}
	return res, ran, err
}

func singleInstall() *layout.Install {
	return &layout.Install{Schema: 1, Proxy: layout.ProxyLocal, DataLayout: layout.LayoutSingle, EnvFile: "/etc/bulwark/webmail.env",
		Volumes: map[string]string{"/app/data": "mailstack_data"}}
}

// A firewall the admin sets up after an uninstall is not setup's to undo.
func TestUninstallUndoesTheFirewallOnce(t *testing.T) {
	u := newUninstallRig(t, singleInstall(), SetupRecord{JMAPURL: "https://j.example.com", Firewall: []string{"22/tcp", "80/tcp"}, UFWEnabled: true})
	want := []string{"ufw --force disable", "ufw delete allow 22/tcp", "ufw delete allow 80/tcp"}
	if _, ran, err := u.uninstall(false, "ufw"); err != nil || !slices.Equal(ran, want) {
		t.Fatalf("first uninstall: %q, %v", ran, err)
	}
	rec, err := LoadSetupRecord(u.record())
	if err != nil || rec.UFWEnabled || len(rec.Firewall) != 0 || rec.JMAPURL != "https://j.example.com" {
		t.Fatalf("setup.json after it: %+v, %v", rec, err)
	}
	if _, ran, err := u.uninstall(false, "ufw"); err != nil || len(ran) != 0 {
		t.Fatalf("second uninstall: %q, %v", ran, err)
	}
}

// With ufw still on, deleting the SSH rule would close the port.
func TestUninstallKeepsTheRulesWhenUfwStaysOn(t *testing.T) {
	u := newUninstallRig(t, singleInstall(), SetupRecord{Firewall: []string{"22/tcp"}, UFWEnabled: true})
	u.command(t, "ufw", "exit 1")
	if _, ran, err := u.uninstall(false, "ufw"); err != nil || !slices.Equal(ran, []string{"ufw --force disable"}) {
		t.Fatalf("%q, %v", ran, err)
	}
	if rec, _ := LoadSetupRecord(u.record()); !rec.UFWEnabled || len(rec.Firewall) != 1 {
		t.Fatalf("the next uninstall can't undo it: %+v", rec)
	}
}

package setup

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"reflect"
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

func TestUninstallClosesThePortForTheProxy(t *testing.T) {
	rule := "from 10.0.0.5 to any port 3000 proto tcp"
	u := newUninstallRig(t, singleInstall(), SetupRecord{Firewall: []string{"22/tcp", rule}})
	if _, ran, err := u.uninstall(false, "ufw"); err != nil || !slices.Equal(ran, []string{"ufw delete allow " + rule}) {
		t.Errorf("ran %q, %v", ran, err)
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

// docker with the container setup took over: its volume can't go before it.
const adoptedDocker = `case "$*" in
"container inspect bulwark-webmail-1") [ -e old.json ] || exit 1; while read -r l; do echo "$l"; done < old.json ;;
"container inspect"*) exit 1 ;;
"rm 4f1c0ffee") /bin/rm old.json ;;
"volume rm"*) [ ! -e old.json ] || { echo "volume is in use"; exit 1; } ;;
esac`

func adoptedRig(t *testing.T, container string) uninstallRig {
	t.Helper()
	u := newUninstallRig(t, singleInstall(), SetupRecord{Adopted: &AdoptedRecord{Container: "bulwark-webmail-1", Project: "mailstack"}})
	u.command(t, "docker", adoptedDocker)
	if err := os.WriteFile(filepath.Join(u.bin, "old.json"), []byte(container+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return u
}

func stoppedContainer(mounts ...string) string {
	return strings.Replace(inspectFixture(strings.Join(mounts, ","), `{}`), `"Status": "running", "Running": true`, `"Status": "exited", "Running": false`, 1)
}

func TestPurgeRemovesTheAdoptedContainerAndItsVolumes(t *testing.T) {
	u := adoptedRig(t, stoppedContainer(volumeMount("mailstack_data", "/app/data")))
	res, ran, err := u.uninstall(true, "docker")
	if err != nil || !slices.Equal(res.Removed, []string{"mailstack_data"}) || len(res.KeptVolumes) != 0 {
		t.Fatalf("%+v, %v", res, err)
	}
	if !slices.Contains(ran, "docker rm 4f1c0ffee") {
		t.Fatalf("ran %q", ran)
	}
}

func TestUninstallKeepsTheAdoptedContainerWithTheData(t *testing.T) {
	u := adoptedRig(t, stoppedContainer(volumeMount("mailstack_data", "/app/data")))
	res, ran, err := u.uninstall(false, "docker")
	if err != nil || !slices.Equal(res.KeptVolumes, []string{"mailstack_data"}) {
		t.Fatalf("%+v, %v", res, err)
	}
	for _, c := range ran {
		if strings.HasPrefix(c, "docker rm") || strings.HasPrefix(c, "docker volume") {
			t.Fatalf("ran %q", c)
		}
	}
}

// A container that is not the stopped one setup took over stays, and
// uninstall says that the data does too.
func TestPurgeLeavesOtherContainers(t *testing.T) {
	data := volumeMount("mailstack_data", "/app/data")
	old := stoppedContainer(data)
	for name, c := range map[string]string{
		"running again":   inspectFixture(data, `{}`),
		"another project": strings.Replace(old, `"com.docker.compose.project": "mailstack"`, `"com.docker.compose.project": "shop"`, 1),
		"another image":   strings.Replace(old, "ghcr.io/bulwarkmail/webmail:1.23.0", "nginx:1", 1),
		"another volume":  stoppedContainer(volumeMount("shop_data", "/app/data")),
		"one more volume": stoppedContainer(data, volumeMount("shop_data", "/srv")),
		"no volume":       stoppedContainer(),
	} {
		t.Run(name, func(t *testing.T) {
			u := adoptedRig(t, c)
			_, ran, err := u.uninstall(true, "docker")
			if err == nil || !strings.Contains(err.Error(), "still in mailstack_data") {
				t.Fatalf("reported %v", err)
			}
			for _, c := range ran {
				if strings.HasPrefix(c, "docker rm") {
					t.Fatalf("ran %q", c)
				}
			}
		})
	}
}

// Released versions left the firewall in setup.json when they uninstalled.
// What ufw does by the time setup runs again is the admin's.
func TestSetupForgetsTheFirewallOfAnUninstalledInstall(t *testing.T) {
	rec := SetupRecord{JMAPURL: "https://j.example.com", Firewall: []string{"22/tcp", "80/tcp"}, UFWEnabled: true}
	load := func(t *testing.T, u uninstallRig) SetupRecord {
		t.Helper()
		r := &run{env: Env{Version: "1.24.0"}, o: &out{w: io.Discard}, p: u.p}
		if err := r.loadPrevious(context.Background()); err != nil {
			t.Fatal(err)
		}
		saved, err := LoadSetupRecord(u.record())
		if err != nil || !reflect.DeepEqual(saved, r.rec) {
			t.Fatalf("setup.json has %+v, setup goes on with %+v, %v", saved, r.rec, err)
		}
		return saved
	}
	t.Run("uninstalled", func(t *testing.T) {
		u := newUninstallRig(t, singleInstall(), rec)
		if err := os.MkdirAll(u.p.BackupsDir(), 0o700); err != nil {
			t.Fatal(err)
		}
		if got := load(t, u); got.UFWEnabled || len(got.Firewall) != 0 || got.JMAPURL != rec.JMAPURL {
			t.Fatalf("%+v", got)
		}
	})
	// The first webmail did not start, or state.json got lost: the rules are
	// still setup's to undo.
	t.Run("without state.json only", func(t *testing.T) {
		u := newUninstallRig(t, singleInstall(), rec)
		if err := os.MkdirAll(u.p.ControlDir(), 0o755); err != nil {
			t.Fatal(err)
		}
		if got := load(t, u); !got.UFWEnabled || len(got.Firewall) != 2 {
			t.Fatalf("%+v", got)
		}
	})
}

// After an uninstall that could not undo it all, the admin may have done so
// and set up ufw on their own: the uninstall after a reinstall changes
// nothing in ufw and says what setup once added.
func TestUninstallAfterAReinstallOnlyNamesTheFirewallLeftBefore(t *testing.T) {
	for name, c := range map[string]struct {
		fails string
		want  []string
	}{
		"ufw stays on": {"--force disable", []string{"`ufw disable`", "`ufw delete allow 22/tcp`", "`ufw delete allow 80/tcp`"}},
		"a rule stays": {"delete allow 80/tcp", []string{"`ufw delete allow 80/tcp`"}},
	} {
		t.Run(name, func(t *testing.T) {
			u := newUninstallRig(t, singleInstall(), SetupRecord{Firewall: []string{"22/tcp", "80/tcp"}, UFWEnabled: true})
			u.command(t, "ufw", `[ "$*" != "`+c.fails+`" ]`)
			if _, _, err := u.uninstall(false, "ufw"); err != nil {
				t.Fatal(err)
			}
			r := &run{env: Env{Version: "1.24.0"}, o: &out{w: io.Discard}, p: u.p}
			if err := r.loadPrevious(context.Background()); err != nil {
				t.Fatal(err)
			}
			u.command(t, "ufw", "")
			o := &out{w: io.Discard}
			os.Remove(filepath.Join(u.bin, "log"))
			if _, err := removeInstall(context.Background(), Env{Stdout: io.Discard}, UninstallOptions{Yes: true}, o, u.p); err != nil {
				t.Fatal(err)
			}
			if b, _ := os.ReadFile(filepath.Join(u.bin, "log")); strings.Contains(string(b), "ufw ") {
				t.Fatalf("ran %s", b)
			}
			notes := strings.Join(o.notes, "\n")
			for _, w := range c.want {
				if !strings.Contains(notes, w) {
					t.Fatalf("does not name %s: %s", w, notes)
				}
			}
			b, err := os.ReadFile(u.record())
			if err != nil || strings.Contains(string(b), "firewall") || strings.Contains(string(b), "ufw") {
				t.Fatalf("setup.json after it: %s, %v", b, err)
			}
		})
	}
}

// Nor does a reinstall close a port or switch ufw on by what is left in
// setup.json from before.
func TestReinstallLeavesTheFirewallLeftBefore(t *testing.T) {
	left := SetupRecord{Firewall: []string{"22/tcp", "80/tcp"}, UFWEnabled: true, FirewallLeft: true}
	setup := func(t *testing.T, u uninstallRig) string {
		t.Helper()
		r := &run{o: &out{w: io.Discard}, p: u.p, rec: left, in: singleInstall()}
		if err := r.firewall(context.Background()); err != nil {
			t.Fatal(err)
		}
		b, _ := os.ReadFile(filepath.Join(u.bin, "log"))
		return string(b)
	}
	t.Run("a port not needed any more", func(t *testing.T) {
		u := newUninstallRig(t, singleInstall(), left)
		u.command(t, "ufw", `[ "$*" != status ] || echo "Status: active"`)
		if ran := setup(t, u); strings.Contains(ran, "ufw delete") {
			t.Fatalf("ran %s", ran)
		}
	})
	t.Run("another firewall by now", func(t *testing.T) {
		u := newUninstallRig(t, singleInstall(), left)
		u.command(t, "nft", `echo "table inet mine { chain input { type filter hook input priority 0; policy drop; } }"`)
		u.command(t, "systemctl", `[ "$*" != "is-active firewalld" ] || echo active`)
		if ran := setup(t, u); strings.Contains(ran, "ufw ") {
			t.Fatalf("ran %s", ran)
		}
	})
}

// With IPV6=no in /etc/default/ufw, ufw refuses a rule for an IPv6 proxy.
// Setup says what to do and goes on with the other rules.
func TestFirewallWithoutIPv6(t *testing.T) {
	u := newUninstallRig(t, singleInstall(), SetupRecord{})
	u.command(t, "ufw", `case "$*" in "allow from fd00::5 "*) echo "ERROR: IPv6 support not enabled"; exit 1;; status) echo "Status: active";; esac`)
	r := &run{o: &out{w: io.Discard}, p: u.p, in: singleInstall(), opts: Options{SSHOff: true}, rec: SetupRecord{TrustedProxies: []string{"fd00::5", "10.0.0.5"}}}
	if err := r.firewall(context.Background()); err != nil {
		t.Fatal(err)
	}
	if want := ProxyRules([]string{"10.0.0.5"}); !slices.Equal(r.rec.Firewall, want) {
		t.Errorf("recorded %q, want %q", r.rec.Firewall, want)
	}
	if len(r.o.notes) != 1 || !strings.Contains(r.o.notes[0], "IPV6=yes") || !strings.Contains(r.o.notes[0], "fd00::5") {
		t.Errorf("notes %q", r.o.notes)
	}
}

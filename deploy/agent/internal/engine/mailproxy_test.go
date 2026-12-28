package engine

import (
	"context"
	"encoding/json"
	"slices"
	"testing"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/docker"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/state"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/verify"
)

// proxyRig is a rig with mail proxy 1.2.0 (dOld) installed.
func proxyRig(t *testing.T) *rig {
	t.Helper()
	r := newRig(t)
	r.docker.volumes[layout.MailProxyVolume] = map[string]string{"proxy.db": "logins"}
	r.setUpProxy()
	if run := r.updateProxy(dOld, "1.2.0"); run.Result != control.ResultOK || run.Action != RunProxyInstall {
		t.Fatalf("first install: %+v", run)
	}
	return r
}

func (r *rig) setUpProxy() {
	r.e.Install.MailProxy = true
	r.e.ProxyProbe = func(ctx context.Context) bool {
		r.docker.mu.Lock()
		defer r.docker.mu.Unlock()
		c, ok := r.docker.containers[layout.ContainerMailProxy]
		if !ok {
			return false
		}
		r.docker.tick(c)
		b := r.docker.images[c.digest]
		return c.Running && b.readyAfter > 0 && r.clock.Now().Sub(c.StartedAt) >= b.readyAfter
	}
}

func (r *rig) updateProxy(digest, version string) control.Run {
	l := r.log("mail-proxy-update")
	defer l.Close()
	return r.e.UpdateProxy(context.Background(), state.Image{Repo: layout.MailProxyImage, Digest: digest, Version: version}, l)
}

func (r *rig) assertProxy(version, digest, data string) {
	r.t.Helper()
	p := r.e.State.Get().MailProxy
	if p.Journal != nil || p.Current == nil || p.Current.Version != version {
		r.t.Fatalf("state %+v, want %s", p, version)
	}
	c, _ := r.docker.Inspect(context.Background(), layout.ContainerMailProxy)
	if !c.Running || c.Labels[docker.LabelDigest] != digest {
		r.t.Fatalf("container %+v, want %s running", c, digest)
	}
	if got := r.docker.volumes[layout.MailProxyVolume]["proxy.db"]; got != data {
		r.t.Fatalf("data %q, want %q", got, data)
	}
}

func TestMailProxyUpdateAndRollback(t *testing.T) {
	// The data stays unless --restore-data asks for the backup.
	for restore, data := range map[bool]string{false: "new-format", true: "logins"} {
		r := proxyRig(t)
		if run := r.updateProxy(dNew, "1.2.1"); run.Result != control.ResultOK {
			t.Fatalf("%+v", run)
		}
		r.assertProxy("1.2.1", dNew, "new-format")

		l := r.log("mail-proxy-rollback")
		defer l.Close()
		run := r.e.RollbackProxy(context.Background(), restore, l)
		if run.Result != control.ResultOK || (run.DataRestored != nil) != restore {
			t.Fatalf("restore %v: %+v", restore, run)
		}
		r.assertProxy("1.2.0", dOld, data)
		// The version left behind is not installed again by itself.
		if ProxyUpdate(r.e.State.Get().MailProxy, state.Image{Digest: dNew, Version: "1.2.1"}) {
			t.Fatal("1.2.1 comes back after the rollback")
		}
	}
}

func TestMailProxyRollbackThatFailsKeepsTheCurrentVersion(t *testing.T) {
	r := proxyRig(t)
	r.updateProxy(dNew, "1.2.1")
	r.docker.images[dOld] = behaviour{} // 1.2.0 can't use the newer data
	l := r.log("mail-proxy-rollback")
	defer l.Close()
	if run := r.e.RollbackProxy(context.Background(), false, l); run.Result != control.ResultFailed {
		t.Fatalf("%+v", run)
	}
	r.assertProxy("1.2.1", dNew, "new-format")
}

func TestMailProxyBrokenUpdateGoesBack(t *testing.T) {
	for name, digest := range map[string]string{"never healthy": dMigrateBroken, "dies while watched": dDying} {
		t.Run(name, func(t *testing.T) {
			r := proxyRig(t)
			run := r.updateProxy(digest, "1.3.0")
			if run.Result != control.ResultRolledBack {
				t.Fatalf("%+v", run)
			}
			// It had changed the data: the backup is back.
			r.assertProxy("1.2.0", dOld, "logins")
			if p := r.e.State.Get().MailProxy; !slices.Contains(p.Skipped, "1.3.0") {
				t.Fatalf("1.3.0 would be tried again: %+v", p)
			}
		})
	}
}

func TestMailProxyWrongSignerNeverStarts(t *testing.T) {
	r := proxyRig(t)
	r.ver.bad[dNew] = true
	run := r.updateProxy(dNew, "1.2.1")
	if run.Result != control.ResultFailed || *run.Reason != codes.AttestationFailed {
		t.Fatalf("%+v", run)
	}
	r.assertProxy("1.2.0", dOld, "logins")
	if slices.Contains(r.docker.pulls, layout.MailProxyImage+"@"+dNew) {
		t.Fatal("pulled an image nobody trusted signed")
	}
	// The signer has to be the proxy's own release workflow on this version's tag.
	id := r.ver.asked[dNew]
	if id.Repository != "bulwarkmail/legacy-proxy" || id.Workflow != ".github/workflows/docker.yml" || !slices.Equal(id.Refs, verify.StableRefs("1.2.1")) {
		t.Fatalf("asked for %+v", id)
	}
}

func TestMailProxyRecovery(t *testing.T) {
	for _, step := range []string{proxyStepPull, proxyStepStop, proxyStepBackup, proxyStepStart, proxyStepWatch} {
		t.Run(step, func(t *testing.T) {
			r := proxyRig(t)
			from := *r.e.State.Get().MailProxy.Current
			j := &state.ProxyJournal{RunID: "20261221T030000Z-mail-proxy-update", Step: step, From: &from,
				To: state.Image{Repo: layout.MailProxyImage, Digest: dNew, Version: "1.2.1"}}
			ctx := context.Background()
			if step != proxyStepPull && step != proxyStepStop {
				if _, err := r.e.ProxyBackups().Create(ctx, j.RunID, from.Ref(), "1.2.0", dOld, ProxyVolume(), r.clock.Now(), t.Logf); err != nil {
					t.Fatal(err)
				}
				j.BackupID = j.RunID
			}
			if step != proxyStepPull {
				r.docker.Stop(ctx, layout.ContainerMailProxy, 0)
			}
			if step == proxyStepStart || step == proxyStepWatch {
				r.docker.Remove(ctx, layout.ContainerMailProxy)
				r.docker.Run(ctx, r.e.ProxySpec(j.To))
			}
			r.e.saveProxy(func(p *state.MailProxy) { p.Journal = j })

			r.e = r.engine() // the agent starts again
			r.setUpProxy()
			l := r.log("mail-proxy-update")
			defer l.Close()
			r.e.RecoverProxy(ctx, l)
			r.assertProxy("1.2.0", dOld, "logins")
		})
	}
}

func TestMailProxyReconcile(t *testing.T) {
	r := proxyRig(t)
	r.docker.Remove(context.Background(), layout.ContainerMailProxy)
	r.e.ReconcileProxy(context.Background(), t.Logf)
	r.assertProxy("1.2.0", dOld, "logins")
}

func TestNewestMailProxy(t *testing.T) {
	r := newRig(t)
	r.ver.digests[layout.MailProxyImage+":1"] = dNew
	for version, ok := range map[string]bool{"1.2.0": true, "1.4.2": true, "1.1.3": false, "main": false, "": false} {
		r.ver.versions = map[string]string{dNew: version}
		if img, err := r.e.NewestProxy(context.Background()); (err == nil) != ok {
			t.Errorf("%q: %+v, %v", version, img, err)
		}
	}
	cur := &state.MailProxy{Current: &state.Image{Digest: dOld, Version: "1.3.0"}}
	if ProxyUpdate(cur, state.Image{Digest: dNew, Version: "1.2.9"}) {
		t.Error("an older release on the tag would replace a newer one")
	}
}

// An install without the mail proxy runs its containers exactly as before.
func TestWebmailSpecWithoutMailProxy(t *testing.T) {
	r := newRig(t)
	img := state.Image{Channel: "stable", Repo: layout.StableImage, Digest: dOld, Version: "1.25.1"}
	args := docker.RunArgs(r.e.Spec(SlotA, img))
	for _, a := range args {
		if a == "--network" || a == "--network-alias" {
			t.Fatalf("%q in %q", a, args)
		}
	}
	if i := slices.Index(args, "--health-cmd"); args[i+1] != "wget --no-verbose --tries=1 --spider http://127.0.0.1:3000/api/health" {
		t.Fatalf("health check %q", args[i+1])
	}
	if b, _ := json.Marshal(r.e.Install); string(b) != `{"schema":1,"hostname":"","proxy":"local","dataLayout":"single","envFile":"/etc/bulwark/webmail.env","volumes":{"/app/data":"bulwark-data"}}` {
		t.Fatalf("install.json changed: %s", b)
	}
	r.e.Install.MailProxy = true
	spec := r.e.Spec(SlotA, img)
	if spec.Network != layout.MailProxyNetwork || !slices.Contains(spec.Env, "LEGACY_PROXY_URL=http://legacy-proxy:8080") {
		t.Fatalf("with the mail proxy: %+v", spec)
	}
}

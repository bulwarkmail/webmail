package engine

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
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

// Mail proxy automatic failed-update rollback when disk fills after start must
// not wipe proxy.db, must remove unpacked files, pause with DiskFull + GB
// needed, and finish cleanly once space is freed and the agent restarts.
func TestMailProxyAutoRollbackFullDiskPausesAndResumes(t *testing.T) {
	r := proxyRig(t)
	r.docker.onRun = func(spec docker.RunSpec) {
		if spec.Name == layout.ContainerMailProxy && digestOf(spec.Image) == dMigrateBroken {
			r.docker.mu.Lock()
			r.docker.volFS[layout.MailProxyVolume] = docker.FSInfo{ID: "fs-proxy", Free: 1024, BlockSize: 4096}
			r.docker.mu.Unlock()
		}
	}
	run := r.updateProxy(dMigrateBroken, "1.3.0")
	if run.Result != control.ResultFailed || run.Reason == nil || *run.Reason != codes.DiskFull {
		t.Fatalf("got %+v, want failed (disk-full)", run)
	}
	if !strings.Contains(run.Note, "GB") {
		t.Fatalf("note missing GB: %q", run.Note)
	}
	if got := r.docker.volumes[layout.MailProxyVolume]["proxy.db"]; got != "migrated" {
		t.Fatalf("proxy.db was wiped: %q", got)
	}
	if r.docker.stagedCount() != 0 {
		t.Fatalf("unpacked proxy dir not removed")
	}
	if r.docker.running(layout.ContainerMailProxy) {
		t.Fatal("mail proxy running while rollback paused")
	}
	p := r.e.State.Get().MailProxy
	if p.Journal == nil || p.Last == nil || *p.Last.Reason != codes.DiskFull {
		t.Fatalf("mailProxy state = %+v", p)
	}

	// Free space and restart agent -> rollback finishes cleanly.
	r.docker.volFS[layout.MailProxyVolume] = docker.FSInfo{ID: "fs-proxy", Free: 10 << 30, BlockSize: 4096}
	r.e = r.engine()
	r.setUpProxy()
	l := r.log("mail-proxy-recover")
	defer l.Close()
	rec := r.e.RecoverProxy(context.Background(), l)
	if rec == nil || rec.Result != control.ResultRolledBack {
		t.Fatalf("recovered = %+v", rec)
	}
	r.assertProxy("1.2.0", dOld, "logins")
}

// Point 4 (mail proxy): CheckRestore runs right after backup; DiskFull aborts
// before starting the new proxy and restarts the old one, while other errors
// only log a warning.
func TestMailProxyUpdateChecksRollbackSpaceBeforeStartingTarget(t *testing.T) {
	t.Run("disk-full-stops-before-starting-target", func(t *testing.T) {
		r := proxyRig(t)
		r.docker.volFS[layout.MailProxyVolume] = docker.FSInfo{ID: "fs-proxy", Free: 1024, BlockSize: 4096}
		startedTarget := false
		r.docker.onRun = func(spec docker.RunSpec) {
			if digestOf(spec.Image) == dNew {
				startedTarget = true
			}
		}
		run := r.updateProxy(dNew, "1.2.1")
		if run.Result != control.ResultFailed || run.Reason == nil || *run.Reason != codes.DiskFull {
			t.Fatalf("got %+v, want failed (disk-full)", run)
		}
		if startedTarget {
			t.Fatal("started target mail proxy despite insufficient rollback space")
		}
		if slices.Contains(r.e.State.Get().MailProxy.Skipped, "1.2.1") {
			t.Fatal("disk-full must not skip target mail proxy")
		}
		r.assertProxy("1.2.0", dOld, "logins")
	})

	t.Run("other-check-error-only-warns", func(t *testing.T) {
		r := proxyRig(t)
		r.docker.volFSErr = map[string]error{layout.MailProxyVolume: errors.New("stat failed")}
		run := r.updateProxy(dNew, "1.2.1")
		if run.Result != control.ResultOK {
			t.Fatalf("non-disk-full check error blocked mail proxy update: %+v", run)
		}
		r.assertProxy("1.2.1", dNew, "new-format")
	})
}

func TestMailProxyPausedNotesTellTheTruth(t *testing.T) {
	t.Run("failed-undo-between-two-states", func(t *testing.T) {
		r := proxyRig(t)
		r.updateProxy(dNew, "1.2.1")
		r.docker.onSwap = func(volume, dirName string) error { return errors.New("swap io") }
		r.docker.onUndo = func(volume, dirName string) error { return errors.New("undo io") }
		run := r.e.RollbackProxy(context.Background(), true, r.log("mail-proxy-rollback"))
		if run.Result != control.ResultFailed {
			t.Fatalf("got %+v", run)
		}
		if !strings.Contains(run.Note, "between two states") || !strings.Contains(run.Note, "don't start the mail proxy by hand") {
			t.Fatalf("unexpected note: %q", run.Note)
		}
		if strings.Contains(run.Note, "not changed") {
			t.Fatalf("note falsely claimed data was not changed: %q", run.Note)
		}
	})

	t.Run("failed-discard-after-commit", func(t *testing.T) {
		r := proxyRig(t)
		r.updateProxy(dNew, "1.2.1")
		r.docker.onDiscard = func(volume, dirName string) error { return errors.New("rm busy") }
		run := r.e.RollbackProxy(context.Background(), true, r.log("mail-proxy-rollback"))
		if run.Result != control.ResultFailed {
			t.Fatalf("got %+v", run)
		}
		if !strings.Contains(run.Note, "backup is in place, only the old copy couldn't be removed") {
			t.Fatalf("unexpected note: %q", run.Note)
		}
		if strings.Contains(run.Note, "not changed") {
			t.Fatalf("note falsely claimed data was not changed: %q", run.Note)
		}
	})
}

func TestMailProxyRollbackRestoreDataFullDiskKeepsRunning(t *testing.T) {
	r := proxyRig(t)
	if run := r.updateProxy(dNew, "1.2.1"); run.Result != control.ResultOK {
		t.Fatalf("%+v", run)
	}
	r.docker.volFS[layout.MailProxyVolume] = docker.FSInfo{ID: "fs-proxy", Free: 1024, BlockSize: 4096}
	l := r.log("mail-proxy-rollback")
	defer l.Close()
	run := r.e.RollbackProxy(context.Background(), true, l)
	if run.Result != control.ResultFailed || run.Reason == nil || *run.Reason != codes.DiskFull {
		t.Fatalf("got %+v", run)
	}
	if !strings.Contains(run.Note, "GB") || !strings.Contains(run.Note, "kept running") {
		t.Fatalf("note = %q", run.Note)
	}
	r.assertProxy("1.2.1", dNew, "new-format")
}

func TestMailProxyRollbackCrashRecovery(t *testing.T) {
	for _, phase := range []string{state.PhaseStage, state.PhaseSwap, state.PhaseCommit} {
		t.Run(phase, func(t *testing.T) {
			r := proxyRig(t)
			if run := r.updateProxy(dNew, "1.2.1"); run.Result != control.ResultOK {
				t.Fatalf("%+v", run)
			}
			crashed := false
			r.e.Changed = func() {
				if p := r.e.State.Get().MailProxy; p != nil && p.Journal != nil && p.Journal.RestorePhase == phase {
					if p.Journal.Step != proxyStepWatch {
						t.Errorf("mailProxy journal step = %q, want %q for 1.26.3 guard compatibility", p.Journal.Step, proxyStepWatch)
					}
					r.e.Changed = nil
					panic("crash")
				}
			}
			func() {
				defer func() {
					if recover() != nil {
						crashed = true
					}
				}()
				r.e.RollbackProxy(context.Background(), true, r.log("mail-proxy-rollback"))
			}()
			if !crashed {
				t.Fatalf("never reached %s", phase)
			}
			r.e = r.engine()
			r.setUpProxy()
			rec := r.e.RecoverProxy(context.Background(), r.log("mail-proxy-recover"))
			if rec == nil {
				t.Fatal("no recovery")
			}
			if phase == state.PhaseCommit {
				if rec.Result != control.ResultOK {
					t.Fatalf("commit recovery = %+v", rec)
				}
				r.assertProxy("1.2.0", dOld, "logins")
			} else {
				if rec.Result != control.ResultFailed || *rec.Reason != codes.Interrupted {
					t.Fatalf("%s recovery = %+v", phase, rec)
				}
				r.assertProxy("1.2.1", dNew, "new-format")
			}
			if r.docker.stagedCount() != 0 {
				t.Fatalf("leftover staged dirs after %s recovery", phase)
			}
		})
	}
}

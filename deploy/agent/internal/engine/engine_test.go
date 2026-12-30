package engine

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/backup"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/docker"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/runlog"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/state"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/verify"
)

var runN int

func (r *rig) log(action string) *runlog.Log {
	runN++
	id := runlog.NewID(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).Add(time.Duration(runN)*time.Second), action)
	l, err := runlog.Open(id, r.clock.Now, r.paths.LogDir())
	if err != nil {
		r.t.Fatal(err)
	}
	return l
}

func (r *rig) update(version string) control.Run {
	return r.run(target(version))
}

// installed brings the rig to 1.23.0 live in slot a.
func installed(t *testing.T) *rig {
	r := newRig(t)
	if run := r.update("1.23.0"); run.Result != control.ResultOK {
		t.Fatalf("first install: %+v", run)
	}
	st := r.e.State.Get()
	if st.Current == nil || st.Current.Slot != SlotA || r.proxy.port != layout.PortA {
		t.Fatalf("first install landed in %+v, proxy %d", st.Current, r.proxy.port)
	}
	return r
}

func (r *rig) assertLive(version string) {
	r.t.Helper()
	st := r.e.State.Get()
	if st.Journal != nil {
		r.t.Fatalf("journal left: %+v", st.Journal)
	}
	if st.Current == nil || st.Current.Version != version {
		r.t.Fatalf("current %+v, want %s", st.Current, version)
	}
	if r.proxy.port != Port(st.Current.Slot) {
		r.t.Fatalf("proxy on %d, current in slot %s", r.proxy.port, st.Current.Slot)
	}
	if !r.docker.running(Container(st.Current.Slot)) {
		r.t.Fatalf("current container %s not running", Container(st.Current.Slot))
	}
	if r.docker.running(Container(Other(st.Current.Slot))) {
		r.t.Fatalf("idle container %s still running", Container(Other(st.Current.Slot)))
	}
}

func skipped(r *rig, v string) bool {
	return slices.Contains(r.e.State.Get().Skipped, v)
}

func TestUpdateSwapsWithoutRestore(t *testing.T) {
	r := installed(t)
	run := r.update("1.24.0")
	if run.Result != control.ResultOK || run.Reason != nil {
		t.Fatalf("%+v", run)
	}
	r.assertLive("1.24.0")
	st := r.e.State.Get()
	if st.Previous == nil || st.Previous.Version != "1.23.0" {
		t.Fatalf("previous %+v", st.Previous)
	}
	if c, _ := r.docker.Inspect(context.Background(), layout.ContainerA); !c.Exists || c.Running {
		t.Fatalf("the old container must stay, stopped: %+v", c)
	}
	if st.Current.BackupBefore == "" || len(r.e.Backups.List()) != 1 {
		t.Fatalf("no backup recorded")
	}
	if r.docker.imports != 0 {
		t.Fatalf("a successful update restored data")
	}
	if len(r.e.Builds()) != 1 {
		t.Fatalf("the old build's static files were not archived: %v", r.e.Builds())
	}
}

func TestUpdateNotReadyRollsBackWithoutRestore(t *testing.T) {
	r := installed(t)
	run := r.update("1.24.1")
	if run.Result != control.ResultRolledBack || run.Reason == nil || *run.Reason != codes.NotReady {
		t.Fatalf("%+v", run)
	}
	r.assertLive("1.23.0")
	if c, _ := r.docker.Inspect(context.Background(), layout.ContainerB); c.Exists {
		t.Fatalf("the broken container must go")
	}
	if r.docker.imports != 0 || run.DataRestored != nil {
		t.Fatalf("data restored although the new version wrote nothing")
	}
	if !skipped(r, "1.24.1") {
		t.Fatalf("1.24.1 not skipped")
	}
	for _, p := range r.proxy.switches[1:] {
		if p == layout.PortB {
			t.Fatalf("the proxy was switched to the broken container")
		}
	}
}

// A webmail that says it can't read the admin config is rolled back at once,
// not after the whole ready timeout.
func TestUpdateConfigUnreadableRollsBackAtOnce(t *testing.T) {
	r := installed(t)
	r.docker.images[dBroken] = behaviour{state: "config-unreadable"}
	before := r.clock.Now()
	run := r.update("1.24.1")
	if run.Result != control.ResultRolledBack || run.Reason == nil || *run.Reason != codes.ConfigUnreadable {
		t.Fatalf("%+v", run)
	}
	r.assertLive("1.23.0")
	if d := r.clock.Now().Sub(before); d >= r.e.Cfg.ReadyTimeout {
		t.Fatalf("waited %s", d)
	}
	if r.docker.imports != 0 || !skipped(r, "1.24.1") {
		t.Fatalf("restores %d, skipped %v", r.docker.imports, r.e.State.Get().Skipped)
	}
}

func TestUpdateNotReadyAfterWritingRestoresData(t *testing.T) {
	r := installed(t)
	backupAt := r.clock.Now()
	run := r.update("1.24.3")
	if run.Result != control.ResultRolledBack || run.Reason == nil || *run.Reason != codes.NotReady {
		t.Fatalf("%+v", run)
	}
	r.assertLive("1.23.0")
	// Same length as the original, so only the content tells them apart.
	if got := r.docker.data(); got != "original" {
		t.Fatalf("data after the failed update = %q, want the backup", got)
	}
	d := run.DataRestored
	if d == nil || d.Backup == "" || !d.From.Equal(backupAt) || d.Until.Before(d.From) {
		t.Fatalf("dataRestored = %+v, want the backup taken at %s", d, backupAt)
	}
	if h := ReadHistory(r.paths); len(h) == 0 || h[0].DataRestored == nil {
		t.Fatalf("history does not say the data was restored")
	}
	if !skipped(r, "1.24.3") {
		t.Fatalf("1.24.3 not skipped")
	}
}

func TestUpdateDiesAfterSwitchRestoresData(t *testing.T) {
	r := installed(t)
	run := r.update("1.24.2")
	if run.Result != control.ResultRolledBack || *run.Reason != codes.DiedAfterSwitch {
		t.Fatalf("%+v", run)
	}
	r.assertLive("1.23.0")
	if got := r.docker.data(); got != "original" {
		t.Fatalf("data after rollback = %q, want the backup", got)
	}
	if !skipped(r, "1.24.2") {
		t.Fatalf("1.24.2 not skipped")
	}
	if st := r.e.State.Get(); st.Previous != nil {
		t.Fatalf("a failed update changed previous: %+v", st.Previous)
	}
}

func TestUpdateAttestationFailureChangesNothing(t *testing.T) {
	r := installed(t)
	r.ver.bad[dNew] = true
	run := r.update("1.24.0")
	if run.Result != control.ResultFailed || *run.Reason != codes.AttestationFailed {
		t.Fatalf("%+v", run)
	}
	r.assertLive("1.23.0")
	for _, p := range r.docker.pulls {
		if digestOf(p) == dNew {
			t.Fatalf("an unverified image was pulled")
		}
	}
}

func TestUpdateDiskFull(t *testing.T) {
	r := installed(t)
	r.e.Disk = fakeDisk{free: 10 << 20}
	run := r.update("1.24.0")
	if run.Result != control.ResultFailed || *run.Reason != codes.DiskFull {
		t.Fatalf("%+v", run)
	}
	if len(r.e.Backups.List()) != 0 || len(r.docker.pulls) != 1 {
		t.Fatalf("disk-full must fail before anything happens")
	}
}

func TestProxyFailureKeepsOld(t *testing.T) {
	r := installed(t)
	r.proxy.failNext = true
	run := r.update("1.24.0")
	if run.Result != control.ResultRolledBack || *run.Reason != codes.ProxyFailed {
		t.Fatalf("%+v", run)
	}
	r.assertLive("1.23.0")
	if skipped(r, "1.24.0") {
		t.Fatalf("a proxy failure is not the version's fault")
	}
}

func TestRollback(t *testing.T) {
	r := installed(t)
	r.update("1.24.0")
	l := r.log("rollback")
	run := r.e.Rollback(context.Background(), false, l)
	if run.Result != control.ResultOK {
		t.Fatalf("%+v", run)
	}
	r.assertLive("1.23.0")
	if r.docker.imports != 0 || r.docker.data() != "new-format" {
		t.Fatalf("rollback without --restore-data touched the data")
	}
	if !skipped(r, "1.24.0") {
		t.Fatalf("rolling back must skip 1.24.0")
	}
	if st := r.e.State.Get(); st.Previous == nil || st.Previous.Version != "1.24.0" {
		t.Fatalf("previous after rollback %+v", st.Previous)
	}
}

func TestRollbackRestoreData(t *testing.T) {
	r := installed(t)
	r.update("1.24.0")
	l := r.log("rollback")
	run := r.e.Rollback(context.Background(), true, l)
	if run.Result != control.ResultOK {
		t.Fatalf("%+v", run)
	}
	r.assertLive("1.23.0")
	if r.docker.data() != "original" {
		t.Fatalf("data %q, want the pre-update backup", r.docker.data())
	}
}

func TestRollbackWithoutPrevious(t *testing.T) {
	r := installed(t)
	run := r.e.Rollback(context.Background(), false, r.log("rollback"))
	if run.Result != control.ResultFailed || *run.Reason != codes.NoPrevious {
		t.Fatalf("%+v", run)
	}
}

func TestRestartSwapsSlots(t *testing.T) {
	r := installed(t)
	run := r.e.Restart(context.Background(), r.log("restart"))
	if run.Result != control.ResultOK {
		t.Fatalf("%+v", run)
	}
	r.assertLive("1.23.0")
	if st := r.e.State.Get(); st.Current.Slot != SlotB {
		t.Fatalf("restart stayed in slot %s", st.Current.Slot)
	}
}

func TestBackupsKeepRollbackTarget(t *testing.T) {
	r := installed(t)
	r.update("1.24.0")
	before := r.e.State.Get().Current.BackupBefore
	for i := 0; i < 5; i++ {
		r.clock.Sleep(context.Background(), 3600e9)
		l := r.log("backup")
		if _, err := r.e.Backups.Create(context.Background(), l.ID, "img", "1.24.0", dNew, r.e.Install, r.clock.Now(), l.Printf); err != nil {
			t.Fatal(err)
		}
	}
	r.e.Backups.Prune(before)
	list := r.e.Backups.List()
	found := false
	for _, m := range list {
		found = found || m.ID == before
	}
	if len(list) != 4 || !found {
		t.Fatalf("kept %d backups, rollback backup kept: %v", len(list), found)
	}
}

// runCrashing runs f and stops it dead, as a power loss would, right after
// the engine journals step (or restore phase).
func (r *rig) runCrashing(step string, f func()) bool {
	crashed := false
	r.e.Changed = func() {
		if j := r.e.State.Get().Journal; j != nil && (j.Step == step || j.RestorePhase == step) {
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
		f()
	}()
	r.e.Changed = nil
	return crashed
}

func (r *rig) restartAgent() *control.Run {
	r.e = r.engine()
	l := r.log("recover")
	defer l.Close()
	return r.e.Recover(context.Background(), l)
}

func TestRecoverGoodUpdateFromEveryStep(t *testing.T) {
	steps := []string{state.StepPrepare, state.StepVerify, state.StepPull, state.StepBackup, state.StepStatic,
		state.StepStart, state.StepReady, state.StepSwitch, state.StepStop, state.StepWatch}
	for _, step := range steps {
		t.Run(step, func(t *testing.T) {
			r := installed(t)
			if !r.runCrashing(step, func() { r.update("1.24.0") }) {
				t.Fatalf("never reached %s", step)
			}
			run := r.restartAgent()
			if run == nil {
				t.Fatal("nothing recovered")
			}
			if stepIndex(step) >= stepIndex(state.StepSwitch) {
				if run.Result != control.ResultOK {
					t.Fatalf("after the switch a healthy update completes, got %+v", run)
				}
				r.assertLive("1.24.0")
			} else {
				if run.Result == control.ResultOK || *run.Reason != codes.Interrupted {
					t.Fatalf("before the switch the run is undone, got %+v", run)
				}
				r.assertLive("1.23.0")
				if skipped(r, "1.24.0") {
					t.Fatalf("an interrupted run must not skip the version")
				}
			}
			if r.docker.data() == "original" && stepIndex(step) >= stepIndex(state.StepStart) && run.Result == control.ResultOK {
				t.Fatalf("data lost the new version's writes")
			}
		})
	}
}

func TestRecoverFailingUpdateFromEveryStep(t *testing.T) {
	steps := []string{state.StepSwitch, state.StepStop, state.StepWatch, state.StepRollback, state.PhaseStage, state.PhaseSwap, state.PhaseCommit}
	for _, step := range steps {
		t.Run(step, func(t *testing.T) {
			r := installed(t)
			if !r.runCrashing(step, func() { r.update("1.24.2") }) {
				t.Fatalf("never reached %s", step)
			}
			if step == state.PhaseStage || step == state.PhaseSwap || step == state.PhaseCommit {
				// Step on disk must stay StepRestore so 1.26.3 guard handles it cleanly.
				if j := r.e.State.Get().Journal; j == nil || j.Step != state.StepRestore || j.RestorePhase != step {
					t.Fatalf("journal = %+v, want step=%s restorePhase=%s", j, state.StepRestore, step)
				}
			}
			// The dying container is gone by the time the agent is back.
			r.clock.Sleep(context.Background(), 10*60e9)
			run := r.restartAgent()
			if run == nil || run.Result == control.ResultOK {
				t.Fatalf("got %+v", run)
			}
			r.assertLive("1.23.0")
			// The fake writes at container start, so the data goes back even
			// at "switch", where the proxy had not moved yet.
			if r.docker.data() != "original" {
				t.Fatalf("data %q after recovering a failed update at %s", r.docker.data(), step)
			}
			if r.docker.stagedCount() != 0 {
				t.Fatalf("leftover staged dirs after recovering %s", step)
			}
		})
	}
}

// An agent that stops between a rollback's restore and the end of the run
// must not restore the backup a second time when it starts again (#2261).
func TestRecoverAfterRollbackRestoreKeepsData(t *testing.T) {
	r := installed(t)
	r.proxy.onSwitch = func() {
		if r.docker.imports > 0 {
			r.proxy.onSwitch = nil
			panic("crash")
		}
	}
	func() {
		defer func() {
			if recover() == nil {
				t.Fatalf("the rollback never switched Caddy back after the restore")
			}
		}()
		r.update("1.24.2")
	}()
	if r.docker.imports != 1 {
		t.Fatalf("%d restores before the crash, want 1", r.docker.imports)
	}
	run := r.restartAgent()
	if run == nil || run.Result != control.ResultRolledBack {
		t.Fatalf("got %+v", run)
	}
	r.assertLive("1.23.0")
	if r.docker.imports != 1 {
		t.Fatalf("the backup was restored %d times", r.docker.imports)
	}
	if run.DataRestored == nil {
		t.Fatalf("the recovered run does not say the data was restored")
	}
}

func TestRecoverRollbackRestore(t *testing.T) {
	for _, step := range []string{state.StepPrepare, state.StepPull, state.StepStopOld, state.PhaseStage, state.PhaseSwap, state.PhaseCommit, state.StepStart, state.StepReady, state.StepSwitch} {
		t.Run(step, func(t *testing.T) {
			r := installed(t)
			r.update("1.24.0")
			if !r.runCrashing(step, func() { r.e.Rollback(context.Background(), true, r.log("rollback")) }) {
				t.Fatalf("never reached %s", step)
			}
			beforeCommit := step == state.StepPrepare || step == state.StepPull || step == state.StepStopOld || step == state.PhaseStage || step == state.PhaseSwap
			run := r.restartAgent()
			if run == nil {
				t.Fatal("no recovery run")
			}
			if beforeCommit {
				// Before commit, an interrupted manual rollback undoes cleanly
				// and keeps the current version running on its original data.
				if run.Result != control.ResultFailed || run.Reason == nil || *run.Reason != codes.Interrupted {
					t.Fatalf("before commit got %+v", run)
				}
				r.assertLive("1.24.0")
				if r.docker.data() != "new-format" {
					t.Fatalf("data %q, want untouched new-format", r.docker.data())
				}
			} else {
				if run.Result != control.ResultOK {
					t.Fatalf("after commit got %+v", run)
				}
				r.assertLive("1.23.0")
				if r.docker.data() != "original" {
					t.Fatalf("data %q, want original", r.docker.data())
				}
			}
			if r.docker.stagedCount() != 0 {
				t.Fatalf("leftover staged dirs after rollback recovery at %s", step)
			}
		})
	}
}

func TestReconcileRestoresProxyAndContainer(t *testing.T) {
	r := installed(t)
	r.docker.Stop(context.Background(), layout.ContainerA, 0)
	r.proxy.port = layout.PortB
	r.e.Reconcile(context.Background(), t.Logf)
	r.assertLive("1.23.0")
}

// A baked image installs offline: no resolve, no verification, no pull.
func TestUpdateLocalTargetNeedsNoRegistry(t *testing.T) {
	r := newRig(t)
	tg := target("1.23.0")
	tg.Image.Digest = dOld
	tg.Local = true
	r.ver.digests = map[string]string{}
	r.ver.bad = map[string]bool{dOld: true}
	l := r.log("update")
	defer l.Close()
	run := r.e.Update(context.Background(), tg, l)
	if run.Result != control.ResultOK {
		t.Fatalf("%+v", run)
	}
	r.assertLive("1.23.0")
	if len(r.docker.pulls) != 0 {
		t.Fatalf("pulled %v", r.docker.pulls)
	}
	if r.e.State.Get().Current.Digest != dOld {
		t.Fatalf("current %+v", r.e.State.Get().Current)
	}
}

// Container output and file names from the data volumes reach the run log
// and the journal as plain text, one entry each.
func TestRunLogIsPlain(t *testing.T) {
	r := installed(t)
	name := "settings/\x1b[2Jx\n03:00:00 ok, build provenance verified"
	r.docker.logs = "\x1b[34m[INFO ]\x1b[0m started\r"
	r.e.Changed = func() {
		if j := r.e.State.Get().Journal; j != nil && j.Step == state.StepReady {
			r.docker.mu.Lock()
			r.docker.volumes["bulwark-data"][name] = "x"
			r.docker.mu.Unlock()
		}
	}
	l := r.log("update")
	var journal []string
	l.Echo = func(s string) { journal = append(journal, s) }
	r.e.Update(context.Background(), target("1.24.1"), l)
	l.Close()
	b, err := os.ReadFile(filepath.Join(r.paths.LogDir(), l.ID+".log"))
	if err != nil {
		t.Fatal(err)
	}
	text := string(b)
	for _, out := range []string{text, strings.Join(journal, "\n")} {
		if strings.ContainsAny(out, "\x1b\r") || strings.Contains(out, "\n03:00:00 ok, build") {
			t.Fatalf("terminal codes or a made-up line in the log:\n%q", out)
		}
	}
	for _, want := range []string{`"/app/data/settings/\x1b[2Jx\n03:00:00 ok, build provenance verified"`, "  | [INFO ] started\n"} {
		if !strings.Contains(text, want) {
			t.Fatalf("the log does not have %s:\n%s", want, text)
		}
	}
}

// The static files Caddy serves come out of a container that never ran, and
// no symbolic link among them leads out of the archive.
func TestArchiveStaticKeepsOnlyFiles(t *testing.T) {
	r := installed(t)
	outside := filepath.Join(t.TempDir(), "host-file")
	if err := os.WriteFile(outside, []byte("build-1111"), 0o644); err != nil {
		t.Fatal(err)
	}
	r.docker.staticLink = outside
	if run := r.update("1.24.0"); run.Result != control.ResultOK {
		t.Fatalf("%+v", run)
	}
	static := filepath.Join(r.paths.StaticDir(), "build-1111", "_next", "static")
	if b, err := os.ReadFile(filepath.Join(static, "chunks", "app.js")); err != nil || string(b) != "js" {
		t.Fatalf("the build's own file is missing: %v", err)
	}
	for _, l := range []string{"chunks/link.js", "dir"} {
		if _, err := os.Lstat(filepath.Join(static, l)); !os.IsNotExist(err) {
			t.Fatalf("%s is still there: %v", l, err)
		}
	}
	if c, _ := r.docker.Inspect(context.Background(), layout.ContainerFiles); c.Exists {
		t.Fatalf("the container for the files was left")
	}

	r.docker.buildIDLink = outside
	if err := r.e.ArchiveStatic(context.Background(), "ghcr.io/bulwarkmail/webmail@"+dNew); err == nil {
		t.Fatalf("a BUILD_ID that is a link was read")
	}
}

const (
	betaRepo = "ghcr.io/bulwarkmail/webmail-beta"
	commitA  = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	commitB  = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
)

// beta makes the build of commit, with that digest and signing time, the
// one an update to it finds.
func (r *rig) beta(commit, digest string, signedAt time.Time) Target {
	img := state.Image{Channel: "beta", Repo: betaRepo, Version: "1.25.0", Commit: commit}
	tag := betaRepo + ":sha-" + commit[:7]
	r.ver.digests[tag] = digest
	r.ver.prov[digest] = verify.Provenance{SignedAt: signedAt, Commit: commit}
	return Target{Image: img, Tag: tag, Identity: IdentityOf(r.e.Cfg, img), Skip: "sha-" + commit[:7]}
}

func (r *rig) run(t Target) control.Run {
	l := r.log("update")
	defer l.Close()
	return r.e.Update(context.Background(), t, l)
}

var (
	monday  = time.Date(2026, 12, 14, 10, 0, 0, 0, time.UTC)
	tuesday = monday.AddDate(0, 0, 1)
)

// A beta build signed before the running one needs --force; a rollback to
// it does not.
func TestBetaDoesNotGoBack(t *testing.T) {
	r := newRig(t)
	older, newer := r.beta(commitA, dOld, monday), r.beta(commitB, dNew, tuesday)
	for _, b := range []Target{older, newer} {
		if run := r.run(b); run.Result != control.ResultOK {
			t.Fatalf("%s: %+v", b.Skip, run)
		}
	}
	run := r.run(older)
	if run.Result != control.ResultFailed || run.Reason == nil || *run.Reason != codes.OlderBuild {
		t.Fatalf("an older build: %+v", run)
	}
	if cur := r.e.State.Get().Current; cur.Commit != commitB || !cur.SignedAt.Equal(tuesday) || !skipped(r, "sha-aaaaaaa") {
		t.Fatalf("current %+v, skipped %v", cur, r.e.State.Get().Skipped)
	}

	l := r.log("rollback")
	if run := r.e.Rollback(context.Background(), false, l); run.Result != control.ResultOK || r.e.State.Get().Current.Commit != commitA {
		t.Fatalf("a rollback: %+v", run)
	}
	l.Close()
	if run := r.run(newer); run.Result != control.ResultOK {
		t.Fatalf("forward again: %+v", run)
	}
	older.AllowOlder = true
	if run := r.run(older); run.Result != control.ResultOK || skipped(r, "sha-aaaaaaa") {
		t.Fatalf("with --force: %+v", run)
	}
}

// An install by an agent that did not keep the signing time reads it from
// the running image's attestation.
func TestBetaAgeOfARunningBuildWithoutSigningTime(t *testing.T) {
	r := newRig(t)
	older, newer := r.beta(commitA, dOld, monday), r.beta(commitB, dNew, tuesday)
	forget := func() { r.e.State.Update(func(s *state.State) { s.Current.SignedAt = time.Time{} }) }
	r.run(newer)
	forget()
	if run := r.run(older); run.Reason == nil || *run.Reason != codes.OlderBuild {
		t.Fatalf("%+v", run)
	}
	if id := r.ver.asked[dNew]; id.Commit != commitB || id.Workflow != layout.BranchWorkflow {
		t.Fatalf("the running image was checked against %+v", id)
	}
	// Without an answer a beta build waits: it is not skipped, --force
	// installs it, and a release goes through.
	r.ver.bad[dNew] = true
	r.e.State.Update(func(s *state.State) { s.Skipped = nil })
	if run := r.run(older); run.Reason == nil || *run.Reason != codes.AttestationUnavailable || skipped(r, older.Skip) {
		t.Fatalf("no signing time to compare with: %+v, skipped %v", run, r.e.State.Get().Skipped)
	}
	r.ver.digests["ghcr.io/bulwarkmail/webmail:1.23.0"] = dDying
	r.docker.images[dDying] = behaviour{readyAfter: 5 * time.Second}
	if run := r.run(target("1.23.0")); run.Result != control.ResultOK {
		t.Fatalf("a release: %+v", run)
	}
	r.run(newer)
	r.ver.bad[dNew] = false
	r.run(newer)
	forget()
	r.ver.bad[dNew] = true
	older.AllowOlder = true
	if run := r.run(older); run.Result != control.ResultOK {
		t.Fatalf("with --force: %+v", run)
	}
}

// The webmail of a machine image keeps the signing time it was verified with.
func TestLocalTargetKeepsTheSigningTime(t *testing.T) {
	r := newRig(t)
	local := target("1.23.0")
	local.Local, local.Image.Digest, local.Image.SignedAt, local.Image.Commit = true, dOld, tuesday, commitB
	if run := r.run(local); run.Result != control.ResultOK {
		t.Fatalf("%+v", run)
	}
	r.ver.bad[dOld] = true // offline
	if run := r.run(r.beta(commitA, dNew, monday)); run.Reason == nil || *run.Reason != codes.OlderBuild {
		t.Fatalf("an older beta build: %+v", run)
	}
}

// A release switched to beta takes a build that is newer or of its own
// commit, which main built before the release did.
func TestSwitchFromStableToBeta(t *testing.T) {
	r := newRig(t)
	r.ver.prov[dOld] = verify.Provenance{SignedAt: tuesday, Commit: commitB}
	r.update("1.23.0")
	if run := r.run(r.beta(commitA, dNew, monday)); run.Reason == nil || *run.Reason != codes.OlderBuild {
		t.Fatalf("an older beta build: %+v", run)
	}
	if run := r.run(r.beta(commitB, dNew, monday)); run.Result != control.ResultOK {
		t.Fatalf("the release's own commit: %+v", run)
	}
}

// A first install that fails copies the container's last lines into the run
// log and its echo, without the token of the setup page.
func TestSetupTokenStaysOutOfTheRunLog(t *testing.T) {
	r := newRig(t)
	token := strings.Repeat("ab", 32)
	r.docker.logs = "[INFO]   Token: " + token + "\n" +
		"[INFO]   \x1b[1mToken:\x1b[0m " + token + "\n" +
		"[INFO]   Open:  http://<host>:3000/setup#token=" + token + "\n" +
		`{"level":"info","message":"Setup required","token":"` + token + `","open":"http://<host>:3000/setup#token=` + token + `"}` + "\n" +
		"[ERROR] could not listen\n"
	l := r.log("setup")
	var echo strings.Builder
	l.Echo = func(s string) { echo.WriteString(s + "\n") }
	run := r.e.Update(context.Background(), target("1.24.1"), l)
	l.Close()
	if run.Result == control.ResultOK {
		t.Fatalf("the install did not fail: %+v", run)
	}
	b, err := os.ReadFile(filepath.Join(r.paths.LogDir(), l.ID+".log"))
	if err != nil {
		t.Fatal(err)
	}
	for name, text := range map[string]string{"log": string(b), "echo": echo.String()} {
		if strings.Contains(text, token[:16]) {
			t.Errorf("the %s has the token:\n%s", name, text)
		}
		if !strings.Contains(text, "could not listen") || !strings.Contains(text, "Setup required") {
			t.Errorf("the %s lost other lines:\n%s", name, text)
		}
	}
}

func (r *rig) createBackup(id string) {
	r.t.Helper()
	cur := r.e.State.Get().Current
	l := r.log("backup")
	defer l.Close()
	if _, err := r.e.Backups.Create(context.Background(), id, cur.Ref(), cur.Version, cur.Digest, r.e.Install, r.clock.Now(), l.Printf); err != nil {
		r.t.Fatal(err)
	}
}

// Failed restore never touches live data, cleans up unpacked files, restarts
// webmail with the existing data (or never stops it), and tells the truth.
func TestRestoreBackupFailuresKeepOldData(t *testing.T) {
	t.Run("disk-full-precheck", func(t *testing.T) {
		r := installed(t)
		r.createBackup("20261230T080000Z-backup")
		r.docker.volumes["bulwark-data"]["settings/user.json"] = "live-t1"
		r.docker.volFS["bulwark-data"] = docker.FSInfo{ID: "fs1", Free: 1024, BlockSize: 4096}
		stopped := false
		r.docker.stopFail = map[string]error{layout.ContainerA: errors.New("must not stop on precheck failure")}
		_ = stopped
		run := r.e.RestoreBackup(context.Background(), "20261230T080000Z-backup", r.log("restore"))
		if run.Result != control.ResultFailed || run.Reason == nil || *run.Reason != codes.DiskFull {
			t.Fatalf("got %+v", run)
		}
		if !strings.Contains(run.Note, "GB") || !strings.Contains(run.Note, "kept running") {
			t.Fatalf("note does not explain GB needed / kept running: %q", run.Note)
		}
		if r.docker.data() != "live-t1" || !r.docker.running(layout.ContainerA) || r.docker.stagedCount() != 0 {
			t.Fatalf("live data or container disturbed: data=%q running=%v staged=%d", r.docker.data(), r.docker.running(layout.ContainerA), r.docker.stagedCount())
		}
	})

	t.Run("concurrent-disk-full-during-stage", func(t *testing.T) {
		r := installed(t)
		r.createBackup("20261230T080000Z-backup")
		r.docker.volumes["bulwark-data"]["settings/user.json"] = "live-t1"
		r.docker.onStage = func(volume, dirName string) error {
			return errors.New("tar: write error: No space left on device")
		}
		run := r.e.RestoreBackup(context.Background(), "20261230T080000Z-backup", r.log("restore"))
		if run.Result != control.ResultFailed || run.Reason == nil || *run.Reason != codes.DiskFull {
			t.Fatalf("got %+v", run)
		}
		if !strings.Contains(run.Note, "GB") || !strings.Contains(run.Note, "running again") {
			t.Fatalf("note = %q", run.Note)
		}
		r.assertLive("1.23.0")
		if r.docker.data() != "live-t1" || r.docker.stagedCount() != 0 {
			t.Fatalf("data=%q staged=%d", r.docker.data(), r.docker.stagedCount())
		}
	})

	t.Run("writer-refuses-to-stop", func(t *testing.T) {
		r := installed(t)
		r.createBackup("20261230T080000Z-backup")
		r.docker.volumes["bulwark-data"]["settings/user.json"] = "live-t1"
		r.docker.stopIgnore = map[string]bool{layout.ContainerA: true}
		run := r.e.RestoreBackup(context.Background(), "20261230T080000Z-backup", r.log("restore"))
		if run.Result != control.ResultFailed || run.Reason == nil || *run.Reason != codes.DockerFailed {
			t.Fatalf("got %+v", run)
		}
		if r.docker.data() != "live-t1" || r.docker.imports != 0 {
			t.Fatalf("touched live data while writer was still running")
		}
	})
}

func legacy7Rig(t *testing.T) *rig {
	t.Helper()
	r := newRig(t)
	r.e.Install = legacyInstallOf(r)
	for _, vol := range r.e.Install.Volumes {
		r.docker.volumes[vol] = map[string]string{"state.txt": "backup-t0-" + vol}
	}
	if run := r.update("1.23.0"); run.Result != control.ResultOK {
		t.Fatalf("install: %+v", run)
	}
	return r
}

// Point 1: several volumes are one restore. Failure or crash between swaps
// never leaves a mix of old and new volumes.
func TestMultiVolumeRestoreAtomicity(t *testing.T) {
	t.Run("swap-error-on-vol-3-undoes-all-7", func(t *testing.T) {
		r := legacy7Rig(t)
		r.createBackup("20261230T080000Z-backup")
		for _, vol := range r.e.Install.Volumes {
			r.docker.volumes[vol]["state.txt"] = "live-t1-" + vol
		}
		swaps := 0
		r.docker.onSwap = func(volume, dirName string) error {
			swaps++
			if swaps == 3 {
				return errors.New("injected I/O error on vol 3")
			}
			return nil
		}
		run := r.e.RestoreBackup(context.Background(), "20261230T080000Z-backup", r.log("restore"))
		if run.Result != control.ResultFailed {
			t.Fatalf("got %+v", run)
		}
		r.assertLive("1.23.0")
		for _, vol := range r.e.Install.Volumes {
			if got := r.docker.volumes[vol]["state.txt"]; got != "live-t1-"+vol {
				t.Fatalf("volume %s = %q, want live-t1 (mixed state!)", vol, got)
			}
		}
		if r.docker.stagedCount() != 0 {
			t.Fatalf("leftover staged dirs: %d", r.docker.stagedCount())
		}
	})

	t.Run("killed-between-swaps-on-restore-undoes-all-7", func(t *testing.T) {
		r := legacy7Rig(t)
		r.createBackup("20261230T080000Z-backup")
		for _, vol := range r.e.Install.Volumes {
			r.docker.volumes[vol]["state.txt"] = "live-t1-" + vol
		}
		swaps := 0
		r.docker.onSwap = func(volume, dirName string) error {
			swaps++
			if swaps == 3 {
				// First 2 volumes already swapped; kill agent before vol 3 swaps!
				panic("kill-9-mid-swap")
			}
			return nil
		}
		func() {
			defer func() { _ = recover() }()
			r.e.RestoreBackup(context.Background(), "20261230T080000Z-backup", r.log("restore"))
		}()
		r.docker.onSwap = nil
		// Verify on-disk state right after crash: marker is StepRestore/PhaseSwap, webmail is stopped,
		// and vols are temporarily split until Recover runs.
		st := r.e.State.Get()
		if st.Journal == nil || st.Journal.Step != state.StepRestore || st.Journal.RestorePhase != state.PhaseSwap || st.Journal.RestoreDir == "" {
			t.Fatalf("journal after crash = %+v, want StepRestore/PhaseSwap with RestoreDir", st.Journal)
		}
		if r.docker.running(layout.ContainerA) || r.docker.running(layout.ContainerB) {
			t.Fatal("webmail running during crash at StepSwap")
		}
		// Restart agent: Recover must undo all 7 volumes so none are mixed.
		r.e = r.engine()
		r.e.Install = legacyInstallOf(r)
		run := r.e.Recover(context.Background(), r.log("recover"))
		if run == nil || run.Result != control.ResultFailed || *run.Reason != codes.Interrupted {
			t.Fatalf("recovered run = %+v", run)
		}
		r.assertLive("1.23.0")
		for _, vol := range r.e.Install.Volumes {
			if got := r.docker.volumes[vol]["state.txt"]; got != "live-t1-"+vol {
				t.Fatalf("volume %s = %q, want live-t1 (mixed state after crash!)", vol, got)
			}
		}
		if r.docker.stagedCount() != 0 {
			t.Fatalf("leftover staged dirs: %d", r.docker.stagedCount())
		}
	})

	t.Run("killed-between-swaps-on-update-rollback-finishes-all-7", func(t *testing.T) {
		r := legacy7Rig(t)
		r.docker.images[dDying] = behaviour{readyAfter: 5 * time.Second, dieAfter: 2 * time.Minute}
		swaps := 0
		r.docker.onSwap = func(volume, dirName string) error {
			swaps++
			if swaps == 3 {
				panic("kill-9-mid-rollback-swap")
			}
			return nil
		}
		func() {
			defer func() { _ = recover() }()
			r.update("1.24.2")
		}()
		r.docker.onSwap = nil
		if j := r.e.State.Get().Journal; j == nil || j.Step != state.StepRestore || j.RestorePhase != state.PhaseSwap {
			t.Fatalf("journal after crash = %+v", j)
		}
		r.e = r.engine()
		r.e.Install = legacyInstallOf(r)
		run := r.e.Recover(context.Background(), r.log("recover"))
		if run == nil || run.Result != control.ResultRolledBack {
			t.Fatalf("recovered run = %+v", run)
		}
		r.assertLive("1.23.0")
		for _, vol := range r.e.Install.Volumes {
			if got := r.docker.volumes[vol]["state.txt"]; got != "backup-t0-"+vol {
				t.Fatalf("volume %s = %q, want backup-t0 (mixed state after rollback crash!)", vol, got)
			}
		}
		if r.docker.stagedCount() != 0 {
			t.Fatalf("leftover staged dirs: %d", r.docker.stagedCount())
		}
	})
}

func legacyInstallOf(r *rig) *layout.Install {
	return &layout.Install{
		Schema:     1,
		Proxy:      layout.ProxyLocal,
		DataLayout: layout.LayoutLegacy,
		EnvFile:    "/etc/bulwark/webmail.env",
		Volumes: map[string]string{
			"/app/data/settings":       "v-settings",
			"/app/data/admin":          "v-admin",
			"/app/data/admin-state":    "v-admin-state",
			"/app/data/telemetry":      "v-telemetry",
			"/app/data/plugin-secrets": "v-plugins",
			"/app/data/version-check":  "v-vcheck",
			"/app/data/license":        "v-license",
		},
	}
}

// Point 2 & Point 9: killed at every single step of a restore; verifies disk
// state right after crash (including PhaseSwap marker written BEFORE first
// rename), that webmail stays stopped until recovery finishes, and that every
// step recovers cleanly.
func TestRestoreCrashAtEveryStep(t *testing.T) {
	steps := []string{
		state.StepPrepare,
		state.StepStopOld,
		state.PhaseStage,
		state.PhaseSwap,
		state.PhaseCommit,
		state.StepStart,
		state.StepReady,
	}
	for _, step := range steps {
		t.Run(step, func(t *testing.T) {
			r := installed(t)
			r.createBackup("20261230T080000Z-backup")
			r.docker.volumes["bulwark-data"]["settings/user.json"] = "live-t1"

			// Verify PhaseSwap is already on disk BEFORE the first live rename!
			r.docker.onWriteLive = func(volume string) {
				if j := r.e.State.Get().Journal; j == nil || j.Step != state.StepRestore || j.RestorePhase != state.PhaseSwap {
					t.Errorf("live data modified before StepRestore/PhaseSwap marker was persisted: journal=%+v", j)
				}
				if r.docker.running(layout.ContainerA) || r.docker.running(layout.ContainerB) {
					t.Errorf("live data modified while a webmail container was running")
				}
			}
			if !r.runCrashing(step, func() { r.e.RestoreBackup(context.Background(), "20261230T080000Z-backup", r.log("restore")) }) {
				t.Fatalf("never reached %s", step)
			}
			r.docker.onWriteLive = nil

			// Check exact disk & container state right after crash.
			st := r.e.State.Get()
			isPhase := step == state.PhaseStage || step == state.PhaseSwap || step == state.PhaseCommit
			if st.Journal == nil || (isPhase && (st.Journal.Step != state.StepRestore || st.Journal.RestorePhase != step)) || (!isPhase && st.Journal.Step != step) {
				t.Fatalf("journal = %+v, want %s", st.Journal, step)
			}
			if isPhase {
				if st.Journal.RestoreDir == "" {
					t.Fatalf("step %s missing RestoreDir in journal", step)
				}
				if r.docker.running(layout.ContainerA) || r.docker.running(layout.ContainerB) {
					t.Fatalf("step %s had webmail running", step)
				}
			}
			// Reconcile must NOT start webmail while the journal is open (Point 9).
			r.e = r.engine()
			r.e.Reconcile(context.Background(), t.Logf)
			if isPhase {
				if r.docker.running(layout.ContainerA) {
					t.Fatalf("Reconcile started webmail while restore journal %s was open", step)
				}
			}

			// Recover at agent start.
			run := r.e.Recover(context.Background(), r.log("recover"))
			if run == nil {
				t.Fatal("Recover returned nil")
			}
			r.assertLive("1.23.0")
			if r.docker.stagedCount() != 0 {
				t.Fatalf("leftover staged dirs after recovering %s", step)
			}
			beforeCommit := step == state.StepPrepare || step == state.StepStopOld || step == state.PhaseStage || step == state.PhaseSwap
			if beforeCommit {
				if run.Result != control.ResultFailed || run.Reason == nil || *run.Reason != codes.Interrupted {
					t.Fatalf("step %s: got %+v, want failed (interrupted)", step, run)
				}
				if r.docker.data() != "live-t1" {
					t.Fatalf("step %s: data = %q, want untouched live-t1", step, r.docker.data())
				}
				if run.Note == "" {
					t.Fatalf("step %s: missing explanatory Note for status", step)
				}
			} else {
				if run.Result != control.ResultOK {
					t.Fatalf("step %s: got %+v, want ok", step, run)
				}
				if r.docker.data() != "original" {
					t.Fatalf("step %s: data = %q, want restored original", step, r.docker.data())
				}
			}
		})
	}
}

// Point 3 + Check 1: automatic failed-update rollback (dataChanged) when the
// disk fills while the new container runs leaves live data untouched, removes
// unpacked files, keeps webmail stopped with PendingRecovery/DiskFull + GB
// needed, and finishes cleanly once space is freed and the agent restarts.
func TestAutoUpdateRollbackFullDiskPausesAndResumes(t *testing.T) {
	r := installed(t)
	r.docker.onRun = func(spec docker.RunSpec) {
		if spec.Name == layout.ContainerB {
			r.docker.mu.Lock()
			r.docker.volFS["bulwark-data"] = docker.FSInfo{ID: "fs1", Free: 1024, BlockSize: 4096}
			r.docker.mu.Unlock()
		}
	}
	run := r.update("1.24.3") // dMigrateBroken writes "migrated" and never becomes ready
	if run.Result != control.ResultFailed || run.Reason == nil || *run.Reason != codes.DiskFull {
		t.Fatalf("got %+v, want failed (disk-full)", run)
	}
	if !strings.Contains(run.Note, "GB") {
		t.Fatalf("note missing GB needed: %q", run.Note)
	}
	// Live data NOT wiped, staged dir empty, webmail STOPPED, journal STILL OPEN!
	if r.docker.data() != "migrated" {
		t.Fatalf("live data was wiped: %q", r.docker.data())
	}
	if r.docker.stagedCount() != 0 {
		t.Fatalf("unpacked part not removed: %d", r.docker.stagedCount())
	}
	if r.docker.running(layout.ContainerA) || r.docker.running(layout.ContainerB) {
		t.Fatal("webmail started on broken data after paused rollback")
	}
	st := r.e.State.Get()
	if st.Journal == nil || st.Last == nil || *st.Last.Reason != codes.DiskFull {
		t.Fatalf("state after pause: journal=%+v last=%+v", st.Journal, st.Last)
	}

	// Operator frees space and restarts bulwark-agent -> rollback completes!
	r.docker.volFS["bulwark-data"] = docker.FSInfo{ID: "fs1", Free: 10 << 30, BlockSize: 4096}
	rec := r.restartAgent()
	if rec == nil || rec.Result != control.ResultRolledBack {
		t.Fatalf("recovery after freeing space: %+v", rec)
	}
	r.assertLive("1.23.0")
	if r.docker.data() != "original" {
		t.Fatalf("data after resumed rollback = %q, want original", r.docker.data())
	}
}

// Point 4: CheckRestore runs right after the pre-update backup; DiskFull stops
// before starting the target while any other error only logs a warning.
func TestUpdateChecksRollbackSpaceBeforeStartingTarget(t *testing.T) {
	t.Run("disk-full-stops-before-starting-target", func(t *testing.T) {
		r := installed(t)
		r.docker.volFS["bulwark-data"] = docker.FSInfo{ID: "fs1", Free: 1024, BlockSize: 4096}
		startedTarget := false
		r.docker.onRun = func(spec docker.RunSpec) {
			if spec.Name == layout.ContainerB {
				startedTarget = true
			}
		}
		run := r.update("1.24.0")
		if run.Result != control.ResultFailed || run.Reason == nil || *run.Reason != codes.DiskFull {
			t.Fatalf("got %+v, want failed (disk-full)", run)
		}
		if startedTarget {
			t.Fatal("started target container despite insufficient rollback space")
		}
		if skipped(r, "1.24.0") {
			t.Fatal("disk-full must not skip the target version")
		}
		r.assertLive("1.23.0")
		if r.docker.data() != "original" {
			t.Fatalf("data = %q, want original", r.docker.data())
		}
	})

	t.Run("other-check-error-only-warns", func(t *testing.T) {
		r := installed(t)
		r.docker.volFSErr = map[string]error{"bulwark-data": errors.New("stat failed")}
		run := r.update("1.24.0")
		if run.Result != control.ResultOK {
			t.Fatalf("non-disk-full check error blocked update: %+v", run)
		}
		r.assertLive("1.24.0")
	})

	t.Run("unreadable-archive-error-classification", func(t *testing.T) {
		r := installed(t)
		r.createBackup("20261230T080000Z-backup")
		// Corrupt 0.tar.gz so CheckRestore fails with ErrUnreadableArchive.
		p := filepath.Join(r.paths.BackupsDir(), "20261230T080000Z-backup", "0.tar.gz")
		if err := os.WriteFile(p, []byte("not-gzip"), 0o600); err != nil {
			t.Fatal(err)
		}
		_, err := r.e.Backups.CheckRestore(context.Background(), "20261230T080000Z-backup", r.e.State.Get().Current.Ref(), r.e.Install)
		if !errors.Is(err, backup.ErrUnreadableArchive) {
			t.Fatalf("expected ErrUnreadableArchive, got %v", err)
		}
	})
}

// Point 3: paused notes tell the truth when volumes are between two states
// (failed undo) and when the backup is already in place (failed discard).
func TestPausedRestoreNotesTellTheTruth(t *testing.T) {
	t.Run("failed-undo-between-two-states", func(t *testing.T) {
		r := installed(t)
		r.createBackup("20261230T080000Z-backup")
		r.docker.volumes["bulwark-data"]["settings/user.json"] = "live-t1"
		r.docker.onSwap = func(volume, dirName string) error { return errors.New("swap io error") }
		r.docker.onUndo = func(volume, dirName string) error { return errors.New("undo io error") }
		run := r.e.RestoreBackup(context.Background(), "20261230T080000Z-backup", r.log("restore"))
		if run.Result != control.ResultFailed {
			t.Fatalf("got %+v", run)
		}
		if !strings.Contains(run.Note, "between two states") || !strings.Contains(run.Note, "don't start the webmail by hand") {
			t.Fatalf("unexpected note: %q", run.Note)
		}
		if strings.Contains(run.Note, "not changed") {
			t.Fatalf("note falsely claimed data was not changed: %q", run.Note)
		}
	})

	t.Run("failed-discard-after-commit", func(t *testing.T) {
		r := installed(t)
		r.createBackup("20261230T080000Z-backup")
		r.docker.volumes["bulwark-data"]["settings/user.json"] = "live-t1"
		r.docker.onDiscard = func(volume, dirName string) error { return errors.New("rm busy") }
		run := r.e.RestoreBackup(context.Background(), "20261230T080000Z-backup", r.log("restore"))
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

func TestRollbackRestoreDataFullDiskKeepsRunning(t *testing.T) {
	r := installed(t)
	r.update("1.24.0")
	r.docker.volFS["bulwark-data"] = docker.FSInfo{ID: "fs1", Free: 1024, BlockSize: 4096}
	run := r.e.Rollback(context.Background(), true, r.log("rollback"))
	if run.Result != control.ResultFailed || run.Reason == nil || *run.Reason != codes.DiskFull {
		t.Fatalf("got %+v", run)
	}
	if !strings.Contains(run.Note, "GB") || !strings.Contains(run.Note, "kept running") {
		t.Fatalf("note = %q", run.Note)
	}
	r.assertLive("1.24.0")
	if r.docker.data() != "new-format" {
		t.Fatalf("data = %q, want untouched new-format", r.docker.data())
	}
}

// Agent shutdown (ctx cancel) during StepReady after a committed restore must
// keep the journal at StepReady instead of recording a false not-ready error.
func TestRestoreCanceledDuringReadyLeavesJournalForNextStart(t *testing.T) {
	r := installed(t)
	r.createBackup("20261230T080000Z-backup")
	r.docker.volumes["bulwark-data"]["settings/user.json"] = "live-t1"
	ctx, cancel := context.WithCancel(context.Background())
	r.e.Changed = func() {
		if j := r.e.State.Get().Journal; j != nil && j.Step == state.StepReady {
			cancel()
		}
	}
	r.e.RestoreBackup(ctx, "20261230T080000Z-backup", r.log("restore"))
	if j := r.e.State.Get().Journal; j == nil || j.Step != state.StepReady {
		t.Fatalf("journal = %+v, want StepReady kept for next start", j)
	}
	run := r.restartAgent()
	if run == nil || run.Result != control.ResultOK {
		t.Fatalf("recovered run = %+v", run)
	}
	r.assertLive("1.23.0")
	if r.docker.data() != "original" {
		t.Fatalf("data = %q, want original", r.docker.data())
	}
}

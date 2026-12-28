package engine

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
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
// the engine journals step.
func (r *rig) runCrashing(step string, f func()) bool {
	crashed := false
	r.e.Changed = func() {
		if j := r.e.State.Get().Journal; j != nil && j.Step == step {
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
	steps := []string{state.StepSwitch, state.StepStop, state.StepWatch, state.StepRollback, state.StepRestore}
	for _, step := range steps {
		t.Run(step, func(t *testing.T) {
			r := installed(t)
			if !r.runCrashing(step, func() { r.update("1.24.2") }) {
				t.Fatalf("never reached %s", step)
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
	for _, step := range []string{state.StepStopOld, state.StepRestore, state.StepStart, state.StepReady, state.StepSwitch} {
		t.Run(step, func(t *testing.T) {
			r := installed(t)
			r.update("1.24.0")
			if !r.runCrashing(step, func() { r.e.Rollback(context.Background(), true, r.log("rollback")) }) {
				t.Fatalf("never reached %s", step)
			}
			run := r.restartAgent()
			if run == nil || run.Result != control.ResultOK {
				t.Fatalf("got %+v", run)
			}
			r.assertLive("1.23.0")
			if r.docker.data() != "original" {
				t.Fatalf("data %q", r.docker.data())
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

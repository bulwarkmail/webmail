// Package engine runs updates, rollbacks, restarts and restores of the
// webmail container without dropping requests, and finishes or undoes an
// interrupted run when the agent starts again.
//
// Two slots, a and b, hold the containers bulwark-webmail-a (127.0.0.1:3001)
// and bulwark-webmail-b (127.0.0.1:3002). A run starts the target in the
// idle slot, waits until it stays ready, points Caddy at it and stops the
// old container, which stays as the rollback target. Before every step the
// run's journal is written to state.json.
package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"golang.org/x/sys/unix"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/backup"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/docker"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/plain"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/proxy"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/runlog"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/settings"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/state"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/verify"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/versionsrv"
)

// Clock is the time source; tests advance a fake one.
type Clock interface {
	Now() time.Time
	Sleep(ctx context.Context, d time.Duration) error
}

// RealClock is the system clock.
type RealClock struct{}

func (RealClock) Now() time.Time { return time.Now() }
func (RealClock) Sleep(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// Prober talks to a webmail container directly.
type Prober interface {
	// Ready is false with the state /api/ready gives, "" when it gives none.
	Ready(ctx context.Context, port int) (ok bool, state string)
	BuildID(ctx context.Context, port int) (string, error)
}

// HTTPProber is the real prober.
type HTTPProber struct{ HTTP *http.Client }

func (p HTTPProber) Ready(ctx context.Context, port int) (bool, string) {
	return proxy.Readiness(ctx, p.HTTP, port)
}
func (p HTTPProber) BuildID(ctx context.Context, port int) (string, error) {
	return proxy.BuildID(ctx, p.HTTP, fmt.Sprintf("http://127.0.0.1:%d", port))
}

// ImageVerifier resolves and verifies images.
type ImageVerifier interface {
	ResolveDigest(ctx context.Context, ref string) (string, error)
	ImageProvenance(ctx context.Context, repo, digest string, id verify.Identity) (verify.Provenance, error)
	// ImageVersion is the version an image says it is, unverified.
	ImageVersion(ctx context.Context, repo, digest string) (string, error)
}

// Disk reports free space.
type Disk interface {
	Free(path string) (uint64, error)
}

// RealDisk uses statfs.
type RealDisk struct{}

func (RealDisk) Free(path string) (uint64, error) {
	var st unix.Statfs_t
	if err := unix.Statfs(path, &st); err != nil {
		return 0, err
	}
	return st.Bavail * uint64(st.Bsize), nil
}

// Target is what an update installs.
type Target struct {
	Image    state.Image // Digest is filled in by the run
	Tag      string      // reference to resolve: repo:1.24.1 or repo:sha-abc1234
	Identity verify.Identity
	Skip     string // skip-list key
	// Local is an image already in Docker's store whose digest
	// (Image.Digest) was verified when the machine image was built: the
	// run neither resolves nor verifies nor pulls it, so it works offline.
	Local bool
	// AllowOlder installs a beta build that was signed before the running one.
	AllowOlder bool
}

// IdentityOf is the signer img's attestation has to name.
func IdentityOf(cfg layout.Config, img state.Image) verify.Identity {
	id := verify.Identity{Repository: cfg.Repository, Workflow: cfg.ReleaseWorkflow, Refs: verify.StableRefs(img.Version), Commit: img.Commit}
	if img.Channel == settings.ChannelBeta {
		id.Workflow, id.Refs = cfg.BranchWorkflow, []string{"refs/heads/main"}
	}
	return id
}

// Printer takes log lines; *runlog.Log is one.
type Printer interface {
	Printf(format string, a ...any)
}

// Engine runs one run at a time; the agent serialises calls.
type Engine struct {
	Paths    layout.Paths
	Install  *layout.Install
	Cfg      layout.Config
	Docker   docker.API
	Proxy    proxy.API
	Probe    Prober
	Clock    Clock
	Verifier ImageVerifier
	Disk     Disk
	State    *state.Store
	Backups  *backup.Store
	// ProxyProbe replaces the mail proxy's health check in tests.
	ProxyProbe func(ctx context.Context) bool
	// Changed is called after every state change, to refresh status.json.
	Changed func()
	// Progress is called with the agent state while a run is busy.
	Progress func(string)
}

// brokenStopTimeout is how long a failed new container gets to stop.
const brokenStopTimeout = 5 * time.Second

// Free space needed besides the backup itself, and for the image.
const (
	backupMargin = 256 << 20
	imageSpace   = 1 << 30
)

// Slots.
const (
	SlotA = "a"
	SlotB = "b"
)

// Container returns a slot's container name.
func Container(slot string) string {
	if slot == SlotB {
		return layout.ContainerB
	}
	return layout.ContainerA
}

// Port returns a slot's host port.
func Port(slot string) int {
	if slot == SlotB {
		return layout.PortB
	}
	return layout.PortA
}

// Other returns the other slot.
func Other(slot string) string {
	if slot == SlotA {
		return SlotB
	}
	return SlotA
}

func (e *Engine) changed() {
	if e.Changed != nil {
		e.Changed()
	}
}

func (e *Engine) save(f func(*state.State)) error {
	err := e.State.Update(f)
	if err != nil {
		// The journal could not be written; callers that need the marker on
		// disk before acting abort on this error.
		fmt.Fprintf(os.Stderr, "bulwark: write state: %v\n", err)
	}
	e.changed()
	return err
}

func (e *Engine) journal(j *state.Journal, step string) error {
	j.Step = step
	j.RestorePhase = ""
	cp := *j
	return e.save(func(s *state.State) { s.Journal = &cp })
}

func (e *Engine) journalPhase(j *state.Journal, step, phase string) error {
	j.Step = step
	j.RestorePhase = phase
	cp := *j
	return e.save(func(s *state.State) { s.Journal = &cp })
}

// pauseRestore records a failed restore that cannot safely restart the
// webmail yet. The journal stays in state.json so Reconcile does not start
// the webmail, new jobs are refused, and restarting bulwark-agent retries
// recovery once the operator fixes the cause (for example freeing disk space).
func (e *Engine) pauseRestore(rl *runlog.Log, run control.Run, err error, note string) control.Run {
	c := codes.Of(err)
	if c == codes.Internal {
		c = codes.RestoreFailed
	}
	run.Result = control.ResultFailed
	run.Reason = &c
	run.FinishedAt = e.Clock.Now().UTC()
	run.Note = note
	rl.Printf("failed: %v", err)
	if note != "" {
		rl.Printf("%s", note)
	}
	_ = e.save(func(s *state.State) {
		r := run
		s.Last = &r
	})
	AppendHistoryTo(e.Paths, run)
	return run
}

// stopWriter stops name and checks that it is no longer running or restarting.
func (e *Engine) stopWriter(ctx context.Context, name string, timeout time.Duration, rl *runlog.Log) error {
	c, err := e.Docker.Inspect(ctx, name)
	if err != nil {
		return codes.Wrap(codes.DockerFailed, fmt.Errorf("inspect %s: %w", name, err))
	}
	if !c.Exists || (!c.Running && !c.Restarting) {
		return nil
	}
	rl.Printf("stopping %s", name)
	if err := e.Docker.Stop(ctx, name, timeout); err != nil {
		return codes.Wrap(codes.DockerFailed, fmt.Errorf("stop %s: %w", name, err))
	}
	c, err = e.Docker.Inspect(ctx, name)
	if err != nil {
		return codes.Wrap(codes.DockerFailed, fmt.Errorf("inspect %s after stop: %w", name, err))
	}
	if c.Running || c.Restarting {
		return codes.Wrap(codes.DockerFailed, fmt.Errorf("%s is still running after stop (%s)", name, c.Status))
	}
	return nil
}

// stopWebmailWriters ensures neither webmail slot can write to any volume.
func (e *Engine) stopWebmailWriters(ctx context.Context, j *state.Journal, rl *runlog.Log) error {
	slots := []string{SlotA, SlotB}
	if j != nil && j.From != nil {
		// Stop the non-serving slot first (broken update container gets the short timeout).
		slots = []string{Other(j.From.Slot), j.From.Slot}
	}
	for _, slot := range slots {
		timeout := e.Cfg.StopTimeout
		if j != nil && j.Action == "update" && j.To != nil && slot == j.To.Slot && (j.From == nil || j.From.Slot != slot) {
			timeout = brokenStopTimeout
		}
		if err := e.stopWriter(ctx, Container(slot), timeout, rl); err != nil {
			return err
		}
	}
	return nil
}

func plainReason(err error) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	if c := string(codes.Of(err)); c != "" {
		msg = strings.TrimPrefix(msg, c+": ")
	}
	return msg
}

func restoreFailureNote(err error, keptRunning bool) string {
	msg := plainReason(err)
	if keptRunning {
		return fmt.Sprintf("%s; the existing data was not changed and the webmail kept running", msg)
	}
	return fmt.Sprintf("%s; the existing data was not changed and the webmail is running again with it", msg)
}

func pausedRestoreNote(err error, backupID string) string {
	msg := plainReason(err)
	if codes.Of(err) == codes.DiskFull {
		return fmt.Sprintf("%s; the existing data was not touched and the webmail stays stopped until you free disk space and run `systemctl restart bulwark-agent` to finish restoring backup %s", msg, backupID)
	}
	return fmt.Sprintf("%s; the existing data was not changed and the webmail stays stopped. Fix the error and run `systemctl restart bulwark-agent` to finish restoring backup %s", msg, backupID)
}

func pausedBetweenNote(err error) string {
	return fmt.Sprintf("%s; the data is between two states, don't start the webmail by hand, fix the error and run `systemctl restart bulwark-agent`", plainReason(err))
}

func pausedDiscardNote(err error) string {
	return fmt.Sprintf("%s; the backup is in place, only the old copy couldn't be removed. Fix the error and run `systemctl restart bulwark-agent`", plainReason(err))
}

// Spec is the container for img in slot.
func (e *Engine) Spec(slot string, img state.Image) docker.RunSpec {
	var mounts []docker.Mount
	for _, m := range e.Install.MountOrder() {
		mounts = append(mounts, docker.Mount{Source: e.Install.Volumes[m], Target: m})
	}
	mounts = append(mounts,
		docker.Mount{Source: e.Paths.InDir(), Target: layout.UpdaterDirInContainer + "/in"},
		docker.Mount{Source: e.Paths.OutDir(), Target: layout.UpdaterDirInContainer + "/out", ReadOnly: true},
	)
	labels := map[string]string{
		docker.LabelManaged: "1",
		docker.LabelVersion: img.Version,
		docker.LabelDigest:  img.Digest,
		docker.LabelChannel: img.Channel,
	}
	if img.Commit != "" {
		labels[docker.LabelCommit] = img.Commit
	}
	spec := docker.RunSpec{
		Name:     Container(slot),
		Image:    img.Ref(),
		HostPort: Port(slot),
		EnvFile:  filepath.Join(e.Paths.Root, e.Install.EnvFile),
		Env: []string{
			"HOSTNAME=0.0.0.0",
			"PORT=3000",
			"BULWARK_UPDATER_DIR=" + layout.UpdaterDirInContainer,
		},
		Mounts:      mounts,
		Labels:      labels,
		StopTimeout: e.Cfg.StopTimeout,
	}
	e.webmailProxyParts(&spec)
	return spec
}

func version(d *state.Deployment) string {
	if d == nil {
		return ""
	}
	return d.Version
}

// SkipKey is the skip-list key of an image.
func SkipKey(img state.Image) string {
	if img.Channel == "beta" && len(img.Commit) >= 7 {
		return versionsrv.Key("beta", versionsrv.Candidate{Commit: img.Commit})
	}
	return img.Version
}

// finish records a finished run and clears the journal.
func (e *Engine) finish(rl *runlog.Log, run control.Run, result string, reason error, f func(*state.State)) control.Run {
	run.Result = result
	run.FinishedAt = e.Clock.Now().UTC()
	if reason != nil {
		c := codes.Of(reason)
		run.Reason = &c
		rl.Printf("%s: %v", result, reason)
	} else {
		rl.Printf("%s", result)
	}
	e.save(func(s *state.State) {
		if f != nil {
			f(s)
		}
		s.Journal = nil
		r := run
		s.Last = &r
	})
	AppendHistoryTo(e.Paths, run)
	return run
}

// historyKeep is how many runs history.json holds.
const historyKeep = 50

// ReadHistory returns the stored history.
func ReadHistory(p layout.Paths) []control.Run {
	var h []control.Run
	if b, err := os.ReadFile(p.HistoryFile()); err == nil {
		if err := json.Unmarshal(b, &h); err != nil {
			h = nil
		}
	}
	return h
}

// AppendHistoryTo adds run to the history below p, newest first.
func AppendHistoryTo(p layout.Paths, run control.Run) {
	h := ReadHistory(p)
	h = append([]control.Run{run}, h...)
	if len(h) > historyKeep {
		h = h[:historyKeep]
	}
	control.WriteJSON(p.HistoryFile(), h, 0o600)
	control.WriteJSON(filepath.Join(p.OutDir(), "history.json"), h, 0o644)
}

// checkDisk fails with disk-full before anything changes.
func (e *Engine) checkDisk(ctx context.Context, cur *state.Deployment, rl *runlog.Log) error {
	if cur != nil {
		size, err := e.Backups.Size(ctx, cur.Ref(), e.Install)
		if err != nil {
			return codes.Wrap(codes.BackupFailed, fmt.Errorf("measure the data volumes: %w", err))
		}
		free, err := e.Disk.Free(e.Paths.BackupsDir())
		if err != nil {
			return codes.Wrap(codes.BackupFailed, err)
		}
		rl.Printf("data volumes hold %d MiB, %d MiB free for the backup", size>>20, free>>20)
		if free < uint64(size)+backupMargin {
			return codes.Wrap(codes.DiskFull, fmt.Errorf("%d MiB free in %s, the backup needs %d MiB", free>>20, e.Paths.BackupsDir(), (uint64(size)+backupMargin)>>20))
		}
	}
	if root, err := e.Docker.RootDir(ctx); err == nil && root != "" {
		if free, err := e.Disk.Free(root); err == nil {
			rl.Printf("%d MiB free in %s", free>>20, root)
			if free < imageSpace {
				return codes.Wrap(codes.DiskFull, fmt.Errorf("%d MiB free in %s, the image needs about %d MiB", free>>20, root, imageSpace>>20))
			}
		}
	}
	return nil
}

// Update installs t, backing up the data first.
func (e *Engine) Update(ctx context.Context, t Target, rl *runlog.Log) control.Run {
	st := e.State.Get()
	cur := st.Current
	now := e.Clock.Now().UTC()
	run := control.Run{ID: rl.ID, Action: control.RunUpdate, From: version(cur), To: t.Image.Version, StartedAt: now}
	idle := SlotA
	if cur != nil {
		idle = Other(cur.Slot)
	}
	j := &state.Journal{RunID: rl.ID, Action: "update", StartedAt: now, From: cur,
		To: &state.Deployment{Image: t.Image, Slot: idle}}
	e.journal(j, state.StepPrepare)
	rl.Printf("update %s to %s from %s", orNone(run.From), t.Image.Version, t.Tag)

	if err := e.checkDisk(ctx, cur, rl); err != nil {
		return e.finish(rl, run, control.ResultFailed, err, nil)
	}

	if t.Local {
		if t.Image.Digest == "" {
			return e.finish(rl, run, control.ResultFailed, codes.Wrap(codes.Internal, errors.New("a local target needs its digest")), nil)
		}
		rl.Printf("%s is in this machine's image store, verified when the machine image was built", j.To.Ref())
		return e.afterPull(ctx, j, run, cur, now, rl)
	}

	e.journal(j, state.StepVerify)
	digest, err := e.Verifier.ResolveDigest(ctx, t.Tag)
	if err != nil {
		return e.finish(rl, run, control.ResultFailed, err, nil)
	}
	rl.Printf("%s is %s", t.Tag, digest)
	if e.Cfg.AllowUnsigned {
		rl.Printf("WARNING: dev.json allows unsigned images, the attestation is not checked")
	} else {
		prov, err := e.Verifier.ImageProvenance(ctx, t.Image.Repo, digest, t.Identity)
		if err == nil {
			j.To.SignedAt = prov.SignedAt
			if t.Image.Channel == settings.ChannelBeta && cur != nil && !t.AllowOlder {
				err = e.checkNotOlder(ctx, cur, prov, rl)
			}
		}
		if err != nil {
			skip := func(s *state.State) {}
			if c := codes.Of(err); c == codes.AttestationFailed || c == codes.OlderBuild {
				skip = func(s *state.State) { s.Skipped = state.AddSkipped(s.Skipped, t.Skip) }
			}
			return e.finish(rl, run, control.ResultFailed, err, skip)
		}
		rl.Printf("build provenance verified: %s, %s on %s", t.Identity.Repository, t.Identity.Workflow, strings.Join(t.Identity.Refs, " or "))
	}
	j.To.Digest = digest

	e.journal(j, state.StepPull)
	if err := e.Docker.Pull(ctx, j.To.Ref()); err != nil {
		return e.finish(rl, run, control.ResultFailed, err, nil)
	}
	rl.Printf("pulled %s", j.To.Ref())
	return e.afterPull(ctx, j, run, cur, now, rl)
}

// checkNotOlder refuses a build that was signed before the running one:
// beta builds have no order by version, only the version server's. A build
// of the same commit is fine, as when a release switches to beta.
func (e *Engine) checkNotOlder(ctx context.Context, cur *state.Deployment, to verify.Provenance, rl *runlog.Log) error {
	from := verify.Provenance{SignedAt: cur.SignedAt, Commit: cur.Commit}
	if from.SignedAt.IsZero() || from.Commit == "" {
		p, err := e.Verifier.ImageProvenance(ctx, cur.Repo, cur.Digest, IdentityOf(e.Cfg, cur.Image))
		if err == nil {
			from = p
		} else if from.SignedAt.IsZero() {
			// Not known to be newer: it waits, and Plan tries again.
			return codes.Wrap(codes.AttestationUnavailable, fmt.Errorf("could not read when the running %s was signed, so this beta build could be an older one; "+
				"`sudo bulwark update --version %s --force` installs it anyway: %w", cur.Version, SkipKey(state.Image{Channel: "beta", Commit: to.Commit}), err))
		}
	}
	if !to.SignedAt.Before(from.SignedAt) || to.Commit != "" && to.Commit == from.Commit {
		return nil
	}
	return codes.Wrap(codes.OlderBuild, fmt.Errorf("signed at %s, before the running build (%s)",
		to.SignedAt.Format(time.RFC3339), from.SignedAt.Format(time.RFC3339)))
}

// afterPull backs up the running version's data and swaps to j.To.
func (e *Engine) afterPull(ctx context.Context, j *state.Journal, run control.Run, cur *state.Deployment, now time.Time, rl *runlog.Log) control.Run {
	if cur != nil {
		j.BackupID = rl.ID
		e.journal(j, state.StepBackup)
		if _, err := e.Backups.Create(ctx, j.BackupID, cur.Ref(), cur.Version, cur.Digest, e.Install, now, rl.Printf); err != nil {
			return e.finish(rl, run, control.ResultFailed, err, nil)
		}
		if plan, err := e.Backups.CheckRestore(ctx, j.BackupID, cur.Ref(), e.Install); err != nil {
			if codes.Of(err) == codes.DiskFull || errors.Is(err, backup.ErrUnreadableArchive) {
				run.Note = restoreFailureNote(err, true)
				return e.finish(rl, run, control.ResultFailed, err, nil)
			}
			rl.Printf("warning: could not check rollback space for backup %s: %v", j.BackupID, err)
		} else {
			for _, w := range plan.Warnings {
				rl.Printf("warning: %s", w)
			}
		}
		e.journal(j, state.StepStatic)
		if err := e.ArchiveStatic(ctx, cur.Ref()); err != nil {
			rl.Printf("warning: could not archive the old build's static files: %v", err)
		} else {
			rl.Printf("archived the running build's static files")
		}
	}
	return e.startAndSwitch(ctx, j, run, rl, true)
}

func orNone(s string) string {
	if s == "" {
		return "(nothing)"
	}
	return s
}

// startAndSwitch starts j.To in its slot, waits for it, switches Caddy to
// it, stops j.From and, with watch, keeps an eye on it for the watch time.
func (e *Engine) startAndSwitch(ctx context.Context, j *state.Journal, run control.Run, rl *runlog.Log, watch bool) control.Run {
	name, port := Container(j.To.Slot), Port(j.To.Slot)
	e.journal(j, state.StepStart)
	if err := e.Docker.Remove(ctx, name); err != nil {
		return e.abort(ctx, j, run, rl, codes.Wrap(codes.StartFailed, err), false)
	}
	if err := e.Docker.Run(ctx, e.Spec(j.To.Slot, j.To.Image)); err != nil {
		return e.abort(ctx, j, run, rl, err, false)
	}
	rl.Printf("started %s (%s) on 127.0.0.1:%d", name, j.To.Version, port)

	e.journal(j, state.StepReady)
	if err := e.waitReady(ctx, name, port, rl); err != nil {
		return e.abort(ctx, j, run, rl, err, j.Action == "update")
	}
	build, err := e.Probe.BuildID(ctx, port)
	if err != nil {
		rl.Printf("warning: no build id from the new container: %v", err)
	}

	e.journal(j, state.StepSwitch)
	if err := e.switchTo(ctx, port, build, rl); err != nil {
		if j.From != nil {
			if err2 := e.Proxy.Switch(ctx, Port(j.From.Slot), e.Builds()); err2 != nil {
				rl.Printf("switching Caddy back failed too: %v", err2)
			}
		}
		return e.abort(ctx, j, run, rl, err, false)
	}
	at := e.Clock.Now().UTC()
	j.SwitchedAt = &at
	rl.Printf("Caddy now sends requests to %s", name)

	e.journal(j, state.StepStop)
	e.stopOld(ctx, j, rl)

	if watch {
		e.journal(j, state.StepWatch)
		if err := e.watch(ctx, name, port, at, rl); err != nil {
			return e.rollbackAfterSwitch(ctx, j, run, rl, err)
		}
	}
	return e.complete(ctx, j, run, rl)
}

func (e *Engine) switchTo(ctx context.Context, port int, build string, rl *runlog.Log) error {
	if err := e.Proxy.Switch(ctx, port, e.Builds()); err != nil {
		return err
	}
	return e.Proxy.Check(ctx, build)
}

func (e *Engine) stopOld(ctx context.Context, j *state.Journal, rl *runlog.Log) {
	if j.From == nil || j.From.Slot == j.To.Slot {
		return
	}
	old := Container(j.From.Slot)
	c, err := e.Docker.Inspect(ctx, old)
	if err != nil || !c.Exists || (!c.Running && !c.Restarting) {
		return
	}
	rl.Printf("stopping %s, in-flight requests get %s to finish", old, e.Cfg.StopTimeout)
	if err := e.Docker.Stop(ctx, old, e.Cfg.StopTimeout); err != nil {
		rl.Printf("warning: stop %s: %v", old, err)
	}
}

// waitReady polls /api/ready until it has answered 200 for ReadyStable,
// for at most ReadyTimeout. A container that exits, restarts or says that it
// can't read the admin config fails at once.
func (e *Engine) waitReady(ctx context.Context, name string, port int, rl *runlog.Log) error {
	start := e.Clock.Now()
	var okSince time.Time
	restarts := -1
	for e.Clock.Now().Sub(start) < e.Cfg.ReadyTimeout {
		if c, err := e.Docker.Inspect(ctx, name); err == nil {
			if restarts < 0 {
				restarts = c.RestartCount
			}
			if !c.Exists || c.RestartCount > restarts || (!c.Running && !c.Restarting) {
				return codes.Wrap(codes.NotReady, fmt.Errorf("%s stopped (%s) before it was ready", name, c.Status))
			}
		}
		now := e.Clock.Now()
		ready, webmail := e.Probe.Ready(ctx, port)
		if webmail == proxy.StateConfigUnreadable {
			return codes.Wrap(codes.ConfigUnreadable, fmt.Errorf("%s can't read the admin configuration", name))
		}
		if ready {
			if okSince.IsZero() {
				okSince = now
				rl.Printf("%s is ready, checking that it stays ready", name)
			}
			if now.Sub(okSince) >= e.Cfg.ReadyStable {
				return nil
			}
		} else {
			okSince = time.Time{}
		}
		if err := e.Clock.Sleep(ctx, time.Second); err != nil {
			return codes.Wrap(codes.NotReady, err)
		}
	}
	return codes.Wrap(codes.NotReady, fmt.Errorf("%s did not stay ready within %s", name, e.Cfg.ReadyTimeout))
}

// notReadyLimit is how long the new container may fail /api/ready during
// the watch before it counts as dead.
const notReadyLimit = 30 * time.Second

// watch checks the new container until the watch time after the switch has
// passed. It fails when the container stops, restarts or stays unready.
func (e *Engine) watch(ctx context.Context, name string, port int, switchedAt time.Time, rl *runlog.Log) error {
	until := switchedAt.Add(e.Cfg.Watch)
	first, err := e.Docker.Inspect(ctx, name)
	if err != nil {
		return codes.Wrap(codes.DiedAfterSwitch, err)
	}
	if !first.Exists || !first.Running {
		return codes.Wrap(codes.DiedAfterSwitch, fmt.Errorf("%s is not running", name))
	}
	rl.Printf("watching %s until %s", name, until.UTC().Format(time.RFC3339))
	var badSince time.Time
	for e.Clock.Now().Before(until) {
		if err := e.Clock.Sleep(ctx, 5*time.Second); err != nil {
			return codes.Wrap(codes.Interrupted, err)
		}
		c, err := e.Docker.Inspect(ctx, name)
		if err != nil {
			continue
		}
		if !c.Exists || !c.Running || c.Restarting || c.RestartCount > first.RestartCount || !c.StartedAt.Equal(first.StartedAt) {
			return codes.Wrap(codes.DiedAfterSwitch, fmt.Errorf("%s stopped or restarted (%s)", name, c.Status))
		}
		now := e.Clock.Now()
		if ready, _ := e.Probe.Ready(ctx, port); ready {
			badSince = time.Time{}
		} else if badSince.IsZero() {
			badSince = now
		} else if now.Sub(badSince) >= notReadyLimit {
			return codes.Wrap(codes.DiedAfterSwitch, fmt.Errorf("%s has not been ready for %s", name, notReadyLimit))
		}
	}
	rl.Printf("%s stayed up", name)
	return nil
}

// setupToken is the token of the first-run setup page as the webmail prints
// it at the start, in plain and in JSON log lines.
var setupToken = regexp.MustCompile(`(?i)(token[\\"']*\s*[:=]\s*[\\"']*)[0-9a-f]{16,}`)

func (e *Engine) logTail(ctx context.Context, name string, rl *runlog.Log) {
	out, err := e.Docker.Logs(ctx, name, 60)
	if err != nil && out == "" {
		return
	}
	rl.Printf("last lines of %s:", name)
	for _, l := range strings.Split(strings.TrimRight(out, "\n"), "\n") {
		rl.Printf("  | %s", setupToken.ReplaceAllString(plain.Line(l), "${1}(left out)"))
	}
}

// abort undoes a run whose target never went live: the target container
// goes, the old one keeps (or gets back) the traffic. skip adds the target
// to the skip list.
//
// An update's target boots on the live data volumes while the old version
// serves. When the volumes no longer match the backup taken before the
// update, the target may have migrated them, so the backup goes back in
// (see restoreAndRollBack).
func (e *Engine) abort(ctx context.Context, j *state.Journal, run control.Run, rl *runlog.Log, reason error, skip bool) control.Run {
	if e.dataChanged(ctx, j, rl) {
		j.KeepTarget = !skip
		return e.restoreAndRollBack(ctx, j, run, rl, reason)
	}
	name := Container(j.To.Slot)
	result := control.ResultFailed
	if c, err := e.Docker.Inspect(ctx, name); err == nil && c.Exists && c.Labels[docker.LabelDigest] == j.To.Digest &&
		stepIndex(j.Step) >= stepIndex(state.StepStart) && (j.From == nil || j.From.Slot != j.To.Slot) {
		e.logTail(ctx, name, rl)
		if err := e.Docker.Remove(ctx, name); err != nil {
			rl.Printf("warning: remove %s: %v", name, err)
		}
		result = control.ResultRolledBack
	}
	if j.From != nil {
		e.ensureRunning(ctx, j.From, rl)
		if e.Proxy.Port() != Port(j.From.Slot) {
			if err := e.Proxy.Switch(ctx, Port(j.From.Slot), e.Builds()); err != nil {
				rl.Printf("switching Caddy back failed: %v", err)
			}
		}
	}
	if j.Action != "update" {
		result = control.ResultFailed
	}
	key := SkipKey(j.To.Image)
	return e.finish(rl, run, result, reason, func(s *state.State) {
		if skip {
			s.Skipped = state.AddSkipped(s.Skipped, key)
		}
	})
}

// changedListMax is how many changed paths the run log lists.
const changedListMax = 50

// dataChanged reports whether an update that is being undone before its
// target went live has to restore the backup: the target was started and
// the data volumes no longer match the backup. The comparison covers every
// file's content and metadata, so no write of the target can go unseen;
// when it cannot be made, the answer is yes. It cannot tell the target's
// writes from the old version's, so the old version's writes since the
// backup also count.
func (e *Engine) dataChanged(ctx context.Context, j *state.Journal, rl *runlog.Log) bool {
	if j.Action != "update" || j.From == nil || j.BackupID == "" || stepIndex(j.Step) < stepIndex(state.StepStart) {
		return false
	}
	name := Container(j.To.Slot)
	// The target must not write while the volumes are compared.
	if c, err := e.Docker.Inspect(ctx, name); err == nil && c.Exists && (c.Running || c.Restarting) {
		if err := e.Docker.Stop(ctx, name, brokenStopTimeout); err != nil {
			rl.Printf("warning: stop %s: %v", name, err)
		}
	}
	changed, err := e.Backups.Changed(ctx, j.BackupID, j.From.Ref(), e.Install)
	if err != nil {
		rl.Printf("could not compare the data volumes with backup %s, restoring it to be safe: %v", j.BackupID, err)
		return true
	}
	if len(changed) == 0 {
		rl.Printf("the data volumes still match backup %s, %s wrote nothing, so the data stays", j.BackupID, j.To.Version)
		return false
	}
	rl.Printf("the data volumes changed since backup %s while %s was starting, so it goes back in; changed:", j.BackupID, j.To.Version)
	for i, p := range changed {
		if i == changedListMax {
			rl.Printf("  and %d more", len(changed)-changedListMax)
			break
		}
		rl.Printf("  %s", plain.Name(p))
	}
	return true
}

// ensureRunning starts d's container, or creates it again from its image
// when it is gone.
func (e *Engine) ensureRunning(ctx context.Context, d *state.Deployment, rl Printer) {
	name := Container(d.Slot)
	c, err := e.Docker.Inspect(ctx, name)
	if err != nil {
		rl.Printf("warning: inspect %s: %v", name, err)
		return
	}
	switch {
	case c.Exists && c.Labels[docker.LabelDigest] != d.Digest:
		rl.Printf("%s runs another image, creating it again", name)
		e.Docker.Remove(ctx, name)
		fallthrough
	case !c.Exists:
		if err := e.Docker.Run(ctx, e.Spec(d.Slot, d.Image)); err != nil {
			rl.Printf("warning: start %s again: %v", name, err)
		} else {
			rl.Printf("created %s (%s) again", name, d.Version)
		}
	case !c.Running && !c.Restarting:
		if err := e.Docker.Start(ctx, name); err != nil {
			rl.Printf("warning: start %s: %v", name, err)
		} else {
			rl.Printf("started %s again", name)
		}
	}
}

// rollbackAfterSwitch goes back to j.From after j.To had the traffic.
func (e *Engine) rollbackAfterSwitch(ctx context.Context, j *state.Journal, run control.Run, rl *runlog.Log, reason error) control.Run {
	return e.restoreAndRollBack(ctx, j, run, rl, reason)
}

// safeRestoreWebmail executes or recovers the atomic two-phase restore of
// backupID across every volume of e.Install.
//
// When mustComplete is false (manual `backup restore` and `rollback
// --restore-data`), live data is valid before the swap, so any failure or
// crash before PhaseCommit leaves or restores 100% of the original live data
// and returns committed=false, paused=nil, err!=nil so the caller restarts
// j.From. Only if UndoAll itself fails does it pause with the webmail stopped.
//
// When mustComplete is true (automatic failed-update rollback), the failed
// new version may already have written live data, so a failure before commit
// leaves the live data untouched and pauses with the webmail stopped until
// the operator fixes the issue (e.g. frees space) and restarts the agent.
func (e *Engine) safeRestoreWebmail(ctx context.Context, j *state.Journal, run *control.Run, rl *runlog.Log, backupID, helperImg string, mustComplete bool) (committed bool, paused *control.Run, err error) {
	if j.Restored != nil {
		run.DataRestored = j.Restored
		if j.RestoreDir != "" {
			if err := e.stopWebmailWriters(ctx, j, rl); err != nil {
				r := e.pauseRestore(rl, *run, err, pausedDiscardNote(err))
				return false, &r, err
			}
			if err := e.Backups.DiscardAll(ctx, e.Install, helperImg, j.RestoreDir, rl.Printf); err != nil {
				r := e.pauseRestore(rl, *run, err, pausedDiscardNote(err))
				return false, &r, err
			}
			j.RestoreDir = ""
		}
		rl.Printf("backup %s was already restored before the agent stopped, the data stays", j.Restored.Backup)
		return true, nil, nil
	}

	if cerr := e.Docker.CleanupHelpers(ctx); cerr != nil {
		rl.Printf("warning: clean up helper containers: %v", cerr)
	}

	// Recover an interrupted two-phase restore from its on-disk restore phase.
	switch j.RestorePhase {
	case state.PhaseCommit:
		if err := e.stopWebmailWriters(ctx, j, rl); err != nil {
			r := e.pauseRestore(rl, *run, err, pausedDiscardNote(err))
			return false, &r, err
		}
		if j.RestoreDir != "" {
			if err := e.Backups.DiscardAll(ctx, e.Install, helperImg, j.RestoreDir, rl.Printf); err != nil {
				r := e.pauseRestore(rl, *run, err, pausedDiscardNote(err))
				return false, &r, err
			}
			j.RestoreDir = ""
		}
		if mustComplete && j.Restored == nil {
			until := e.Clock.Now().UTC()
			from := until
			if m, gerr := e.Backups.Get(backupID); gerr == nil {
				from = m.At
			}
			j.Restored = &control.DataRestored{Backup: backupID, From: from, Until: until}
			run.DataRestored = j.Restored
		}
		return true, nil, nil

	case state.PhaseSwap:
		if err := e.stopWebmailWriters(ctx, j, rl); err != nil {
			r := e.pauseRestore(rl, *run, err, pausedBetweenNote(err))
			return false, &r, err
		}
		if j.RestoreDir != "" {
			if !mustComplete {
				if uerr := e.Backups.UndoAll(ctx, e.Install, helperImg, j.RestoreDir, rl.Printf); uerr != nil {
					r := e.pauseRestore(rl, *run, uerr, pausedBetweenNote(uerr))
					return false, &r, uerr
				}
				j.RestoreDir = ""
				j.RestorePhase = ""
				return false, nil, codes.Wrap(codes.Interrupted, errors.New("the restore was interrupted during swap and was undone"))
			}
			m, merr := e.Backups.Get(backupID)
			if merr == nil {
				if serr := e.Backups.SwapAll(ctx, m, helperImg, j.RestoreDir, rl.Printf); serr == nil {
					if jerr := e.journalPhase(j, state.StepRestore, state.PhaseCommit); jerr != nil {
						if uerr := e.Backups.UndoAll(ctx, e.Install, helperImg, j.RestoreDir, rl.Printf); uerr != nil {
							r := e.pauseRestore(rl, *run, jerr, pausedBetweenNote(fmt.Errorf("%v (undo failed: %v)", jerr, uerr)))
							return false, &r, jerr
						}
						j.RestoreDir = ""
						_ = e.journal(j, state.StepRollback)
						r := e.pauseRestore(rl, *run, jerr, pausedRestoreNote(jerr, backupID))
						return false, &r, jerr
					}
					if derr := e.Backups.DiscardAll(ctx, e.Install, helperImg, j.RestoreDir, rl.Printf); derr != nil {
						r := e.pauseRestore(rl, *run, derr, pausedDiscardNote(derr))
						return false, &r, derr
					}
					j.RestoreDir = ""
					j.Restored = &control.DataRestored{Backup: backupID, From: m.At, Until: e.Clock.Now().UTC()}
					run.DataRestored = j.Restored
					return true, nil, nil
				}
			}
			if uerr := e.Backups.UndoAll(ctx, e.Install, helperImg, j.RestoreDir, rl.Printf); uerr != nil {
				r := e.pauseRestore(rl, *run, uerr, pausedBetweenNote(uerr))
				return false, &r, uerr
			}
			j.RestoreDir = ""
			_ = e.journal(j, state.StepRollback)
		}

	case state.PhaseStage:
		if err := e.stopWebmailWriters(ctx, j, rl); err != nil {
			r := e.pauseRestore(rl, *run, err, pausedRestoreNote(err, backupID))
			return false, &r, err
		}
		if j.RestoreDir != "" {
			if derr := e.Backups.DiscardAll(ctx, e.Install, helperImg, j.RestoreDir, rl.Printf); derr != nil {
				r := e.pauseRestore(rl, *run, derr, pausedRestoreNote(derr, backupID))
				return false, &r, derr
			}
			j.RestoreDir = ""
		}
		if !mustComplete {
			j.RestorePhase = ""
			return false, nil, codes.Wrap(codes.Interrupted, errors.New("the restore was interrupted while unpacking; temporary files were removed"))
		}
		_ = e.journal(j, state.StepRollback)
	}

	// Fresh two-phase restore: verify archive, fingerprint and free space
	// BEFORE stopping a running webmail (or before staging on update rollback).
	if mustComplete {
		if err := e.stopWebmailWriters(ctx, j, rl); err != nil {
			r := e.pauseRestore(rl, *run, err, pausedRestoreNote(err, backupID))
			return false, &r, err
		}
	}

	plan, err := e.Backups.CheckRestore(ctx, backupID, helperImg, e.Install)
	if err != nil {
		if mustComplete {
			_ = e.journal(j, state.StepRollback)
			r := e.pauseRestore(rl, *run, err, pausedRestoreNote(err, backupID))
			return false, &r, err
		}
		return false, nil, err
	}

	if !mustComplete {
		if jerr := e.journal(j, state.StepStopOld); jerr != nil {
			return false, nil, codes.Wrap(codes.RestoreFailed, fmt.Errorf("write journal before stop: %w", jerr))
		}
		rl.Printf("stopping webmail, it is down until the restore finishes")
		if err := e.stopWebmailWriters(ctx, j, rl); err != nil {
			return false, nil, err
		}
	}

	// Stage all volumes beside the live data (live data untouched).
	j.RestoreDir = docker.NewRestoreDir()
	if jerr := e.journalPhase(j, state.StepRestore, state.PhaseStage); jerr != nil {
		j.RestoreDir = ""
		j.RestorePhase = ""
		err := codes.Wrap(codes.RestoreFailed, fmt.Errorf("write journal before staging: %w", jerr))
		if mustComplete {
			r := e.pauseRestore(rl, *run, err, pausedRestoreNote(err, backupID))
			return false, &r, err
		}
		return false, nil, err
	}
	if err := e.Backups.StageAll(ctx, plan, helperImg, j.RestoreDir, rl.Printf); err != nil {
		j.RestoreDir = ""
		j.RestorePhase = ""
		if mustComplete {
			_ = e.journal(j, state.StepRollback)
			r := e.pauseRestore(rl, *run, err, pausedRestoreNote(err, backupID))
			return false, &r, err
		}
		return false, nil, err
	}

	// Write the swap marker to disk (fsync) BEFORE the very first rename.
	if jerr := e.journalPhase(j, state.StepRestore, state.PhaseSwap); jerr != nil {
		_ = e.Backups.DiscardAll(ctx, e.Install, helperImg, j.RestoreDir, rl.Printf)
		j.RestoreDir = ""
		j.RestorePhase = ""
		err := codes.Wrap(codes.RestoreFailed, fmt.Errorf("write journal before swap: %w", jerr))
		if mustComplete {
			_ = e.journal(j, state.StepRollback)
			r := e.pauseRestore(rl, *run, err, pausedRestoreNote(err, backupID))
			return false, &r, err
		}
		return false, nil, err
	}
	if err := e.Backups.SwapAll(ctx, plan.Manifest, helperImg, j.RestoreDir, rl.Printf); err != nil {
		if uerr := e.Backups.UndoAll(ctx, e.Install, helperImg, j.RestoreDir, rl.Printf); uerr != nil {
			rl.Printf("undo after failed swap also failed: %v", uerr)
			r := e.pauseRestore(rl, *run, err, pausedBetweenNote(fmt.Errorf("%v (undo failed: %v)", err, uerr)))
			return false, &r, err
		}
		j.RestoreDir = ""
		j.RestorePhase = ""
		if mustComplete {
			_ = e.journal(j, state.StepRollback)
			r := e.pauseRestore(rl, *run, err, pausedRestoreNote(err, backupID))
			return false, &r, err
		}
		return false, nil, err
	}

	// Commit point: every volume is swapped and synced on disk. Keep j.Restored
	// unset until DiscardAll removes the old copy, so an older 1.26.3 guard
	// rolling back here would clean up the restore directory too.
	if jerr := e.journalPhase(j, state.StepRestore, state.PhaseCommit); jerr != nil {
		if uerr := e.Backups.UndoAll(ctx, e.Install, helperImg, j.RestoreDir, rl.Printf); uerr != nil {
			r := e.pauseRestore(rl, *run, jerr, pausedBetweenNote(fmt.Errorf("%v (undo failed: %v)", jerr, uerr)))
			return false, &r, jerr
		}
		j.RestoreDir = ""
		j.RestorePhase = ""
		err := codes.Wrap(codes.RestoreFailed, fmt.Errorf("write commit marker: %w", jerr))
		if mustComplete {
			_ = e.journal(j, state.StepRollback)
			r := e.pauseRestore(rl, *run, err, pausedRestoreNote(err, backupID))
			return false, &r, err
		}
		return false, nil, err
	}

	// All volumes committed; remove saved old data and restore /data mtime.
	if derr := e.Backups.DiscardAll(ctx, e.Install, helperImg, j.RestoreDir, rl.Printf); derr != nil {
		r := e.pauseRestore(rl, *run, derr, pausedDiscardNote(derr))
		return false, &r, derr
	}
	j.RestoreDir = ""
	if mustComplete {
		j.Restored = &control.DataRestored{Backup: backupID, From: plan.Manifest.At, Until: e.Clock.Now().UTC()}
		run.DataRestored = j.Restored
		rl.Printf("the data is back as it was at %s; changes saved between %s and %s are lost",
			run.DataRestored.From.Format(time.RFC3339), run.DataRestored.From.Format(time.RFC3339), run.DataRestored.Until.Format(time.RFC3339))
	}
	return true, nil, nil
}

// restoreAndRollBack goes back to j.From with the data of the backup taken
// before the update, since the new version may have written it in a newer
// format. It runs after j.To had the traffic, and before that when j.To
// changed the data volumes. Both containers stop for the restore, so the
// webmail is down until j.From is ready again, and everything saved since
// the backup is lost; the run records from when to when.
func (e *Engine) restoreAndRollBack(ctx context.Context, j *state.Journal, run control.Run, rl *runlog.Log, reason error) control.Run {
	if j.Reason == "" {
		j.Reason = string(codes.Of(reason))
	}
	rl.Printf("rolling back: %v", reason)
	if j.Step != state.StepRestore {
		e.journal(j, state.StepRollback)
	}
	name := Container(j.To.Slot)
	key := SkipKey(j.To.Image)
	skip := func(s *state.State) {
		if !j.KeepTarget {
			s.Skipped = state.AddSkipped(s.Skipped, key)
		}
	}
	e.logTail(ctx, name, rl)
	if j.From == nil {
		e.Docker.Remove(ctx, name)
		return e.finish(rl, run, control.ResultFailed, reason, func(s *state.State) {
			skip(s)
			s.Current = nil
		})
	}
	if j.BackupID != "" {
		committed, paused, _ := e.safeRestoreWebmail(ctx, j, &run, rl, j.BackupID, j.From.Ref(), true)
		if paused != nil {
			return *paused
		}
		if committed {
			e.journal(j, state.StepRollback)
		}
	} else {
		// No backup was taken; stop the failed target before restarting j.From.
		if err := e.Docker.Stop(ctx, name, brokenStopTimeout); err != nil {
			rl.Printf("warning: stop %s: %v", name, err)
		}
	}
	e.ensureRunning(ctx, j.From, rl)
	// Caddy goes back right away: the new container is down, so the old
	// one answering a few seconds later is the fastest way back.
	if e.Proxy.Port() != Port(j.From.Slot) {
		if err := e.Proxy.Switch(ctx, Port(j.From.Slot), e.Builds()); err != nil {
			rl.Printf("switching Caddy back failed: %v", err)
		}
	}
	old := Container(j.From.Slot)
	if err := e.waitReady(ctx, old, Port(j.From.Slot), rl); err != nil {
		rl.Printf("warning: %s is not ready either: %v", old, err)
	}
	if err := e.Docker.Remove(ctx, name); err != nil {
		rl.Printf("warning: remove %s: %v", name, err)
	}
	from := *j.From
	return e.finish(rl, run, control.ResultRolledBack, reason, func(s *state.State) {
		skip(s)
		s.Current = &from
	})
}

// complete records a successful run.
func (e *Engine) complete(ctx context.Context, j *state.Journal, run control.Run, rl *runlog.Log) control.Run {
	now := e.Clock.Now().UTC()
	to := *j.To
	to.Since = now
	var dropImage string
	r := e.finish(rl, run, control.ResultOK, nil, func(s *state.State) {
		switch j.Action {
		case "update":
			to.BackupBefore = j.BackupID
			if s.Previous != nil && s.Previous.Digest != to.Digest && (j.From == nil || s.Previous.Digest != j.From.Digest) {
				dropImage = s.Previous.Ref()
			}
			s.Previous = j.From
			s.Current = &to
			s.Skipped = state.RemoveSkipped(s.Skipped, SkipKey(to.Image))
		case "rollback":
			s.Previous = j.From
			s.Current = &to
			s.Skipped = state.AddSkipped(s.Skipped, SkipKey(j.From.Image))
		case "restart":
			to.BackupBefore = j.From.BackupBefore
			to.Since = j.From.Since
			s.Current = &to
		case "restore":
			to.Slot = j.From.Slot
			to.Since = j.From.Since
			s.Current = &to
		}
	})
	if dropImage != "" {
		if err := e.Docker.RemoveImage(ctx, dropImage); err == nil {
			rl.Printf("removed the image %s", dropImage)
		}
	}
	st := e.State.Get()
	protect := []string{}
	if st.Current != nil && st.Current.BackupBefore != "" {
		protect = append(protect, st.Current.BackupBefore)
	}
	for _, id := range e.Backups.Prune(protect...) {
		rl.Printf("removed the old backup %s", id)
	}
	return r
}

// Rollback goes back to the previous version. With restoreData the data
// goes back to the backup taken before the current version was installed.
func (e *Engine) Rollback(ctx context.Context, restoreData bool, rl *runlog.Log) control.Run {
	st := e.State.Get()
	now := e.Clock.Now().UTC()
	run := control.Run{ID: rl.ID, Action: control.RunRollback, From: version(st.Current), To: version(st.Previous), StartedAt: now}
	if st.Current == nil {
		return e.finish(rl, run, control.ResultFailed, codes.Wrap(codes.NotInstalled, errors.New("nothing is installed")), nil)
	}
	if st.Previous == nil {
		return e.finish(rl, run, control.ResultFailed, codes.Wrap(codes.NoPrevious, errors.New("there is no previous version")), nil)
	}
	to := *st.Previous
	to.Slot = Other(st.Current.Slot)
	j := &state.Journal{RunID: rl.ID, Action: "rollback", StartedAt: now, From: st.Current, To: &to}
	if restoreData {
		if st.Current.BackupBefore == "" {
			return e.finish(rl, run, control.ResultFailed, codes.Wrap(codes.NoBackup, errors.New("no backup was taken before the current version")), nil)
		}
		if _, err := e.Backups.Get(st.Current.BackupBefore); err != nil {
			return e.finish(rl, run, control.ResultFailed, err, nil)
		}
		j.Restore = st.Current.BackupBefore
	}
	e.journal(j, state.StepPrepare)
	rl.Printf("roll back %s to %s", run.From, run.To)
	return e.rollbackFrom(ctx, j, run, rl, state.StepPull)
}

func (e *Engine) rollbackFrom(ctx context.Context, j *state.Journal, run control.Run, rl *runlog.Log, step string) control.Run {
	if step == state.StepPull {
		e.journal(j, state.StepPull)
		if err := e.Docker.Pull(ctx, j.To.Ref()); err != nil {
			rl.Printf("pull %s: %v (using the local copy)", j.To.Ref(), err)
		}
		step = state.StepStopOld
	}
	if j.Restore != "" && (step == state.StepStopOld || step == state.StepRestore) {
		committed, paused, err := e.safeRestoreWebmail(ctx, j, &run, rl, j.Restore, j.To.Ref(), false)
		if paused != nil {
			return *paused
		}
		if err != nil {
			keptRunning := j.Step == state.StepPull || j.Step == state.StepPrepare
			run.Note = restoreFailureNote(err, keptRunning)
			if !keptRunning {
				e.ensureRunning(ctx, j.From, rl)
				if e.Proxy.Port() != Port(j.From.Slot) {
					if serr := e.Proxy.Switch(ctx, Port(j.From.Slot), e.Builds()); serr != nil {
						rl.Printf("switching Caddy back failed: %v", serr)
					}
				}
			}
			return e.finish(rl, run, control.ResultFailed, err, nil)
		}
		_ = committed
	}
	j.RestoreDir = ""
	return e.startAndSwitch(ctx, j, run, rl, false)
}

// Restart creates the current version again in the other slot and swaps,
// so no request is dropped.
func (e *Engine) Restart(ctx context.Context, rl *runlog.Log) control.Run {
	st := e.State.Get()
	now := e.Clock.Now().UTC()
	run := control.Run{ID: rl.ID, Action: control.RunRestart, From: version(st.Current), To: version(st.Current), StartedAt: now}
	if st.Current == nil {
		return e.finish(rl, run, control.ResultFailed, codes.Wrap(codes.NotInstalled, errors.New("nothing is installed")), nil)
	}
	to := *st.Current
	to.Slot = Other(st.Current.Slot)
	j := &state.Journal{RunID: rl.ID, Action: "restart", StartedAt: now, From: st.Current, To: &to}
	e.journal(j, state.StepPrepare)
	rl.Printf("restart %s in slot %s", to.Version, to.Slot)
	return e.startAndSwitch(ctx, j, run, rl, false)
}

// RestoreBackup writes a backup back into the volumes. The webmail is
// down while it runs, and live data is not modified until every volume
// has been unpacked and verified.
func (e *Engine) RestoreBackup(ctx context.Context, id string, rl *runlog.Log) control.Run {
	st := e.State.Get()
	now := e.Clock.Now().UTC()
	run := control.Run{ID: rl.ID, Action: "restore", From: version(st.Current), To: version(st.Current), StartedAt: now}
	if st.Current == nil {
		return e.finish(rl, run, control.ResultFailed, codes.Wrap(codes.NotInstalled, errors.New("nothing is installed")), nil)
	}
	if _, err := e.Backups.Get(id); err != nil {
		run.Note = restoreFailureNote(err, true)
		return e.finish(rl, run, control.ResultFailed, err, nil)
	}
	cur := *st.Current
	j := &state.Journal{RunID: rl.ID, Action: "restore", StartedAt: now, From: st.Current, To: &cur, Restore: id}
	e.journal(j, state.StepPrepare)
	return e.restoreFrom(ctx, j, run, rl, state.StepStopOld)
}

func (e *Engine) restoreFrom(ctx context.Context, j *state.Journal, run control.Run, rl *runlog.Log, step string) control.Run {
	name := Container(j.From.Slot)
	if step == state.StepStopOld || step == state.StepRestore {
		_, paused, err := e.safeRestoreWebmail(ctx, j, &run, rl, j.Restore, j.From.Ref(), false)
		if paused != nil {
			return *paused
		}
		if err != nil {
			keptRunning := j.Step == state.StepPrepare
			run.Note = restoreFailureNote(err, keptRunning)
			if !keptRunning {
				e.ensureRunning(ctx, j.From, rl)
				if e.Proxy.Port() != Port(j.From.Slot) {
					if serr := e.Proxy.Switch(ctx, Port(j.From.Slot), e.Builds()); serr != nil {
						rl.Printf("switching Caddy back failed: %v", serr)
					}
				}
				if werr := e.waitReady(ctx, name, Port(j.From.Slot), rl); werr != nil && ctx.Err() == nil {
					rl.Printf("warning: %s did not report ready after restarting with old data: %v", name, werr)
				}
			}
			return e.finish(rl, run, control.ResultFailed, err, nil)
		}
	}
	j.RestoreDir = ""
	e.journal(j, state.StepStart)
	e.ensureRunning(ctx, j.From, rl)
	e.journal(j, state.StepReady)
	if err := e.waitReady(ctx, name, Port(j.From.Slot), rl); err != nil {
		if ctx.Err() != nil {
			// Agent shutting down while waiting for the already-restored
			// container: leave the journal at StepReady for the next start.
			rl.Printf("agent stopped while waiting for %s to become ready; recovery will finish on restart", name)
			return run
		}
		return e.finish(rl, run, control.ResultFailed, err, nil)
	}
	return e.complete(ctx, j, run, rl)
}

// stepIndex orders steps; anything unknown counts as before the switch.
func stepIndex(step string) int {
	order := []string{state.StepPrepare, state.StepVerify, state.StepPull, state.StepBackup, state.StepStatic,
		state.StepStopOld, state.StepRestore, state.StepStart, state.StepReady, state.StepSwitch, state.StepStop,
		state.StepWatch, state.StepRollback}
	for i, s := range order {
		if s == step {
			return i
		}
	}
	return 0
}

// Recover finishes or undoes the run a journal describes. It runs at agent
// start, before anything else.
func (e *Engine) Recover(ctx context.Context, rl *runlog.Log) *control.Run {
	st := e.State.Get()
	j := st.Journal
	if j == nil {
		return nil
	}
	run := control.Run{ID: j.RunID, Action: j.Action, From: version(j.From), To: version(j.To), StartedAt: j.StartedAt}
	if j.Action == "update" {
		run.Action = control.RunUpdate
	}
	rl.Printf("the agent stopped during this run at step %q, recovering", j.StepLabel())
	interrupted := codes.Wrap(codes.Interrupted, fmt.Errorf("the agent stopped at step %s", j.StepLabel()))
	var r control.Run
	switch j.Action {
	case "update", "restart":
		r = e.recoverSwap(ctx, j, run, rl, interrupted)
	case "rollback":
		switch j.Step {
		case state.StepPrepare, state.StepPull:
			if j.From != nil {
				e.ensureRunning(ctx, j.From, rl)
			}
			run.Note = restoreFailureNote(interrupted, true)
			r = e.finish(rl, run, control.ResultFailed, interrupted, nil)
		case state.StepStopOld:
			if j.From != nil {
				e.ensureRunning(ctx, j.From, rl)
			}
			run.Note = restoreFailureNote(interrupted, false)
			r = e.finish(rl, run, control.ResultFailed, interrupted, nil)
		case state.StepRestore:
			r = e.rollbackFrom(ctx, j, run, rl, j.Step)
		case state.StepStart, state.StepReady:
			r = e.startAndSwitch(ctx, j, run, rl, false)
		default:
			r = e.recoverSwap(ctx, j, run, rl, interrupted)
		}
	case "restore":
		switch j.Step {
		case state.StepPrepare:
			if j.From != nil {
				e.ensureRunning(ctx, j.From, rl)
			}
			run.Note = restoreFailureNote(interrupted, true)
			r = e.finish(rl, run, control.ResultFailed, interrupted, nil)
		case state.StepStopOld:
			if j.From != nil {
				e.ensureRunning(ctx, j.From, rl)
			}
			run.Note = restoreFailureNote(interrupted, false)
			r = e.finish(rl, run, control.ResultFailed, interrupted, nil)
		case state.StepRestore:
			r = e.restoreFrom(ctx, j, run, rl, j.Step)
		case state.StepStart, state.StepReady:
			r = e.restoreFrom(ctx, j, run, rl, state.StepStart)
		default:
			r = e.restoreFrom(ctx, j, run, rl, state.StepStopOld)
		}
	default:
		r = e.finish(rl, run, control.ResultFailed, interrupted, nil)
	}
	return &r
}

// recoverSwap handles update, restart and the switch part of rollback.
func (e *Engine) recoverSwap(ctx context.Context, j *state.Journal, run control.Run, rl *runlog.Log, interrupted error) control.Run {
	idx := stepIndex(j.Step)
	if j.Step == state.StepRollback || (j.Action == "update" && j.Step == state.StepRestore) {
		reason := interrupted
		if j.Reason != "" {
			reason = codes.Wrap(codes.Code(j.Reason), errors.New("rollback interrupted, finishing it"))
		}
		return e.rollbackAfterSwitch(ctx, j, run, rl, reason)
	}
	if idx < stepIndex(state.StepSwitch) {
		// The target never had the traffic.
		return e.abort(ctx, j, run, rl, interrupted, false)
	}
	name, port := Container(j.To.Slot), Port(j.To.Slot)
	c, err := e.Docker.Inspect(ctx, name)
	up := err == nil && c.Exists && c.Running && c.Labels[docker.LabelDigest] == j.To.Digest
	if up {
		up, _ = e.Probe.Ready(ctx, port)
	}
	live := e.Proxy.Port() == port
	if !up {
		if live || idx > stepIndex(state.StepSwitch) {
			if j.Action == "update" {
				return e.rollbackAfterSwitch(ctx, j, run, rl, interrupted)
			}
		}
		return e.abort(ctx, j, run, rl, interrupted, false)
	}
	if !live {
		build, _ := e.Probe.BuildID(ctx, port)
		if err := e.switchTo(ctx, port, build, rl); err != nil {
			if j.From != nil {
				e.Proxy.Switch(ctx, Port(j.From.Slot), e.Builds())
			}
			return e.abort(ctx, j, run, rl, err, false)
		}
	}
	if j.SwitchedAt == nil {
		at := e.Clock.Now().UTC()
		j.SwitchedAt = &at
	}
	e.journal(j, state.StepStop)
	e.stopOld(ctx, j, rl)
	if j.Action == "update" {
		e.journal(j, state.StepWatch)
		if err := e.watch(ctx, name, port, *j.SwitchedAt, rl); err != nil {
			return e.rollbackAfterSwitch(ctx, j, run, rl, err)
		}
	}
	return e.complete(ctx, j, run, rl)
}

// Reconcile makes Docker and Caddy match state.json when no run is in
// progress: the current container runs and has the traffic.
func (e *Engine) Reconcile(ctx context.Context, logf func(string, ...any)) {
	st := e.State.Get()
	if st.Current == nil || st.Journal != nil {
		return
	}
	rl := printf(logf)
	cur := st.Current
	name := Container(cur.Slot)
	c, err := e.Docker.Inspect(ctx, name)
	if err != nil {
		logf("reconcile: %v", err)
		return
	}
	if !c.Exists || c.Labels[docker.LabelDigest] != cur.Digest || (!c.Running && !c.Restarting) {
		e.ensureRunning(ctx, cur, rl)
	}
	if e.Proxy.Port() != Port(cur.Slot) {
		logf("reconcile: Caddy points at %d, switching it to %s", e.Proxy.Port(), name)
		if err := e.Proxy.Switch(ctx, Port(cur.Slot), e.Builds()); err != nil {
			logf("reconcile: %v", err)
		}
	}
}

type printf func(string, ...any)

func (p printf) Printf(f string, a ...any) { p(f, a...) }

// ArchiveStatic copies an image's /app/.next/static into
// static/<build id>/_next/static, which Caddy serves, and keeps the newest
// three builds. The files come from a container that never ran, so they are
// the image's own, and only directories and regular files stay.
func (e *Engine) ArchiveStatic(ctx context.Context, image string) error {
	dir := e.Paths.StaticDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	os.Chmod(dir, 0o755)
	tmp, err := os.MkdirTemp(dir, ".partial-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	os.Chmod(tmp, 0o755)
	name := layout.ContainerFiles
	// One an interrupted run left.
	if err := e.Docker.Remove(ctx, name); err != nil {
		return err
	}
	if err := e.Docker.Create(ctx, name, image); err != nil {
		return err
	}
	defer e.Docker.Remove(context.WithoutCancel(ctx), name)
	if err := e.Docker.CopyFrom(ctx, name, "/app/.next/BUILD_ID", filepath.Join(tmp, "BUILD_ID")); err != nil {
		return err
	}
	id, err := readBuildID(filepath.Join(tmp, "BUILD_ID"))
	if err != nil {
		return err
	}
	dst := filepath.Join(dir, id)
	now := e.Clock.Now()
	if _, err := os.Stat(dst); err == nil {
		os.Chtimes(dst, now, now)
	} else {
		if err := os.MkdirAll(filepath.Join(tmp, "_next"), 0o755); err != nil {
			return err
		}
		if err := e.Docker.CopyFrom(ctx, name, "/app/.next/static", filepath.Join(tmp, "_next", "static")); err != nil {
			return err
		}
		if err := onlyFiles(filepath.Join(tmp, "_next", "static")); err != nil {
			return err
		}
		os.Remove(filepath.Join(tmp, "BUILD_ID"))
		if err := os.Rename(tmp, dst); err != nil {
			return err
		}
		os.Chtimes(dst, now, now)
	}
	for i, b := range e.allBuilds() {
		if i >= 3 {
			os.RemoveAll(filepath.Join(dir, b))
		}
	}
	return nil
}

// readBuildID reads a copied BUILD_ID, which has to be a small regular file.
func readBuildID(path string) (string, error) {
	f, err := os.OpenFile(path, os.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0)
	if err != nil {
		return "", err
	}
	defer f.Close()
	if fi, err := f.Stat(); err != nil {
		return "", err
	} else if !fi.Mode().IsRegular() {
		return "", errors.New("BUILD_ID is not a regular file")
	}
	b, err := io.ReadAll(io.LimitReader(f, 1024))
	if err != nil {
		return "", err
	}
	id := strings.TrimSpace(string(b))
	if !proxy.ValidBuildID(id) {
		return "", errors.New("BUILD_ID does not hold a build id")
	}
	return id, nil
}

// onlyFiles removes everything below dir that is neither a directory nor a
// regular file.
func onlyFiles(dir string) error {
	fi, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	if !fi.IsDir() {
		return fmt.Errorf("%s is not a directory", filepath.Base(dir))
	}
	return filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() || d.Type().IsRegular() {
			return nil
		}
		return os.Remove(p)
	})
}

// Builds lists the archived builds Caddy serves from, newest first.
func (e *Engine) Builds() []string {
	out := e.allBuilds()
	if len(out) > 3 {
		out = out[:3]
	}
	return out
}

func (e *Engine) allBuilds() []string {
	ents, _ := os.ReadDir(e.Paths.StaticDir())
	type b struct {
		id string
		t  time.Time
	}
	var list []b
	for _, en := range ents {
		if !en.IsDir() || !proxy.ValidBuildID(en.Name()) {
			continue
		}
		if fi, err := en.Info(); err == nil {
			list = append(list, b{en.Name(), fi.ModTime()})
		}
	}
	sort.Slice(list, func(i, j int) bool { return list[i].t.After(list[j].t) })
	var out []string
	for _, x := range list {
		out = append(out, x.id)
	}
	return out
}

// Package agent is the daemon behind `bulwark agent`: it reads the
// console's files in control/in, checks the version server, installs
// updates in the maintenance window through the engine, writes status and
// heartbeat into control/out and answers the CLI on a unix socket.
package agent

import (
	"context"
	"errors"
	"fmt"
	"log"
	"math/rand/v2"
	"os"
	"sync"
	"time"
	"unicode/utf16"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/backup"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/engine"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/plain"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/runlog"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/semver"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/settings"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/state"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/versionsrv"
)

const (
	pollEvery       = 2 * time.Second
	heartbeatEvery  = 15 * time.Second
	checkEvery      = time.Hour
	checkJitter     = 10 * time.Minute
	maxPerHour      = 6
	checkMinGap     = time.Minute
	rebootRetryWait = 6 * time.Hour
)

// VersionSource is the version server; tests use a fake.
type VersionSource interface {
	Fetch(ctx context.Context, channel, current, commit string) (*versionsrv.Response, error)
}

// SelfUpdater replaces the agent binary.
type SelfUpdater interface {
	Update(ctx context.Context, runID, version string, rl *runlog.Log) error
}

// Agent is the daemon.
type Agent struct {
	Paths       layout.Paths
	Install     *layout.Install
	Cfg         layout.Config
	Version     string
	Engine      *engine.Engine
	State       *state.Store
	VS          VersionSource
	Clock       engine.Clock
	Log         *log.Logger
	SelfUpdater SelfUpdater
	// Reboot reboots the machine.
	Reboot func(ctx context.Context) error

	mu           sync.Mutex
	settings     settings.Settings
	settingsErr  *codes.Code
	requestErr   *codes.Code
	requestSeen  uint64 // see lastRequestSeq
	phase        string
	resp         *versionsrv.Response
	respErr      error
	nextCheck    time.Time
	lastCheckReq time.Time
	channelCheck time.Time // the last check that a change of channel asked for
	lastReboot   time.Time
	busy         bool
	queued       int
	jobs         chan *job
	checkMu      sync.Mutex
	proxyNewest  state.Image // the newest mail proxy, from the last check
}

type result struct {
	Run *control.Run
	Err error
}

type job struct {
	action      string // update, rollback, restart, restore, backup, reboot, self-update
	auto        bool
	request     bool // from control/in
	target      *engine.Target
	pick        func(ctx context.Context) (*engine.Target, error)
	restoreData bool
	backupID    string
	version     string       // self-update
	proxy       *state.Image // mail-proxy-update
	started     chan string
	done        chan result
}

func (a *Agent) logf(format string, args ...any) {
	if a.Log != nil {
		a.Log.Print(plain.Entry(fmt.Sprintf(format, args...)))
	}
}

func (a *Agent) now() time.Time { return a.Clock.Now() }

// Settings returns the settings in effect.
func (a *Agent) Settings() settings.Settings {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.settings
}

// Prepare creates the directories with their owners and modes, loads the
// settings and finishes an interrupted run. It runs once before Run.
func (a *Agent) Prepare(ctx context.Context) error {
	if a.jobs == nil {
		a.jobs = make(chan *job, 4)
	}
	a.phase = control.StateIdle
	if err := EnsureDirs(a.Paths); err != nil {
		return err
	}
	s, err := LoadSettings(a.Paths)
	if err != nil {
		return fmt.Errorf("settings: %w", err)
	}
	a.settings = s
	if err := ApplyOSUpdates(a.Paths, s.OSUpdates); err != nil {
		a.logf("os updates: %v", err)
	}
	if a.Cfg.Dev {
		a.logf("WARNING: %s is present: test images, version server or signer may be overridden", a.Paths.DevFile())
	}
	if a.Engine != nil && a.Engine.Docker != nil {
		if err := a.Engine.Docker.CleanupHelpers(ctx); err != nil {
			a.logf("clean up helper containers: %v", err)
		}
	}
	openJournal := a.State.Get().Journal != nil
	if p := a.State.Get().MailProxy; p != nil && p.Journal != nil {
		openJournal = true
	}
	if openJournal {
		// Write a heartbeat before a potentially slow recovery so the
		// self-update guard does not roll back and skip the new agent while
		// it is still unpacking or waiting for the webmail to become ready.
		a.writeHeartbeat()
	}
	if j := a.State.Get().Journal; j != nil {
		a.logf("recovering run %s (%s, step %s)", j.RunID, j.Action, j.Step)
		rl, err := a.openLog(j.RunID)
		if err != nil {
			return err
		}
		run := a.Engine.Recover(ctx, rl)
		rl.Close()
		if run != nil {
			a.logf("run %s: %s", run.ID, run.Result)
		}
	}
	if p := a.State.Get().MailProxy; p != nil && p.Journal != nil {
		rl, err := a.openLog(p.Journal.RunID)
		if err != nil {
			return err
		}
		if run := a.Engine.RecoverProxy(ctx, rl); run != nil {
			a.logf("run %s: %s", run.ID, run.Result)
		}
		rl.Close()
	}
	// First, so the webmail finds it.
	a.Engine.ReconcileProxy(ctx, a.logf)
	a.Engine.Reconcile(ctx, a.logf)
	a.selfUpdateArrived()
	a.writeHeartbeat()
	a.writeStatus()
	return nil
}

// EnsureDirs creates the host layout below Root with its owners and modes.
func EnsureDirs(p layout.Paths) error {
	type dir struct {
		path     string
		mode     os.FileMode
		uid, gid int
	}
	dirs := []dir{
		{p.EtcDir(), 0o755, 0, 0},
		{p.LibDir(), 0o755, 0, 0},
		// Root only: Docker mounts in and out into the container by themselves.
		{p.ControlDir(), 0o700, 0, 0},
		{p.InDir(), 0o700, layout.ContainerUID, layout.ContainerGID},
		{p.OutDir(), 0o755, 0, 0},
		{p.OutLogsDir(), 0o755, 0, 0},
		{p.BackupsDir(), 0o700, 0, 0},
		{p.StaticDir(), 0o755, 0, 0},
		{p.TUFCacheDir(), 0o700, 0, 0},
		{p.DockerConfigDir(), 0o700, 0, 0},
		{p.DownloadDir(), 0o700, 0, 0},
		{p.LogDir(), 0o700, 0, 0},
		{p.RunDir(), 0o700, 0, 0},
	}
	root := os.Geteuid() == 0
	for _, d := range dirs {
		if err := os.MkdirAll(d.path, d.mode); err != nil {
			return err
		}
		fi, err := os.Lstat(d.path)
		if err != nil {
			return err
		}
		if !fi.IsDir() {
			return fmt.Errorf("%s is not a directory", d.path)
		}
		if err := os.Chmod(d.path, d.mode); err != nil {
			return err
		}
		if root {
			if err := os.Lchown(d.path, d.uid, d.gid); err != nil {
				return err
			}
		}
	}
	return nil
}

func (a *Agent) openLog(id string) (*runlog.Log, error) {
	rl, err := runlog.Open(id, a.now, a.Paths.LogDir(), a.Paths.OutLogsDir())
	if err != nil {
		return nil, err
	}
	rl.Echo = func(s string) { a.logf("%s", s) }
	return rl, nil
}

// newID returns a run id that no log uses yet.
func (a *Agent) newID(action string) string {
	t := a.now()
	for i := 0; i < 120; i++ {
		id := runlog.NewID(t, action)
		if _, err := os.Stat(a.Paths.LogDir() + "/" + id + ".log"); errors.Is(err, os.ErrNotExist) {
			if _, err := os.Stat(a.Paths.BackupsDir() + "/" + id); errors.Is(err, os.ErrNotExist) {
				return id
			}
		}
		t = t.Add(time.Second)
	}
	return runlog.NewID(t, action)
}

// Run is the main loop.
func (a *Agent) Run(ctx context.Context) error {
	// A run is never cancelled halfway: when the agent stops, the process
	// ends and the journal lets the next start finish or undo the run.
	go a.runner(context.WithoutCancel(ctx))
	a.mu.Lock()
	a.nextCheck = a.now().Add(30*time.Second + time.Duration(rand.Int64N(int64(time.Minute))))
	a.mu.Unlock()
	tick := time.NewTicker(pollEvery)
	defer tick.Stop()
	lastBeat := a.now()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-tick.C:
		}
		a.Tick(ctx)
		if a.now().Sub(lastBeat) >= heartbeatEvery {
			a.writeHeartbeat()
			a.writeStatus()
			lastBeat = a.now()
		}
	}
}

// Tick does one round of the loop: control files, version check, planned
// runs.
func (a *Agent) Tick(ctx context.Context) {
	a.PollControl(ctx)
	a.mu.Lock()
	due := !a.nextCheck.IsZero() && !a.now().Before(a.nextCheck)
	if due {
		// While a check runs the next one stays due, so at most one follows
		// it however often it is asked for.
		due = a.checkMu.TryLock()
	}
	if due {
		a.nextCheck = time.Time{}
	}
	a.mu.Unlock()
	if due {
		go func() {
			defer a.checkMu.Unlock()
			a.check(ctx)
		}()
	}
	a.Plan(ctx)
	a.planMailProxy()
}

func (a *Agent) idle() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return !a.busy && a.queued == 0
}

func (a *Agent) setPhase(p string) {
	a.mu.Lock()
	a.phase = p
	a.mu.Unlock()
	a.writeStatus()
}

// queryChannel is the channel the version server is asked about.
func (a *Agent) queryChannel() string {
	s := a.Settings()
	if s.Channel != settings.ChannelOff {
		return s.Channel
	}
	if cur := a.State.Get().Current; cur != nil && cur.Channel == settings.ChannelBeta {
		return settings.ChannelBeta
	}
	return settings.ChannelStable
}

func (a *Agent) installed() versionsrv.Installed {
	st := a.State.Get()
	in := versionsrv.Installed{Skipped: map[string]bool{}}
	if st.Current != nil {
		in.Version = st.Current.Version
	}
	for _, s := range st.Skipped {
		in.Skipped[s] = true
	}
	return in
}

// Check asks the version server and keeps the answer.
func (a *Agent) Check(ctx context.Context) (*versionsrv.Response, error) {
	a.checkMu.Lock()
	defer a.checkMu.Unlock()
	return a.check(ctx)
}

// check is Check for a caller that holds checkMu.
func (a *Agent) check(ctx context.Context) (*versionsrv.Response, error) {
	a.mu.Lock()
	wasIdle := a.phase == control.StateIdle
	if wasIdle {
		a.phase = control.StateChecking
	}
	a.nextCheck = time.Time{}
	a.mu.Unlock()
	channel := a.queryChannel()
	cur := a.State.Get().Current
	v, commit := "", ""
	if cur != nil && cur.Channel == channel {
		v, commit = cur.Version, cur.Commit
	} else if cur != nil && channel == settings.ChannelStable {
		v = cur.Version
	}
	cctx, cancel := context.WithTimeout(ctx, time.Minute)
	resp, err := a.VS.Fetch(cctx, channel, v, commit)
	cancel()
	now := a.now()
	next := now.Add(checkEvery - checkJitter + time.Duration(rand.Int64N(int64(2*checkJitter))))
	a.mu.Lock()
	if err != nil {
		a.respErr = err
		// Try again sooner after a failure.
		next = now.Add(10*time.Minute + time.Duration(rand.Int64N(int64(5*time.Minute))))
	} else {
		a.resp, a.respErr = resp, nil
	}
	// One that was asked for meanwhile stays as it is.
	if a.nextCheck.IsZero() {
		a.nextCheck = next
	}
	if wasIdle && a.phase == control.StateChecking {
		a.phase = control.StateIdle
	}
	a.mu.Unlock()
	if err != nil {
		a.logf("version check (%s): %v", channel, err)
	} else {
		a.State.Update(func(s *state.State) { s.LastCheck = now.UTC() })
		a.maybeSelfUpdate(resp)
	}
	a.checkMailProxy(ctx)
	a.writeStatus()
	return resp, err
}

// response returns the last answer for the channel in use.
func (a *Agent) response() *versionsrv.Response {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.resp == nil || a.resp.Channel != a.queryChannelLocked() {
		return nil
	}
	return a.resp
}

func (a *Agent) queryChannelLocked() string {
	if a.settings.Channel != settings.ChannelOff {
		return a.settings.Channel
	}
	if cur := a.State.Get().Current; cur != nil && cur.Channel == settings.ChannelBeta {
		return settings.ChannelBeta
	}
	return settings.ChannelStable
}

// Target turns a pick into an engine target.
func (a *Agent) Target(channel string, p *versionsrv.Pick) engine.Target {
	if channel == settings.ChannelBeta {
		img := state.Image{Channel: channel, Repo: a.Cfg.BetaImage, Version: p.Version, Commit: p.Commit}
		return engine.Target{Image: img, Tag: img.Repo + ":sha-" + p.Commit[:7],
			Identity: engine.IdentityOf(a.Cfg, img), Skip: versionsrv.Key(channel, p.Candidate)}
	}
	img := state.Image{Channel: channel, Repo: a.Cfg.StableImage, Version: p.Version, Commit: p.Commit}
	return engine.Target{Image: img, Tag: img.Repo + ":" + p.Version, Identity: engine.IdentityOf(a.Cfg, img), Skip: p.Version}
}

// Plan starts an automatic run when one is due: the first install, an
// update in the window (or a security update right away), or an OS reboot
// in the window.
func (a *Agent) Plan(ctx context.Context) {
	if !a.idle() || a.State.Get().Journal != nil {
		return
	}
	resp := a.response()
	if resp == nil {
		return
	}
	s := a.Settings()
	now := a.now()
	channel := a.queryChannel()
	in := a.installed()
	st := a.State.Get()
	if st.Current == nil {
		// Nothing installed yet (fresh setup): install the newest release,
		// whatever the window and the channel.
		if retryAt(st, now).After(now) {
			return
		}
		if p := versionsrv.Now(resp, in); p != nil {
			t := a.Target(channel, p)
			a.enqueue(&job{action: "update", auto: true, target: &t})
		}
		return
	}
	var due *versionsrv.Pick
	var dueAt *time.Time
	if s.Channel != settings.ChannelOff {
		if p := versionsrv.Auto(resp, in, now); p != nil {
			due, dueAt = p, versionsrv.InstallAt(p, s, retryAt(st, now))
			if dueAt != nil && !dueAt.After(now) {
				t := a.Target(channel, p)
				a.logf("starting the planned update to %s", p.Version)
				a.enqueue(&job{action: "update", auto: true, target: &t})
				return
			}
		}
	}
	if s.OSReboot && RebootRequired(a.Paths) && s.Window.Contains(now, s.Location()) &&
		now.Sub(a.lastReboot) > rebootRetryWait {
		// An update planned later in this window goes first.
		if sp, ok := s.Window.Current(now, s.Location()); ok && due != nil && dueAt != nil && dueAt.Before(sp.End) {
			return
		}
		a.mu.Lock()
		a.lastReboot = now
		a.mu.Unlock()
		a.enqueue(&job{action: "os-reboot", auto: true})
	}
}

// updateRetry is how long a failed update waits before Plan tries again.
const updateRetry = 10 * time.Minute

// retryAt is when Plan may start an update: now, or updateRetry after one
// that failed.
func retryAt(st state.State, now time.Time) time.Time {
	if st.Last != nil && st.Last.Action == control.RunUpdate && st.Last.Result != control.ResultOK {
		if retry := st.Last.FinishedAt.Add(updateRetry); retry.After(now) {
			return retry
		}
	}
	return now
}

// enqueue hands a job to the runner. It returns false when a run is
// already busy or queued.
func (a *Agent) enqueue(j *job) bool {
	a.mu.Lock()
	if a.busy || a.queued > 0 {
		a.mu.Unlock()
		return false
	}
	a.queued++
	a.mu.Unlock()
	if j.done == nil {
		j.done = make(chan result, 1)
	}
	if j.started == nil {
		j.started = make(chan string, 1)
	}
	a.jobs <- j
	return true
}

func (a *Agent) runner(ctx context.Context) {
	for j := range a.jobs {
		a.mu.Lock()
		a.queued--
		a.busy = true
		a.mu.Unlock()
		r := a.execute(ctx, j)
		a.mu.Lock()
		a.busy = false
		a.phase = control.StateIdle
		a.mu.Unlock()
		a.writeStatus()
		j.done <- r
	}
}

func (a *Agent) execute(ctx context.Context, j *job) result {
	if j.action != "os-reboot" && j.action != "reboot" && j.action != "self-update" {
		st := a.State.Get()
		if st.Journal != nil {
			close(j.started)
			err := codes.Wrap(codes.RestoreFailed, fmt.Errorf("previous %s (%s, step %s) did not finish restoring the data; see `bulwark logs --run %s` and restart bulwark-agent once fixed",
				st.Journal.Action, st.Journal.RunID, st.Journal.StepLabel(), st.Journal.RunID))
			if j.request {
				a.setRequestErr(codes.Of(err))
			}
			return result{Err: err}
		}
		if st.MailProxy != nil && st.MailProxy.Journal != nil {
			pj := st.MailProxy.Journal
			close(j.started)
			err := codes.Wrap(codes.RestoreFailed, fmt.Errorf("previous mail proxy run (%s, step %s) did not finish restoring the data; see `bulwark logs --run %s` and restart bulwark-agent once fixed",
				pj.RunID, pj.StepLabel(), pj.RunID))
			if j.request {
				a.setRequestErr(codes.Of(err))
			}
			return result{Err: err}
		}
	}
	if j.pick != nil {
		t, err := j.pick(ctx)
		if err != nil {
			close(j.started)
			if j.request {
				a.setRequestErr(codes.Of(err))
			}
			return result{Err: err}
		}
		j.target = t
	}
	id := a.newID(j.action)
	rl, err := a.openLog(id)
	if err != nil {
		close(j.started)
		return result{Err: codes.Wrap(codes.Internal, err)}
	}
	defer rl.Close()
	j.started <- id
	if j.auto {
		rl.Printf("automatic run")
	}
	var run control.Run
	switch j.action {
	case "update":
		a.setPhase(control.StateUpdating)
		run = a.Engine.Update(ctx, *j.target, rl)
	case "rollback":
		a.setPhase(control.StateRollingBack)
		run = a.Engine.Rollback(ctx, j.restoreData, rl)
	case "restart":
		a.setPhase(control.StateRestarting)
		run = a.Engine.Restart(ctx, rl)
	case "restore":
		a.setPhase(control.StateRollingBack)
		run = a.Engine.RestoreBackup(ctx, j.backupID, rl)
	case "backup":
		return a.manualBackup(ctx, id, rl)
	case "os-reboot", "reboot":
		run = a.reboot(ctx, id, rl)
	case engine.RunProxyUpdate:
		a.setPhase(control.StateUpdating)
		run = a.Engine.UpdateProxy(ctx, *j.proxy, rl)
	case engine.RunProxyRollback:
		a.setPhase(control.StateRollingBack)
		run = a.Engine.RollbackProxy(ctx, j.restoreData, rl)
	case engine.RunProxyRestart:
		a.setPhase(control.StateRestarting)
		run = a.Engine.RestartProxy(ctx, rl)
	case "self-update":
		a.setPhase(control.StateUpdating)
		run = a.selfUpdate(ctx, id, j.version, rl)
	default:
		return result{Err: codes.Wrap(codes.Internal, fmt.Errorf("unknown job %s", j.action))}
	}
	if run.Result != control.ResultOK && j.request && run.Reason != nil {
		a.setRequestErr(*run.Reason)
	}
	return result{Run: &run}
}

func (a *Agent) manualBackup(ctx context.Context, id string, rl *runlog.Log) result {
	st := a.State.Get()
	if st.Current == nil {
		return result{Err: codes.Wrap(codes.NotInstalled, errors.New("nothing is installed"))}
	}
	cur := st.Current
	rl.Printf("backup of %s's data", cur.Version)
	m, err := a.Engine.Backups.Create(ctx, id, cur.Ref(), cur.Version, cur.Digest, a.Install, a.now(), rl.Printf)
	if err != nil {
		rl.Printf("failed: %v", err)
		return result{Err: err}
	}
	protect := []string{m.ID}
	if cur.BackupBefore != "" {
		protect = append(protect, cur.BackupBefore)
	}
	a.Engine.Backups.Prune(protect...)
	rl.Printf("ok: backup %s, %d bytes", m.ID, m.Bytes())
	a.writeStatus()
	return result{Run: &control.Run{ID: id, Action: "backup", From: cur.Version, To: cur.Version, Result: control.ResultOK,
		StartedAt: m.At, FinishedAt: a.now().UTC()}}
}

func (a *Agent) reboot(ctx context.Context, id string, rl *runlog.Log) control.Run {
	a.setPhase(control.StateRebooting)
	now := a.now().UTC()
	st := a.State.Get()
	run := control.Run{ID: id, Action: control.RunOSReboot, From: versionOf(st.Current), To: versionOf(st.Current),
		Result: control.ResultOK, StartedAt: now, FinishedAt: now}
	rl.Printf("rebooting the machine")
	a.State.Update(func(s *state.State) { r := run; s.Last = &r })
	engine.AppendHistoryTo(a.Paths, run)
	a.writeStatus()
	if a.Reboot == nil {
		rl.Printf("no reboot command in this mode")
		return run
	}
	if err := a.Reboot(ctx); err != nil {
		c := codes.RebootFailed
		run.Result, run.Reason, run.FinishedAt = control.ResultFailed, &c, a.now().UTC()
		rl.Printf("reboot failed: %v", err)
		a.State.Update(func(s *state.State) { r := run; s.Last = &r })
		engine.AppendHistoryTo(a.Paths, run)
	}
	return run
}

func versionOf(d *state.Deployment) string {
	if d == nil {
		return ""
	}
	return d.Version
}

func (a *Agent) setRequestErr(c codes.Code) {
	a.mu.Lock()
	a.requestErr = &c
	a.mu.Unlock()
	a.writeStatus()
}

// UpdateNowPick returns the target for "update now" or `bulwark update
// [--version X] [--force]`, after a fresh check.
func (a *Agent) UpdateNowPick(version string, force bool) func(ctx context.Context) (*engine.Target, error) {
	return func(ctx context.Context) (*engine.Target, error) {
		resp, err := a.Check(ctx)
		if err != nil {
			return nil, err
		}
		channel := resp.Channel
		in := a.installed()
		var p *versionsrv.Pick
		if version != "" {
			p, err = versionsrv.Find(resp, in, version, force)
			if err != nil {
				return nil, err
			}
		} else {
			p = versionsrv.Now(resp, in)
			if p == nil {
				return nil, codes.Wrap(codes.NoUpdate, errors.New("no newer version is available"))
			}
		}
		t := a.Target(channel, p)
		t.AllowOlder = force
		return &t, nil
	}
}

// available is status.available.
func (a *Agent) available(st state.State, s settings.Settings, now time.Time) *control.Available {
	resp := a.response()
	if resp == nil {
		return nil
	}
	in := a.installed()
	p := versionsrv.Now(resp, in)
	if p == nil {
		// Show a held version so the console can say why nothing installs.
		var held *versionsrv.Candidate
		for i, c := range resp.Candidates {
			if c.Held && (resp.Channel == settings.ChannelBeta || in.Version == "" || semver.Less(in.Version, c.Version)) {
				held = &resp.Candidates[i]
			}
		}
		if held == nil {
			return nil
		}
		return &control.Available{Version: held.Version, Severity: held.Severity, Advisory: advisoryFor(in.Version, held.Advisory),
			ReleasedAt: held.ReleasedAt, Held: true}
	}
	sev := versionsrv.SeverityNormal
	if p.Security {
		sev = versionsrv.SeveritySecurity
	}
	at := versionsrv.InstallAt(p, s, retryAt(st, now))
	if st.Current == nil {
		// The first install does not wait for the window (see Plan).
		t := retryAt(st, now)
		at = &t
	}
	return &control.Available{Version: p.Version, Severity: sev, Advisory: advisoryFor(in.Version, p.Advisory), ReleasedAt: p.ReleasedAt,
		AutoInstallAt: at}
}

// The console of webmails up to shortAdvisoryUntil reads no status whose
// advisory is longer than shortAdvisory UTF-16 units.
const (
	shortAdvisoryUntil = "1.25.0"
	shortAdvisory      = 200
)

// advisoryFor is the advisory as the running webmail's console takes it.
func advisoryFor(running string, text *string) *string {
	if text == nil || running == "" || semver.Less(shortAdvisoryUntil, running) {
		return text
	}
	units := utf16.Encode([]rune(*text))
	if len(units) <= shortAdvisory {
		return text
	}
	const more = "..."
	cut := units[:shortAdvisory-len(more)]
	if u := cut[len(cut)-1]; u >= 0xd800 && u < 0xdc00 {
		// Not half of a pair.
		cut = cut[:len(cut)-1]
	}
	s := string(utf16.Decode(cut)) + more
	return &s
}

// Status builds status.json.
func (a *Agent) Status() control.Status {
	now := a.now()
	st := a.State.Get()
	a.mu.Lock()
	s := a.settings
	out := control.Status{
		Schema: 1, AgentVersion: a.Version, Dev: a.Cfg.Dev, State: a.phase, Settings: s,
		SettingsSeq: st.SettingsSeq, SettingsError: a.settingsErr,
		RequestSeq: max(st.RequestSeq, a.requestSeen), RequestError: a.requestErr,
		Last: st.Last, Skipped: append([]string{}, st.Skipped...),
	}
	a.mu.Unlock()
	if out.State == "" {
		out.State = control.StateIdle
	}
	if c := st.Current; c != nil {
		out.Current = &control.Current{Version: c.Version, Digest: c.Digest, Since: c.Since}
	}
	if p := st.Previous; p != nil {
		out.Previous = &control.Previous{Version: p.Version, Digest: p.Digest}
	}
	out.Available = a.available(st, s, now)
	out.RebootPending = RebootRequired(a.Paths)
	if out.Available != nil && out.Available.AutoInstallAt != nil {
		t := *out.Available.AutoInstallAt
		out.NextRun = &t
	}
	if out.RebootPending && s.OSReboot {
		t := s.Window.EarliestFrom(now, s.Location())
		if out.NextRun == nil || t.Before(*out.NextRun) {
			out.NextRun = &t
		}
	}
	out.Backups = backup.Summaries(a.Engine.Backups.List())
	out.FirstBoot = firstBootNote(a.Paths, st.LastCheck)
	out.MailProxy = a.mailProxyStatus()
	if st.Journal != nil && a.idle() {
		out.PendingRecovery = fmt.Sprintf("%s %s stopped at step %s and left the webmail stopped; fix the error (`bulwark logs --run %s`) and run `systemctl restart bulwark-agent` to finish recovery",
			st.Journal.Action, st.Journal.RunID, st.Journal.StepLabel(), st.Journal.RunID)
	} else if st.MailProxy != nil && st.MailProxy.Journal != nil && a.idle() {
		pj := st.MailProxy.Journal
		out.PendingRecovery = fmt.Sprintf("mail proxy run %s stopped at step %s and left the mail proxy stopped; fix the error (`bulwark logs --run %s`) and run `systemctl restart bulwark-agent` to finish recovery",
			pj.RunID, pj.StepLabel(), pj.RunID)
	}
	return out
}

// firstBootNote reports what a machine image's first boot could not do,
// until a version check after it succeeded.
func firstBootNote(p layout.Paths, lastCheck time.Time) *control.FirstBoot {
	fb, err := p.LoadFirstbootState()
	if err != nil || fb.FinishedAt == nil || fb.Note == "" || lastCheck.After(*fb.FinishedAt) {
		return nil
	}
	return &control.FirstBoot{FinishedAt: *fb.FinishedAt, OSUpdated: fb.OSUpdated, WebmailChecked: fb.WebmailChecked, Note: fb.Note}
}

// StatusChanged rewrites status.json; the engine calls it on every step.
func (a *Agent) StatusChanged() { a.writeStatus() }

func (a *Agent) writeStatus() {
	st := a.Status()
	if err := control.WriteJSON(a.Paths.OutDir()+"/status.json", st, 0o644); err != nil {
		a.logf("write status: %v", err)
	}
}

func (a *Agent) writeHeartbeat() {
	hb := control.Heartbeat{Schema: 1, At: a.now().UTC(), AgentVersion: a.Version}
	if err := control.WriteJSON(a.Paths.OutDir()+"/heartbeat.json", hb, 0o644); err != nil {
		a.logf("write heartbeat: %v", err)
	}
}

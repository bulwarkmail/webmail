package engine

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/backup"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/docker"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/runlog"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/semver"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/state"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/verify"
)

// The mail proxy (bulwarkmail/legacy-proxy) runs next to the webmail when
// the mail server speaks IMAP instead of JMAP. It keeps its logins and cache
// in an SQLite database that only one process may write, so there is one
// container and an update replaces it: stop, back up, start the new version,
// and go back to the old one with the backup when the new one doesn't stay
// healthy. The webmail keeps running meanwhile.

// Steps of a mail proxy run, in order.
const (
	proxyStepPull   = "pull"
	proxyStepStop   = "stop"
	proxyStepBackup = "backup"
	proxyStepStart  = "start"
	proxyStepWatch  = "watch"
)

// Run actions of the mail proxy in the history.
const (
	RunProxyInstall  = "mail-proxy-install"
	RunProxyUpdate   = "mail-proxy-update"
	RunProxyRollback = "mail-proxy-rollback"
	RunProxyRestart  = "mail-proxy-restart"
)

const proxyStopTimeout = 30 * time.Second

// ProxyVolume describes the proxy's data volume the way backups take it.
func ProxyVolume() *layout.Install {
	return &layout.Install{Schema: 1, DataLayout: layout.LayoutSingle, Volumes: map[string]string{"/app/data": layout.MailProxyVolume}}
}

// ProxyBackups is where the proxy's backups go, apart from the webmail's.
func (e *Engine) ProxyBackups() *backup.Store {
	return &backup.Store{Dir: e.Paths.MailProxyBackupsDir(), Docker: e.Docker}
}

// ProxySpec is the mail proxy's container.
func (e *Engine) ProxySpec(img state.Image) docker.RunSpec {
	env := []string{
		"PORT=8080",
		"DATA_DIR=/data",
		"ADMIN_API_TOKEN_FILE=" + layout.MailProxyTokenDir + "/token",
		// Only this machine's Caddy and the webmail reach the port.
		"TRUST_PROXY=10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7",
	}
	if e.Install.Proxy == layout.ProxyCaddy {
		env = append(env, "PUBLIC_URL=https://"+e.Install.Hostname)
	}
	return docker.RunSpec{
		Name:          layout.ContainerMailProxy,
		Image:         img.Ref(),
		HostPort:      layout.PortMailProxy,
		ContainerPort: 8080,
		HealthPath:    "/healthz",
		Network:       layout.MailProxyNetwork,
		NetworkAlias:  layout.MailProxyHost,
		EnvFile:       e.Paths.MailProxyEnv(),
		Env:           env,
		Mounts: []docker.Mount{
			{Source: layout.MailProxyVolume, Target: "/data"},
			{Source: e.Paths.MailProxyTokenHostDir(), Target: layout.MailProxyTokenDir, ReadOnly: true},
		},
		Labels: map[string]string{
			docker.LabelManaged: "1",
			docker.LabelVersion: img.Version,
			docker.LabelDigest:  img.Digest,
		},
		StopTimeout: proxyStopTimeout,
	}
}

// ProxyHealthy asks the proxy itself.
func (e *Engine) ProxyHealthy(ctx context.Context) bool {
	if e.ProxyProbe != nil {
		return e.ProxyProbe(ctx)
	}
	rctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(rctx, http.MethodGet, fmt.Sprintf("http://127.0.0.1:%d/healthz", layout.PortMailProxy), nil)
	if err != nil {
		return false
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return false
	}
	resp.Body.Close()
	return resp.StatusCode == http.StatusOK
}

// ProxyIdentity is who has to have signed a release of the mail proxy.
func ProxyIdentity(cfg layout.Config, version string) verify.Identity {
	return verify.Identity{Repository: cfg.MailProxyRepository, Workflow: cfg.MailProxyWorkflow, Refs: verify.StableRefs(version)}
}

// NewestProxy is the newest release of the proxy's current major version.
// The version comes from the image itself and counts only together with the
// signature, which has to name the tag of that version (UpdateProxy).
func (e *Engine) NewestProxy(ctx context.Context) (state.Image, error) {
	img := state.Image{Repo: e.Cfg.MailProxyImage}
	digest, err := e.Verifier.ResolveDigest(ctx, img.Repo+":"+layout.MailProxyTag)
	if err != nil {
		return img, err
	}
	img.Digest = digest
	img.Version, err = e.Verifier.ImageVersion(ctx, img.Repo, digest)
	if err != nil {
		return img, err
	}
	if !semver.Valid(img.Version) {
		return img, codes.Wrap(codes.PullFailed, fmt.Errorf("%s names no release version", img.Ref()))
	}
	if semver.Less(img.Version, layout.MailProxyMinVersion) {
		return img, codes.Wrap(codes.UnknownVersion, fmt.Errorf("the newest mail proxy is %s, Bulwark needs %s or newer", img.Version, layout.MailProxyMinVersion))
	}
	return img, nil
}

// ProxyUpdate reports whether img should replace the running proxy: newer,
// and not one that failed here before.
func ProxyUpdate(p *state.MailProxy, img state.Image) bool {
	if p == nil || p.Current == nil || img.Digest == "" || !semver.Less(p.Current.Version, img.Version) {
		return false
	}
	for _, v := range p.Skipped {
		if v == img.Version {
			return false
		}
	}
	return true
}

func (e *Engine) saveProxy(f func(*state.MailProxy)) error {
	return e.save(func(s *state.State) {
		if s.MailProxy == nil {
			s.MailProxy = &state.MailProxy{}
		}
		f(s.MailProxy)
	})
}

func (e *Engine) proxyJournal(j *state.ProxyJournal, step string) error {
	j.Step = step
	j.RestorePhase = ""
	cp := *j
	return e.saveProxy(func(p *state.MailProxy) { p.Journal = &cp })
}

func (e *Engine) proxyJournalPhase(j *state.ProxyJournal, step, phase string) error {
	j.Step = step
	j.RestorePhase = phase
	cp := *j
	return e.saveProxy(func(p *state.MailProxy) { p.Journal = &cp })
}

// pauseProxyRestore records a failed mail proxy restore that cannot safely
// start the proxy yet. The proxy journal stays in state.json so
// ReconcileProxy keeps the proxy stopped and restarting bulwark-agent retries.
func (e *Engine) pauseProxyRestore(rl *runlog.Log, run control.Run, err error, note string) control.Run {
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
	_ = e.saveProxy(func(p *state.MailProxy) {
		r := run
		p.Last = &r
	})
	AppendHistoryTo(e.Paths, run)
	return run
}

func proxyPausedNote(err error, backupID string) string {
	msg := plainReason(err)
	if codes.Of(err) == codes.DiskFull {
		return fmt.Sprintf("%s; the mail proxy data was not touched and the mail proxy stays stopped until you free disk space and run `systemctl restart bulwark-agent` to finish restoring backup %s", msg, backupID)
	}
	return fmt.Sprintf("%s; the mail proxy data was not changed and the mail proxy stays stopped. Fix the error and run `systemctl restart bulwark-agent` to finish restoring backup %s", msg, backupID)
}

func proxyPausedBetweenNote(err error) string {
	return fmt.Sprintf("%s; the mail proxy data is between two states, don't start the mail proxy by hand, fix the error and run `systemctl restart bulwark-agent`", plainReason(err))
}

func proxyPausedDiscardNote(err error) string {
	return fmt.Sprintf("%s; the backup is in place, only the old copy couldn't be removed. Fix the error and run `systemctl restart bulwark-agent`", plainReason(err))
}

func (e *Engine) finishProxy(rl *runlog.Log, run control.Run, result string, reason error, f func(*state.MailProxy)) control.Run {
	run.Result = result
	run.FinishedAt = e.Clock.Now().UTC()
	if reason != nil {
		c := codes.Of(reason)
		run.Reason = &c
		rl.Printf("%s: %v", result, reason)
	} else {
		rl.Printf("%s", result)
	}
	e.saveProxy(func(p *state.MailProxy) {
		if f != nil {
			f(p)
		}
		p.Journal = nil
		r := run
		p.Last = &r
	})
	AppendHistoryTo(e.Paths, run)
	return run
}

func proxyVersion(img *state.Image) string {
	if img == nil {
		return ""
	}
	return img.Version
}

func (e *Engine) proxyState() state.MailProxy {
	if p := e.State.Get().MailProxy; p != nil {
		return *p
	}
	return state.MailProxy{}
}

// UpdateProxy installs img as the mail proxy, or the first one.
func (e *Engine) UpdateProxy(ctx context.Context, img state.Image, rl *runlog.Log) control.Run {
	cur := e.proxyState().Current
	now := e.Clock.Now().UTC()
	run := control.Run{ID: rl.ID, Action: RunProxyUpdate, From: proxyVersion(cur), To: img.Version, StartedAt: now}
	if cur == nil {
		run.Action = RunProxyInstall
	}
	j := &state.ProxyJournal{RunID: rl.ID, StartedAt: now, From: cur, To: img}
	e.proxyJournal(j, proxyStepPull)
	rl.Printf("mail proxy %s to %s", orNone(run.From), img.Version)

	if root, err := e.Docker.RootDir(ctx); err == nil && root != "" {
		if free, err := e.Disk.Free(root); err == nil && free < imageSpace {
			return e.finishProxy(rl, run, control.ResultFailed, codes.Wrap(codes.DiskFull, fmt.Errorf("%d MiB free in %s, the image needs about %d MiB", free>>20, root, imageSpace>>20)), nil)
		}
	}
	if e.Cfg.AllowUnsigned {
		rl.Printf("WARNING: dev.json allows unsigned images, the attestation is not checked")
	} else {
		id := ProxyIdentity(e.Cfg, img.Version)
		prov, err := e.Verifier.ImageProvenance(ctx, img.Repo, img.Digest, id)
		if err != nil {
			return e.finishProxy(rl, run, control.ResultFailed, err, func(p *state.MailProxy) {
				if codes.Of(err) == codes.AttestationFailed {
					p.Skipped = state.AddSkipped(p.Skipped, img.Version)
				}
			})
		}
		j.To.SignedAt, j.To.Commit = prov.SignedAt, prov.Commit
		rl.Printf("build provenance verified: %s, %s on the tag of %s", id.Repository, id.Workflow, img.Version)
	}
	if err := e.Docker.Pull(ctx, j.To.Ref()); err != nil {
		return e.finishProxy(rl, run, control.ResultFailed, err, nil)
	}
	rl.Printf("pulled %s", j.To.Ref())

	if cur != nil {
		if err := e.stopProxyForBackup(ctx, j, rl); err != nil {
			if codes.Of(err) == codes.DiskFull || errors.Is(err, backup.ErrUnreadableArchive) {
				run.Note = fmt.Sprintf("%s; the mail proxy data was not changed and the previous version is running again", plainReason(err))
			}
			return e.undoProxy(ctx, j, run, rl, err, false)
		}
	}
	if err := e.startProxy(ctx, j, rl); err != nil {
		return e.undoProxy(ctx, j, run, rl, err, true)
	}
	return e.watchProxy(ctx, j, run, rl)
}

func (e *Engine) stopProxyForBackup(ctx context.Context, j *state.ProxyJournal, rl *runlog.Log) error {
	e.proxyJournal(j, proxyStepStop)
	rl.Printf("stopping %s, mail is unavailable until the new version is healthy", layout.ContainerMailProxy)
	if err := e.Docker.Stop(ctx, layout.ContainerMailProxy, proxyStopTimeout); err != nil {
		return err
	}
	if err := os.MkdirAll(e.Paths.MailProxyBackupsDir(), 0o700); err != nil {
		return codes.Wrap(codes.BackupFailed, err)
	}
	if _, err := e.ProxyBackups().Create(ctx, rl.ID, j.From.Ref(), j.From.Version, j.From.Digest, ProxyVolume(), e.Clock.Now(), rl.Printf); err != nil {
		return err
	}
	if plan, err := e.ProxyBackups().CheckRestore(ctx, rl.ID, j.From.Ref(), ProxyVolume()); err != nil {
		if codes.Of(err) == codes.DiskFull || errors.Is(err, backup.ErrUnreadableArchive) {
			return err
		}
		rl.Printf("warning: could not check rollback space for mail proxy backup %s: %v", rl.ID, err)
	} else {
		for _, w := range plan.Warnings {
			rl.Printf("warning: %s", w)
		}
	}
	j.BackupID = rl.ID
	e.proxyJournal(j, proxyStepBackup)
	return nil
}

func (e *Engine) startProxy(ctx context.Context, j *state.ProxyJournal, rl *runlog.Log) error {
	e.proxyJournal(j, proxyStepStart)
	return e.runProxy(ctx, j.To, rl)
}

// runProxy creates the container of img and waits until it stays healthy.
func (e *Engine) runProxy(ctx context.Context, img state.Image, rl *runlog.Log) error {
	name := layout.ContainerMailProxy
	if err := e.Docker.Remove(ctx, name); err != nil {
		return codes.Wrap(codes.StartFailed, err)
	}
	if err := e.Docker.Run(ctx, e.ProxySpec(img)); err != nil {
		return err
	}
	rl.Printf("started %s (%s) on 127.0.0.1:%d", name, img.Version, layout.PortMailProxy)
	start := e.Clock.Now()
	var okSince time.Time
	restarts := -1
	for e.Clock.Now().Sub(start) < e.Cfg.ReadyTimeout {
		if c, err := e.Docker.Inspect(ctx, name); err == nil {
			if restarts < 0 {
				restarts = c.RestartCount
			}
			if !c.Exists || c.RestartCount > restarts || (!c.Running && !c.Restarting) {
				return codes.Wrap(codes.NotReady, fmt.Errorf("%s stopped (%s) before it was healthy", name, c.Status))
			}
		}
		now := e.Clock.Now()
		if !e.ProxyHealthy(ctx) {
			okSince = time.Time{}
		} else if okSince.IsZero() {
			okSince = now
		} else if now.Sub(okSince) >= e.Cfg.ReadyStable {
			return nil
		}
		if err := e.Clock.Sleep(ctx, time.Second); err != nil {
			return codes.Wrap(codes.NotReady, err)
		}
	}
	return codes.Wrap(codes.NotReady, fmt.Errorf("%s did not stay healthy within %s", name, e.Cfg.ReadyTimeout))
}

// watchProxy keeps an eye on a new version and completes the run, or goes
// back. A first install is not watched: there is nothing to go back to.
func (e *Engine) watchProxy(ctx context.Context, j *state.ProxyJournal, run control.Run, rl *runlog.Log) control.Run {
	name := layout.ContainerMailProxy
	if j.From != nil {
		e.proxyJournal(j, proxyStepWatch)
		first, err := e.Docker.Inspect(ctx, name)
		if err != nil {
			return e.undoProxy(ctx, j, run, rl, codes.Wrap(codes.DiedAfterSwitch, err), true)
		}
		until := e.Clock.Now().Add(e.Cfg.Watch)
		rl.Printf("watching %s until %s", name, until.UTC().Format(time.RFC3339))
		var badSince time.Time
		for e.Clock.Now().Before(until) {
			if err := e.Clock.Sleep(ctx, 5*time.Second); err != nil {
				return e.undoProxy(ctx, j, run, rl, codes.Wrap(codes.Interrupted, err), false)
			}
			c, err := e.Docker.Inspect(ctx, name)
			if err != nil {
				continue
			}
			if !c.Exists || !c.Running || c.Restarting || c.RestartCount > first.RestartCount {
				return e.undoProxy(ctx, j, run, rl, codes.Wrap(codes.DiedAfterSwitch, fmt.Errorf("%s stopped or restarted (%s)", name, c.Status)), true)
			}
			now := e.Clock.Now()
			if e.ProxyHealthy(ctx) {
				badSince = time.Time{}
			} else if badSince.IsZero() {
				badSince = now
			} else if now.Sub(badSince) >= notReadyLimit {
				return e.undoProxy(ctx, j, run, rl, codes.Wrap(codes.DiedAfterSwitch, fmt.Errorf("%s has not been healthy for %s", name, notReadyLimit)), true)
			}
		}
	}
	return e.completeProxy(ctx, j, run, rl)
}

func (e *Engine) completeProxy(ctx context.Context, j *state.ProxyJournal, run control.Run, rl *runlog.Log) control.Run {
	drop := ""
	r := e.finishProxy(rl, run, control.ResultOK, nil, func(p *state.MailProxy) {
		if p.Previous != nil && p.Previous.Digest != j.To.Digest && (j.From == nil || p.Previous.Digest != j.From.Digest) {
			drop = p.Previous.Ref()
		}
		to := j.To
		p.Current, p.Previous, p.BackupBefore = &to, j.From, j.BackupID
		p.Since = e.Clock.Now().UTC()
		p.Skipped = state.RemoveSkipped(p.Skipped, to.Version)
	})
	if drop != "" {
		if err := e.Docker.RemoveImage(ctx, drop); err == nil {
			rl.Printf("removed the image %s", drop)
		}
	}
	if j.BackupID != "" {
		e.ProxyBackups().Prune(j.BackupID)
	}
	return r
}

// undoProxy goes back to j.From with the data as it was before the update.
// skip keeps the failed version from being tried again.
func (e *Engine) undoProxy(ctx context.Context, j *state.ProxyJournal, run control.Run, rl *runlog.Log, reason error, skip bool) control.Run {
	name := layout.ContainerMailProxy
	rl.Printf("going back: %v", reason)
	if c, err := e.Docker.Inspect(ctx, name); err == nil && c.Exists && c.Labels[docker.LabelDigest] == j.To.Digest {
		e.logTail(ctx, name, rl)
	}
	skipIt := func(p *state.MailProxy) {
		if skip && j.From != nil {
			p.Skipped = state.AddSkipped(p.Skipped, j.To.Version)
		}
	}
	if j.From == nil {
		if err := e.Docker.Remove(ctx, name); err != nil {
			rl.Printf("warning: remove %s: %v", name, err)
		}
		return e.finishProxy(rl, run, control.ResultFailed, reason, skipIt)
	}
	result, why := control.ResultRolledBack, reason
	if j.Step == proxyStepStop || j.Step == proxyStepBackup {
		result = control.ResultFailed
	}
	// The data only needs the backup once the new version may have written it.
	if j.BackupID != "" && (j.Restored != nil || j.Step == proxyStepStart || j.Step == proxyStepWatch) {
		paused, err := e.safeRestoreProxy(ctx, j, &run, rl, brokenStopTimeout, true)
		if paused != nil {
			return *paused
		}
		if err != nil {
			return e.pauseProxyRestore(rl, run, err, proxyPausedNote(err, j.BackupID))
		}
	}
	if err := e.runProxy(ctx, *j.From, rl); err != nil {
		rl.Printf("warning: the previous version is not healthy either: %v", err)
		result, why = control.ResultFailed, err
	}
	return e.finishProxy(rl, run, result, why, skipIt)
}

// safeRestoreProxy executes or recovers the atomic two-phase restore of
// j.BackupID into the mail proxy's volume.
func (e *Engine) safeRestoreProxy(ctx context.Context, j *state.ProxyJournal, run *control.Run, rl *runlog.Log, stopTimeout time.Duration, mustComplete bool) (paused *control.Run, err error) {
	vol := ProxyVolume()
	helperImg := j.From.Ref()
	if j.Restored != nil {
		run.DataRestored = j.Restored
		if j.RestoreDir != "" {
			if err := e.stopWriter(ctx, layout.ContainerMailProxy, stopTimeout, rl); err != nil {
				r := e.pauseProxyRestore(rl, *run, err, proxyPausedDiscardNote(err))
				return &r, err
			}
			if err := e.ProxyBackups().DiscardAll(ctx, vol, helperImg, j.RestoreDir, rl.Printf); err != nil {
				r := e.pauseProxyRestore(rl, *run, err, proxyPausedDiscardNote(err))
				return &r, err
			}
			j.RestoreDir = ""
			_ = e.proxyJournal(j, proxyStepWatch)
		}
		rl.Printf("mail proxy backup %s was already restored before the agent stopped, the data stays", j.Restored.Backup)
		return nil, nil
	}

	if cerr := e.Docker.CleanupHelpers(ctx); cerr != nil {
		rl.Printf("warning: clean up helper containers: %v", cerr)
	}

	switch j.RestorePhase {
	case state.PhaseCommit:
		if err := e.stopWriter(ctx, layout.ContainerMailProxy, stopTimeout, rl); err != nil {
			r := e.pauseProxyRestore(rl, *run, err, proxyPausedDiscardNote(err))
			return &r, err
		}
		if j.RestoreDir != "" {
			if err := e.ProxyBackups().DiscardAll(ctx, vol, helperImg, j.RestoreDir, rl.Printf); err != nil {
				r := e.pauseProxyRestore(rl, *run, err, proxyPausedDiscardNote(err))
				return &r, err
			}
			j.RestoreDir = ""
		}
		if j.Restored == nil {
			until := e.Clock.Now().UTC()
			from := until
			if m, gerr := e.ProxyBackups().Get(j.BackupID); gerr == nil {
				from = m.At
			}
			j.Restored = &control.DataRestored{Backup: j.BackupID, From: from, Until: until}
			run.DataRestored = j.Restored
		}
		_ = e.proxyJournal(j, proxyStepWatch)
		return nil, nil

	case state.PhaseSwap:
		if err := e.stopWriter(ctx, layout.ContainerMailProxy, stopTimeout, rl); err != nil {
			r := e.pauseProxyRestore(rl, *run, err, proxyPausedBetweenNote(err))
			return &r, err
		}
		if j.RestoreDir != "" {
			if !mustComplete {
				if uerr := e.ProxyBackups().UndoAll(ctx, vol, helperImg, j.RestoreDir, rl.Printf); uerr != nil {
					r := e.pauseProxyRestore(rl, *run, uerr, proxyPausedBetweenNote(uerr))
					return &r, uerr
				}
				j.RestoreDir = ""
				j.RestorePhase = ""
				return nil, codes.Wrap(codes.Interrupted, errors.New("the mail proxy restore was interrupted during swap and was undone"))
			}
			m, merr := e.ProxyBackups().Get(j.BackupID)
			if merr == nil {
				if serr := e.ProxyBackups().SwapAll(ctx, m, helperImg, j.RestoreDir, rl.Printf); serr == nil {
					if jerr := e.proxyJournalPhase(j, proxyStepWatch, state.PhaseCommit); jerr != nil {
						if uerr := e.ProxyBackups().UndoAll(ctx, vol, helperImg, j.RestoreDir, rl.Printf); uerr != nil {
							r := e.pauseProxyRestore(rl, *run, jerr, proxyPausedBetweenNote(fmt.Errorf("%v (undo failed: %v)", jerr, uerr)))
							return &r, jerr
						}
						j.RestoreDir = ""
						_ = e.proxyJournal(j, proxyStepWatch)
						r := e.pauseProxyRestore(rl, *run, jerr, proxyPausedNote(jerr, j.BackupID))
						return &r, jerr
					}
					if derr := e.ProxyBackups().DiscardAll(ctx, vol, helperImg, j.RestoreDir, rl.Printf); derr != nil {
						r := e.pauseProxyRestore(rl, *run, derr, proxyPausedDiscardNote(derr))
						return &r, derr
					}
					j.RestoreDir = ""
					j.Restored = &control.DataRestored{Backup: j.BackupID, From: m.At, Until: e.Clock.Now().UTC()}
					run.DataRestored = j.Restored
					_ = e.proxyJournal(j, proxyStepWatch)
					return nil, nil
				}
			}
			if uerr := e.ProxyBackups().UndoAll(ctx, vol, helperImg, j.RestoreDir, rl.Printf); uerr != nil {
				r := e.pauseProxyRestore(rl, *run, uerr, proxyPausedBetweenNote(uerr))
				return &r, uerr
			}
			j.RestoreDir = ""
			_ = e.proxyJournal(j, proxyStepWatch)
		}

	case state.PhaseStage:
		if err := e.stopWriter(ctx, layout.ContainerMailProxy, stopTimeout, rl); err != nil {
			r := e.pauseProxyRestore(rl, *run, err, proxyPausedNote(err, j.BackupID))
			return &r, err
		}
		if j.RestoreDir != "" {
			if derr := e.ProxyBackups().DiscardAll(ctx, vol, helperImg, j.RestoreDir, rl.Printf); derr != nil {
				r := e.pauseProxyRestore(rl, *run, derr, proxyPausedNote(derr, j.BackupID))
				return &r, derr
			}
			j.RestoreDir = ""
		}
		if !mustComplete {
			j.RestorePhase = ""
			return nil, codes.Wrap(codes.Interrupted, errors.New("the mail proxy restore was interrupted while unpacking; temporary files were removed"))
		}
		_ = e.proxyJournal(j, proxyStepWatch)
	}

	// Verify archive, fingerprint and free space before touching the volume.
	if mustComplete {
		if err := e.stopWriter(ctx, layout.ContainerMailProxy, stopTimeout, rl); err != nil {
			r := e.pauseProxyRestore(rl, *run, err, proxyPausedNote(err, j.BackupID))
			return &r, err
		}
	}

	plan, err := e.ProxyBackups().CheckRestore(ctx, j.BackupID, helperImg, vol)
	if err != nil {
		if mustComplete {
			_ = e.proxyJournal(j, proxyStepWatch)
			r := e.pauseProxyRestore(rl, *run, err, proxyPausedNote(err, j.BackupID))
			return &r, err
		}
		return nil, err
	}

	if !mustComplete {
		if err := e.stopWriter(ctx, layout.ContainerMailProxy, stopTimeout, rl); err != nil {
			return nil, err
		}
	}

	j.RestoreDir = docker.NewRestoreDir()
	if jerr := e.proxyJournalPhase(j, proxyStepWatch, state.PhaseStage); jerr != nil {
		j.RestoreDir = ""
		j.RestorePhase = ""
		err := codes.Wrap(codes.RestoreFailed, fmt.Errorf("write mail proxy journal before staging: %w", jerr))
		if mustComplete {
			r := e.pauseProxyRestore(rl, *run, err, proxyPausedNote(err, j.BackupID))
			return &r, err
		}
		return nil, err
	}
	if err := e.ProxyBackups().StageAll(ctx, plan, helperImg, j.RestoreDir, rl.Printf); err != nil {
		j.RestoreDir = ""
		j.RestorePhase = ""
		if mustComplete {
			_ = e.proxyJournal(j, proxyStepWatch)
			r := e.pauseProxyRestore(rl, *run, err, proxyPausedNote(err, j.BackupID))
			return &r, err
		}
		return nil, err
	}

	if jerr := e.proxyJournalPhase(j, proxyStepWatch, state.PhaseSwap); jerr != nil {
		_ = e.ProxyBackups().DiscardAll(ctx, vol, helperImg, j.RestoreDir, rl.Printf)
		j.RestoreDir = ""
		j.RestorePhase = ""
		err := codes.Wrap(codes.RestoreFailed, fmt.Errorf("write mail proxy journal before swap: %w", jerr))
		if mustComplete {
			_ = e.proxyJournal(j, proxyStepWatch)
			r := e.pauseProxyRestore(rl, *run, err, proxyPausedNote(err, j.BackupID))
			return &r, err
		}
		return nil, err
	}
	if err := e.ProxyBackups().SwapAll(ctx, plan.Manifest, helperImg, j.RestoreDir, rl.Printf); err != nil {
		if uerr := e.ProxyBackups().UndoAll(ctx, vol, helperImg, j.RestoreDir, rl.Printf); uerr != nil {
			r := e.pauseProxyRestore(rl, *run, err, proxyPausedBetweenNote(fmt.Errorf("%v (undo failed: %v)", err, uerr)))
			return &r, err
		}
		j.RestoreDir = ""
		j.RestorePhase = ""
		if mustComplete {
			_ = e.proxyJournal(j, proxyStepWatch)
			r := e.pauseProxyRestore(rl, *run, err, proxyPausedNote(err, j.BackupID))
			return &r, err
		}
		return nil, err
	}

	if jerr := e.proxyJournalPhase(j, proxyStepWatch, state.PhaseCommit); jerr != nil {
		if uerr := e.ProxyBackups().UndoAll(ctx, vol, helperImg, j.RestoreDir, rl.Printf); uerr != nil {
			r := e.pauseProxyRestore(rl, *run, jerr, proxyPausedBetweenNote(fmt.Errorf("%v (undo failed: %v)", jerr, uerr)))
			return &r, jerr
		}
		j.RestoreDir = ""
		j.RestorePhase = ""
		err := codes.Wrap(codes.RestoreFailed, fmt.Errorf("write mail proxy commit marker: %w", jerr))
		if mustComplete {
			_ = e.proxyJournal(j, proxyStepWatch)
			r := e.pauseProxyRestore(rl, *run, err, proxyPausedNote(err, j.BackupID))
			return &r, err
		}
		return nil, err
	}

	if derr := e.ProxyBackups().DiscardAll(ctx, vol, helperImg, j.RestoreDir, rl.Printf); derr != nil {
		r := e.pauseProxyRestore(rl, *run, derr, proxyPausedDiscardNote(derr))
		return &r, derr
	}
	j.RestoreDir = ""
	j.Restored = &control.DataRestored{Backup: j.BackupID, From: plan.Manifest.At, Until: e.Clock.Now().UTC()}
	run.DataRestored = j.Restored
	_ = e.proxyJournal(j, proxyStepWatch)
	rl.Printf("the mail proxy's data is back as it was at %s; sign-ins, signatures and settings saved since then are lost", plan.Manifest.At.Format(time.RFC3339))
	return nil, nil
}

// RollbackProxy goes back to the previous version. The data stays, which an
// older proxy reads; with restoreData it goes back too, to the backup from
// before the current version was installed.
func (e *Engine) RollbackProxy(ctx context.Context, restoreData bool, rl *runlog.Log) control.Run {
	p := e.proxyState()
	run := control.Run{ID: rl.ID, Action: RunProxyRollback, From: proxyVersion(p.Current), To: proxyVersion(p.Previous), StartedAt: e.Clock.Now().UTC()}
	switch {
	case p.Current == nil:
		return e.finishProxy(rl, run, control.ResultFailed, codes.Wrap(codes.NotInstalled, errors.New("the mail proxy is not installed")), nil)
	case p.Previous == nil:
		return e.finishProxy(rl, run, control.ResultFailed, codes.Wrap(codes.NoPrevious, errors.New("there is no previous version of the mail proxy")), nil)
	case restoreData && p.BackupBefore == "":
		return e.finishProxy(rl, run, control.ResultFailed, codes.Wrap(codes.NoBackup, errors.New("no backup was taken before the current version")), nil)
	}
	backupID := ""
	if restoreData {
		if _, err := e.ProxyBackups().Get(p.BackupBefore); err != nil {
			run.Note = fmt.Sprintf("%v; the mail proxy data was not changed and the mail proxy kept running", err)
			return e.finishProxy(rl, run, control.ResultFailed, err, nil)
		}
		backupID = p.BackupBefore
	}
	if err := e.Docker.Pull(ctx, p.Previous.Ref()); err != nil {
		rl.Printf("pull %s: %v (using the local copy)", p.Previous.Ref(), err)
	}
	// The same way back as from a failed update, so a stopped agent finishes it.
	j := &state.ProxyJournal{RunID: rl.ID, StartedAt: run.StartedAt, From: p.Previous, To: *p.Current, BackupID: backupID, Rollback: true}
	e.proxyJournal(j, proxyStepWatch)
	return e.finishProxyRollback(ctx, j, run, rl)
}

func (e *Engine) finishProxyRollback(ctx context.Context, j *state.ProxyJournal, run control.Run, rl *runlog.Log) control.Run {
	name := layout.ContainerMailProxy
	if j.BackupID != "" {
		paused, err := e.safeRestoreProxy(ctx, j, &run, rl, proxyStopTimeout, false)
		if paused != nil {
			return *paused
		}
		if err != nil {
			c, ierr := e.Docker.Inspect(ctx, name)
			keptRunning := j.Step == proxyStepWatch && j.RestorePhase == "" && ierr == nil && c.Running
			if !keptRunning {
				if err2 := e.Docker.Start(ctx, name); err2 != nil {
					rl.Printf("warning: start %s: %v", name, err2)
				}
				run.Note = fmt.Sprintf("%s; the mail proxy data was not changed and the mail proxy is running again with it", plainReason(err))
			} else {
				run.Note = fmt.Sprintf("%s; the mail proxy data was not changed and the mail proxy kept running", plainReason(err))
			}
			return e.finishProxy(rl, run, control.ResultFailed, err, nil)
		}
	} else {
		if err := e.Docker.Stop(ctx, name, proxyStopTimeout); err != nil {
			rl.Printf("warning: stop %s: %v", name, err)
		}
	}
	if err := e.runProxy(ctx, *j.From, rl); err != nil {
		e.logTail(ctx, name, rl)
		rl.Printf("%s does not stay healthy, starting %s again", j.From.Version, j.To.Version)
		if err2 := e.runProxy(ctx, j.To, rl); err2 != nil {
			rl.Printf("warning: %s is not healthy either: %v", j.To.Version, err2)
		}
		return e.finishProxy(rl, run, control.ResultFailed, err, nil)
	}
	return e.finishProxy(rl, run, control.ResultOK, nil, func(p *state.MailProxy) {
		from := *j.From
		p.Current, p.Previous, p.BackupBefore = &from, nil, ""
		p.Since = e.Clock.Now().UTC()
		p.Skipped = state.AddSkipped(p.Skipped, j.To.Version)
	})
}

// RestartProxy creates the container again, with the current env file.
func (e *Engine) RestartProxy(ctx context.Context, rl *runlog.Log) control.Run {
	p := e.proxyState()
	run := control.Run{ID: rl.ID, Action: RunProxyRestart, From: proxyVersion(p.Current), To: proxyVersion(p.Current), StartedAt: e.Clock.Now().UTC()}
	if p.Current == nil {
		return e.finishProxy(rl, run, control.ResultFailed, codes.Wrap(codes.NotInstalled, errors.New("the mail proxy is not installed")), nil)
	}
	if err := e.Docker.Stop(ctx, layout.ContainerMailProxy, proxyStopTimeout); err != nil {
		rl.Printf("warning: stop %s: %v", layout.ContainerMailProxy, err)
	}
	if err := e.runProxy(ctx, *p.Current, rl); err != nil {
		e.logTail(ctx, layout.ContainerMailProxy, rl)
		return e.finishProxy(rl, run, control.ResultFailed, err, nil)
	}
	return e.finishProxy(rl, run, control.ResultOK, nil, nil)
}

// RecoverProxy finishes or undoes the mail proxy run a journal describes,
// at agent start.
func (e *Engine) RecoverProxy(ctx context.Context, rl *runlog.Log) *control.Run {
	j := e.proxyState().Journal
	if j == nil {
		return nil
	}
	run := control.Run{ID: j.RunID, Action: RunProxyUpdate, From: proxyVersion(j.From), To: j.To.Version, StartedAt: j.StartedAt}
	if j.From == nil {
		run.Action = RunProxyInstall
	}
	interrupted := codes.Wrap(codes.Interrupted, fmt.Errorf("the agent stopped at step %s", j.StepLabel()))
	rl.Printf("the agent stopped during this mail proxy run at step %q, recovering", j.StepLabel())
	var r control.Run
	switch {
	case j.Rollback:
		run.Action, run.From, run.To = RunProxyRollback, j.To.Version, proxyVersion(j.From)
		r = e.finishProxyRollback(ctx, j, run, rl)
	case j.Step == proxyStepPull:
		r = e.finishProxy(rl, run, control.ResultFailed, interrupted, nil)
	default:
		r = e.undoProxy(ctx, j, run, rl, interrupted, false)
	}
	return &r
}

// ReconcileProxy puts the proxy's container back when it is gone, stopped or
// of another image.
func (e *Engine) ReconcileProxy(ctx context.Context, logf func(string, ...any)) {
	p := e.proxyState()
	if e.Install == nil || !e.Install.MailProxy || p.Current == nil || p.Journal != nil {
		return
	}
	name := layout.ContainerMailProxy
	c, err := e.Docker.Inspect(ctx, name)
	switch {
	case err != nil:
		logf("reconcile: %v", err)
	case !c.Exists || c.Labels[docker.LabelDigest] != p.Current.Digest:
		if err := e.Docker.Remove(ctx, name); err != nil {
			logf("reconcile: %v", err)
			return
		}
		if err := e.Docker.Run(ctx, e.ProxySpec(*p.Current)); err != nil {
			logf("reconcile: start %s: %v", name, err)
			return
		}
		logf("created %s (%s) again", name, p.Current.Version)
	case !c.Running && !c.Restarting:
		if err := e.Docker.Start(ctx, name); err != nil {
			logf("reconcile: start %s: %v", name, err)
			return
		}
		logf("started %s again", name)
	}
}

// webmailProxyParts adds what the webmail needs to use the mail proxy.
func (e *Engine) webmailProxyParts(spec *docker.RunSpec) {
	if !e.Install.MailProxy {
		return
	}
	spec.Network = layout.MailProxyNetwork
	spec.Env = append(spec.Env,
		"LEGACY_PROXY_URL=http://"+layout.MailProxyHost+":8080",
		"LEGACY_PROXY_TOKEN_FILE="+layout.MailProxyTokenDir+"/token")
	spec.Mounts = append(spec.Mounts, docker.Mount{Source: filepath.Clean(e.Paths.MailProxyTokenHostDir()), Target: layout.MailProxyTokenDir, ReadOnly: true})
}

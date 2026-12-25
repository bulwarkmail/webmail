package agent

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/engine"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/runlog"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/semver"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/state"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/strictjson"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/verify"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/versionsrv"
)

// Marker is /var/lib/bulwark/self-update.json while a new agent binary is
// on probation. The guard (the previous binary, started by a systemd
// timer two minutes after the switch) removes it once the new agent wrote
// a heartbeat, or puts the previous binary back.
type Marker struct {
	Schema int       `json:"schema"`
	RunID  string    `json:"runId"`
	From   string    `json:"from"`
	To     string    `json:"to"`
	At     time.Time `json:"at"`
}

// GuardDelay is how long a new agent has to write its first heartbeat.
const GuardDelay = 2 * time.Minute

func readMarker(p layout.Paths) (*Marker, error) {
	b, err := layout.ReadRootFile(p.SelfUpdateFile(), 4096)
	if err != nil {
		return nil, err
	}
	var m Marker
	if err := strictjson.Unmarshal(b, &m); err != nil {
		return nil, err
	}
	return &m, nil
}

// devBuild reports whether v is a development build, which never updates
// itself.
func devBuild(v string) bool {
	return !semver.Valid(v) || strings.Contains(v, "-dev")
}

func (a *Agent) maybeSelfUpdate(resp *versionsrv.Response) {
	if a.SelfUpdater == nil || devBuild(a.Version) || resp.AgentVersion == "" || !semver.Less(a.Version, resp.AgentVersion) {
		return
	}
	for _, s := range a.State.Get().SkippedAgent {
		if s == resp.AgentVersion {
			return
		}
	}
	if _, err := os.Stat(a.Paths.SelfUpdateFile()); err == nil {
		return
	}
	if a.enqueue(&job{action: "self-update", auto: true, version: resp.AgentVersion}) {
		a.logf("agent %s is available, updating from %s", resp.AgentVersion, a.Version)
	}
}

func (a *Agent) selfUpdate(ctx context.Context, id, version string, rl *runlog.Log) control.Run {
	now := a.now().UTC()
	run := control.Run{ID: id, Action: control.RunSelfUpdate, From: a.Version, To: version, StartedAt: now}
	rl.Printf("update the agent from %s to %s", a.Version, version)
	err := a.SelfUpdater.Update(ctx, id, version, rl)
	if err == nil {
		// The new agent records the result when it starts; the guard
		// records a failure.
		run.Result = control.ResultOK
		return run
	}
	c := codes.Of(err)
	run.Result, run.Reason, run.FinishedAt = control.ResultFailed, &c, a.now().UTC()
	rl.Printf("failed: %v", err)
	a.State.Update(func(s *state.State) {
		if c == codes.AttestationFailed || c == codes.SelfCheckFailed {
			s.SkippedAgent = state.AddSkipped(s.SkippedAgent, version)
		}
		r := run
		s.Last = &r
	})
	engine.AppendHistoryTo(a.Paths, run)
	return run
}

// selfUpdateArrived records a finished self-update when this agent is the
// new binary.
func (a *Agent) selfUpdateArrived() {
	m, err := readMarker(a.Paths)
	if err != nil || m.To != a.Version {
		return
	}
	st := a.State.Get()
	if st.Last == nil || st.Last.ID != m.RunID {
		run := control.Run{ID: m.RunID, Action: control.RunSelfUpdate, From: m.From, To: m.To,
			Result: control.ResultOK, StartedAt: m.At, FinishedAt: a.now().UTC()}
		a.State.Update(func(s *state.State) { r := run; s.Last = &r })
		engine.AppendHistoryTo(a.Paths, run)
		a.logf("now running agent %s (was %s)", m.To, m.From)
	}
	// Without systemd nothing runs the guard; don't block later updates.
	if a.now().Sub(m.At) > 3*GuardDelay {
		os.Remove(a.Paths.SelfUpdateFile())
	}
}

// BinaryUpdater downloads, verifies and installs a new agent binary.
type BinaryUpdater struct {
	Paths    layout.Paths
	Cfg      layout.Config
	Verifier *verify.Verifier
	HTTP     *http.Client
	Arch     string
	From     string
	Now      func() time.Time
	// Systemctl runs systemctl with the given arguments.
	Systemctl func(args ...string) error
}

const (
	maxBinary = 128 << 20
	maxBundle = 1 << 20
)

// DownloadClient follows redirects only to HTTPS (GitHub sends release
// assets from another host).
func DownloadClient() *http.Client {
	return &http.Client{
		Timeout: 10 * time.Minute,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if req.URL.Scheme != "https" {
				return errors.New("redirect to a non-HTTPS URL")
			}
			if len(via) > 5 {
				return errors.New("too many redirects")
			}
			return nil
		},
	}
}

func (u *BinaryUpdater) download(ctx context.Context, url string, w io.Writer, max int64) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	resp, err := u.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("%s: HTTP %d", url, resp.StatusCode)
	}
	n, err := io.Copy(w, io.LimitReader(resp.Body, max+1))
	if err != nil {
		return err
	}
	if n > max {
		return fmt.Errorf("%s is larger than %d bytes", url, max)
	}
	return nil
}

// Update replaces the binary with release version's and restarts the agent.
func (u *BinaryUpdater) Update(ctx context.Context, runID, version string, rl *runlog.Log) error {
	if !semver.Valid(version) {
		return codes.Wrap(codes.DownloadFailed, fmt.Errorf("version %q", version))
	}
	asset := "bulwark-linux-" + u.Arch
	base := strings.TrimSuffix(u.Cfg.ReleaseDownload, "/") + "/" + version + "/"
	if !strings.HasPrefix(base, "https://") {
		return codes.Wrap(codes.DownloadFailed, errors.New("release downloads must use https"))
	}
	if err := os.MkdirAll(u.Paths.DownloadDir(), 0o700); err != nil {
		return codes.Wrap(codes.DownloadFailed, err)
	}
	newBin := filepath.Join(u.Paths.DownloadDir(), asset+"-"+version)
	os.Remove(newBin)
	f, err := os.OpenFile(newBin, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o700)
	if err != nil {
		return codes.Wrap(codes.DownloadFailed, err)
	}
	h := sha256.New()
	err = u.download(ctx, base+asset, io.MultiWriter(f, h), maxBinary)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	defer os.Remove(newBin)
	if err != nil {
		return codes.Wrap(codes.DownloadFailed, err)
	}
	var bundle strings.Builder
	if err := u.download(ctx, base+asset+".sigstore.json", &bundle, maxBundle); err != nil {
		return codes.Wrap(codes.DownloadFailed, err)
	}
	rl.Printf("downloaded %s %s", asset, version)
	id := verify.Identity{Repository: u.Cfg.Repository, Workflow: u.Cfg.AgentWorkflow, Refs: verify.StableRefs(version)}
	if len(u.Cfg.AgentRefs) > 0 {
		id.Refs = u.Cfg.AgentRefs
	}
	if err := u.Verifier.VerifyBlob([]byte(bundle.String()), h.Sum(nil), id); err != nil {
		return err
	}
	rl.Printf("build provenance verified: %s, %s, %s", id.Repository, id.Workflow, strings.Join(id.Refs, " or "))

	cctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	out, err := exec.CommandContext(cctx, newBin, "--root", u.Paths.Root, "selfcheck").CombinedOutput()
	if err != nil {
		return codes.Wrap(codes.SelfCheckFailed, fmt.Errorf("%v: %s", err, strings.TrimSpace(string(out))))
	}
	vout, err := exec.CommandContext(cctx, newBin, "version", "--json").Output()
	if got := reportedVersion(vout); err != nil || got != version {
		return codes.Wrap(codes.SelfCheckFailed, fmt.Errorf("the new binary reports version %q", got))
	}
	rl.Printf("the new agent passed its self-check")

	m := Marker{Schema: 1, RunID: runID, From: u.From, To: version, At: u.Now().UTC()}
	if err := control.WriteJSON(u.Paths.SelfUpdateFile(), m, 0o600); err != nil {
		return codes.Wrap(codes.Internal, err)
	}
	if err := copyFile(u.Paths.Binary(), u.Paths.PreviousBinary()); err != nil {
		os.Remove(u.Paths.SelfUpdateFile())
		return codes.Wrap(codes.Internal, fmt.Errorf("keep the old binary: %w", err))
	}
	if err := u.Systemctl("start", "bulwark-agent-guard.timer"); err != nil {
		os.Remove(u.Paths.SelfUpdateFile())
		return codes.Wrap(codes.Internal, fmt.Errorf("start the guard: %w", err))
	}
	if err := copyFile(newBin, u.Paths.Binary()); err != nil {
		u.Systemctl("stop", "bulwark-agent-guard.timer")
		os.Remove(u.Paths.SelfUpdateFile())
		return codes.Wrap(codes.Internal, fmt.Errorf("install the new binary: %w", err))
	}
	rl.Printf("installed agent %s, restarting", version)
	return u.Systemctl("--no-block", "restart", "bulwark-agent.service")
}

// reportedVersion reads the version from `bulwark version --json`:
// {"ok": true, "data": {"version": "1.24.0"}}.
func reportedVersion(out []byte) string {
	var v struct {
		Data struct {
			Version string `json:"version"`
		} `json:"data"`
	}
	if json.Unmarshal(out, &v) != nil {
		return ""
	}
	return v.Data.Version
}

// copyFile copies src over dst atomically, mode 0755.
func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp, err := os.CreateTemp(filepath.Dir(dst), ".bulwark-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := io.Copy(tmp, in); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Chmod(0o755); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), dst)
}

// Guard runs from the previous binary two minutes after a self-update. It
// keeps the new agent when it wrote a heartbeat since the switch, and
// otherwise puts the previous binary back and skips the new version.
func Guard(p layout.Paths, now time.Time, systemctl func(args ...string) error) (string, error) {
	m, err := readMarker(p)
	if errors.Is(err, os.ErrNotExist) {
		return "no self-update in progress", nil
	}
	if err != nil {
		return "", err
	}
	var hb control.Heartbeat
	if b, err := os.ReadFile(filepath.Join(p.OutDir(), "heartbeat.json")); err == nil {
		json.Unmarshal(b, &hb)
	}
	if hb.AgentVersion == m.To && hb.At.After(m.At) {
		os.Remove(p.SelfUpdateFile())
		return fmt.Sprintf("agent %s is up", m.To), nil
	}
	systemctl("stop", "bulwark-agent.service")
	if err := copyFile(p.PreviousBinary(), p.Binary()); err != nil {
		return "", fmt.Errorf("put back %s: %w", p.PreviousBinary(), err)
	}
	st, err := state.Open(p.StateFile())
	if err == nil {
		c := codes.HeartbeatMissing
		run := control.Run{ID: m.RunID, Action: control.RunSelfUpdate, From: m.From, To: m.To,
			Result: control.ResultFailed, Reason: &c, StartedAt: m.At, FinishedAt: now.UTC()}
		st.Update(func(s *state.State) {
			s.SkippedAgent = state.AddSkipped(s.SkippedAgent, m.To)
			s.Last = &run
		})
		engine.AppendHistoryTo(p, run)
	}
	os.Remove(p.SelfUpdateFile())
	if err := systemctl("start", "bulwark-agent.service"); err != nil {
		return "", err
	}
	return fmt.Sprintf("agent %s wrote no heartbeat, back to %s", m.To, m.From), nil
}

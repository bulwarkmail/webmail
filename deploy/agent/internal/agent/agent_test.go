package agent

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/api"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/backup"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/docker"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/engine"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/runlog"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/settings"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/state"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/versionsrv"
)

type clock struct{ t time.Time }

func (c *clock) Now() time.Time { return c.t }
func (c *clock) Sleep(ctx context.Context, d time.Duration) error {
	c.t = c.t.Add(d)
	return nil
}

func newAgent(t *testing.T) (*Agent, *clock) {
	t.Helper()
	old := control.Owners
	control.Owners = append([]uint32{uint32(os.Getuid())}, old...)
	t.Cleanup(func() { control.Owners = old })
	p := layout.Paths{Root: t.TempDir()}
	for _, d := range []string{p.EtcDir(), p.LibDir(), p.InDir(), p.OutDir(), p.BackupsDir(), p.LogDir()} {
		os.MkdirAll(d, 0o755)
	}
	st, err := state.Open(p.StateFile())
	if err != nil {
		t.Fatal(err)
	}
	c := &clock{t: time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)}
	s := settings.Default()
	s.Timezone = "UTC"
	s.OSUpdates = false
	a := &Agent{
		Paths: p, Cfg: layout.Production(), Version: "1.24.0", State: st, Clock: c,
		Engine:   &engine.Engine{Paths: p, Backups: &backup.Store{Dir: p.BackupsDir()}},
		settings: s, jobs: make(chan *job, 4), phase: control.StateIdle,
	}
	st.Update(func(s *state.State) {
		s.Current = &state.Deployment{Image: state.Image{Channel: "stable", Repo: layout.StableImage, Version: "1.24.0", Digest: "sha256:aa"}, Slot: "a"}
	})
	return a, c
}

func (a *Agent) drain() *job {
	select {
	case j := <-a.jobs:
		a.queued--
		return j
	default:
		return nil
	}
}

func request(t *testing.T, a *Agent, seq int, at time.Time, action string) {
	t.Helper()
	body := fmt.Sprintf(`{"schema":1,"seq":%d,"at":%q,"action":%q}`, seq, at.UTC().Format(time.RFC3339), action)
	if err := os.WriteFile(filepath.Join(a.Paths.InDir(), control.RequestName), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func reqErr(a *Agent) codes.Code {
	if a.requestErr == nil {
		return ""
	}
	return *a.requestErr
}

func TestRequestRunsOnce(t *testing.T) {
	a, c := newAgent(t)
	request(t, a, 1, c.t, "restart")
	a.PollControl(context.Background())
	if j := a.drain(); j == nil || j.action != "restart" {
		t.Fatalf("request not accepted: %v", reqErr(a))
	}
	// The file stays; the same seq must not run again.
	a.PollControl(context.Background())
	if j := a.drain(); j != nil {
		t.Fatalf("replayed request ran again")
	}
	request(t, a, 1, c.t, "rollback")
	a.PollControl(context.Background())
	if a.drain() != nil || a.State.Get().RequestSeq != 1 {
		t.Fatalf("an old seq with other content ran")
	}
}

func TestRequestStale(t *testing.T) {
	a, c := newAgent(t)
	request(t, a, 1, c.t.Add(-11*time.Minute), "update")
	a.PollControl(context.Background())
	if a.drain() != nil || reqErr(a) != codes.StaleRequest {
		t.Fatalf("stale request: %v", reqErr(a))
	}
	request(t, a, 2, c.t.Add(3*time.Minute), "update")
	a.PollControl(context.Background())
	if a.drain() != nil || reqErr(a) != codes.StaleRequest {
		t.Fatalf("future request: %v", reqErr(a))
	}
}

func TestRequestInvalidChangesNothing(t *testing.T) {
	a, c := newAgent(t)
	body := fmt.Sprintf(`{"schema":1,"seq":9,"at":%q,"action":"update","image":"evil"}`, c.t.Format(time.RFC3339))
	os.WriteFile(filepath.Join(a.Paths.InDir(), control.RequestName), []byte(body), 0o600)
	a.PollControl(context.Background())
	if a.drain() != nil || reqErr(a) != codes.InvalidFile || a.State.Get().RequestSeq != 0 {
		t.Fatalf("invalid request: %v seq %d", reqErr(a), a.State.Get().RequestSeq)
	}
}

func TestRequestRateLimit(t *testing.T) {
	a, c := newAgent(t)
	for i := 1; i <= 7; i++ {
		c.t = c.t.Add(time.Minute)
		request(t, a, i, c.t, "restart")
		a.PollControl(context.Background())
		j := a.drain()
		if i <= maxPerHour && j == nil {
			t.Fatalf("request %d refused: %v", i, reqErr(a))
		}
		if i > maxPerHour && (j != nil || reqErr(a) != codes.RateLimited) {
			t.Fatalf("request %d not rate-limited", i)
		}
	}
	c.t = c.t.Add(time.Hour)
	request(t, a, 8, c.t, "restart")
	a.PollControl(context.Background())
	if a.drain() == nil {
		t.Fatalf("still limited an hour later: %v", reqErr(a))
	}
}

// While state.json can't be written, a request is refused once: it neither
// runs nor comes back on the next poll, and the console sees it was decided.
func TestRequestNeedsItsSeqOnDisk(t *testing.T) {
	a, c := newAgent(t)
	path := a.State.Path
	a.State.Path = filepath.Join(a.Paths.LibDir(), "missing", "state.json")
	request(t, a, 1, c.t, "reboot")
	for i := 0; i < 5; i++ {
		a.PollControl(context.Background())
		if j := a.drain(); j != nil {
			t.Fatalf("poll %d: %s runs without its seq on disk", i, j.action)
		}
	}
	if st := a.Status(); st.RequestSeq != 1 || reqErr(a) != codes.Internal {
		t.Fatalf("seq %d, error %q", st.RequestSeq, reqErr(a))
	}
	// Room on the disk again: the refused request stays refused, the next runs.
	a.State.Path = path
	a.PollControl(context.Background())
	if a.drain() != nil {
		t.Fatalf("a refused request ran later")
	}
	request(t, a, 2, c.t, "restart")
	a.PollControl(context.Background())
	if a.drain() == nil || reqErr(a) != "" {
		t.Fatalf("the next request was refused: %v", reqErr(a))
	}
}

func TestRequestBusy(t *testing.T) {
	a, c := newAgent(t)
	a.busy = true
	request(t, a, 1, c.t, "update")
	a.PollControl(context.Background())
	if a.drain() != nil || reqErr(a) != codes.Busy {
		t.Fatalf("busy: %v", reqErr(a))
	}
}

func TestConsoleSettings(t *testing.T) {
	a, _ := newAgent(t)
	write := func(seq int, zone string) {
		body := fmt.Sprintf(`{"schema":1,"seq":%d,"channel":"beta","window":{"start":"01:00","end":"02:00"},"timezone":%q,"securityImmediately":false,"osUpdates":false,"osReboot":false}`, seq, zone)
		os.WriteFile(filepath.Join(a.Paths.InDir(), control.SettingsName), []byte(body), 0o600)
	}
	write(3, "Europe/Berlin")
	a.PollControl(context.Background())
	if s := a.Settings(); s.Channel != "beta" || s.Timezone != "Europe/Berlin" || a.State.Get().SettingsSeq != 3 {
		t.Fatalf("not applied: %+v", s)
	}
	if s, err := LoadSettings(a.Paths); err != nil || s.Channel != "beta" {
		t.Fatalf("not saved: %v %+v", err, s)
	}
	// A CLI change after that wins until the console writes a newer seq.
	cli := a.Settings()
	cli.Channel = "stable"
	a.ApplySettings(cli, nil)
	a.PollControl(context.Background())
	if a.Settings().Channel != "stable" {
		t.Fatalf("an old console file overrode the CLI")
	}
	write(4, "Nowhere/City")
	a.PollControl(context.Background())
	if a.Settings().Timezone != "Europe/Berlin" || a.settingsErr == nil || *a.settingsErr != codes.InvalidValue {
		t.Fatalf("bad zone applied or not reported: %+v %v", a.Settings(), a.settingsErr)
	}
}

func cand(v, sev string, after time.Time) versionsrv.Candidate {
	return versionsrv.Candidate{Version: v, Severity: sev, AutoInstallAfter: after, ReleasedAt: after}
}

// hangingVS is a version server that answers only once it is let go.
type hangingVS struct{ asked, release chan struct{} }

func (v hangingVS) Fetch(ctx context.Context, channel, current, commit string) (*versionsrv.Response, error) {
	v.asked <- struct{}{}
	<-v.release
	return &versionsrv.Response{Channel: channel}, nil
}

func TestOneCheckWaitsForAHangingOne(t *testing.T) {
	a, c := newAgent(t)
	vs := hangingVS{asked: make(chan struct{}), release: make(chan struct{})}
	a.VS = vs
	a.nextCheck = c.t
	ctx := context.Background()
	a.Tick(ctx)
	<-vs.asked

	s := a.Settings()
	s.Channel = settings.ChannelBeta
	if err := a.ApplySettings(s, nil); err != nil {
		t.Fatal(err)
	}
	before := runtime.NumGoroutine()
	for range 5 {
		a.Tick(ctx)
	}
	if n := runtime.NumGoroutine(); n > before {
		t.Fatalf("%d more checks wait for the hanging one", n-before)
	}
	// The check is over once it lets go of the lock.
	over := func() {
		vs.release <- struct{}{}
		a.checkMu.Lock()
		a.checkMu.Unlock()
	}
	over()
	a.Tick(ctx)
	<-vs.asked
	over()
	if r := a.response(); r == nil || r.Channel != settings.ChannelBeta {
		t.Fatalf("the check after it did not ask about the new channel: %+v", r)
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if !a.nextCheck.After(c.t) {
		t.Fatal("a third check is due")
	}
}

func TestPlanWindowAndSecurity(t *testing.T) {
	a, c := newAgent(t)
	a.settings.Window = settings.Window{Start: "03:00", End: "05:00"}
	past := c.t.Add(-time.Hour)
	a.resp = &versionsrv.Response{Channel: "stable", AgentVersion: "1.24.0",
		Candidates: []versionsrv.Candidate{cand("1.24.1", "normal", past)}}

	a.Plan(context.Background()) // 12:00, outside the window
	if a.drain() != nil {
		t.Fatalf("a normal update started outside the window")
	}
	st := a.Status()
	if st.NextRun == nil || !st.NextRun.Equal(time.Date(2026, 12, 22, 3, 0, 0, 0, time.UTC)) {
		t.Fatalf("nextRun %v", st.NextRun)
	}

	a.resp.Candidates[0].Severity = "security"
	a.Plan(context.Background())
	if j := a.drain(); j == nil || j.target.Image.Version != "1.24.1" {
		t.Fatalf("a security update waits for the window")
	}

	a.settings.SecurityImmediately = false
	a.Plan(context.Background())
	if a.drain() != nil {
		t.Fatalf("security update outside the window with securityImmediately off")
	}

	c.t = time.Date(2026, 12, 22, 3, 30, 0, 0, time.UTC)
	a.Plan(context.Background())
	if a.drain() == nil {
		t.Fatalf("no update inside the window")
	}

	a.settings.Channel = "off"
	a.Plan(context.Background())
	if a.drain() != nil {
		t.Fatalf("channel off installed automatically")
	}
}

// An update that failed for a reason that may pass (no connection, a full
// disk) is tried again after ten minutes, not on every tick.
func TestPlanWaitsAfterAFailedUpdate(t *testing.T) {
	a, c := newAgent(t)
	a.settings.Window = settings.Window{Start: "03:00", End: "05:00"}
	c.t = time.Date(2026, 12, 22, 3, 30, 0, 0, time.UTC)
	a.resp = &versionsrv.Response{Channel: "stable", Candidates: []versionsrv.Candidate{cand("1.24.1", "normal", c.t.Add(-time.Hour))}}
	reason := codes.PullFailed
	a.State.Update(func(s *state.State) {
		s.Last = &control.Run{Action: control.RunUpdate, Result: control.ResultFailed, Reason: &reason, FinishedAt: c.t}
	})
	c.t = c.t.Add(2 * time.Second)
	a.Plan(context.Background())
	if a.drain() != nil {
		t.Fatalf("a failed update started again at once")
	}
	retry := time.Date(2026, 12, 22, 3, 40, 0, 0, time.UTC)
	if at := a.Status().Available.AutoInstallAt; at == nil || !at.Equal(retry) {
		t.Fatalf("autoInstallAt %v, want %s", at, retry)
	}
	c.t = retry
	a.Plan(context.Background())
	if a.drain() == nil {
		t.Fatalf("not tried again after ten minutes")
	}
}

func TestFirstInstallTimeInStatus(t *testing.T) {
	a, c := newAgent(t)
	a.State.Update(func(s *state.State) { s.Current = nil })
	a.settings.Window = settings.Window{Start: "03:00", End: "05:00"}
	a.resp = &versionsrv.Response{Channel: "stable", AgentVersion: "1.24.0",
		Candidates: []versionsrv.Candidate{cand("1.24.0", "normal", c.t.Add(time.Hour))}}

	// 12:00, outside the window and before autoInstallAfter: the first
	// install runs anyway, and the status says so.
	if at := a.Status().Available.AutoInstallAt; at == nil || !at.Equal(c.t) {
		t.Fatalf("autoInstallAt %v before the first install, want now (%s)", at, c.t)
	}
	a.Plan(context.Background())
	if j := a.drain(); j == nil || j.target.Image.Version != "1.24.0" {
		t.Fatalf("the first install did not start")
	}

	// A failed first install is tried again 10 minutes later.
	reason := codes.NotReady
	a.State.Update(func(s *state.State) {
		s.Last = &control.Run{Action: control.RunUpdate, Result: control.ResultFailed, Reason: &reason, FinishedAt: c.t}
	})
	c.t = c.t.Add(time.Minute)
	retry := c.t.Add(9 * time.Minute)
	if at := a.Status().Available.AutoInstallAt; at == nil || !at.Equal(retry) {
		t.Fatalf("autoInstallAt %v after a failed first install, want %s", at, retry)
	}
	a.Plan(context.Background())
	if a.drain() != nil {
		t.Fatalf("the first install was retried at once")
	}
	c.t = retry
	a.Plan(context.Background())
	if a.drain() == nil {
		t.Fatalf("the first install was not retried after 10 minutes")
	}
}

func TestPlanRebootAfterUpdates(t *testing.T) {
	a, c := newAgent(t)
	a.settings.Window = settings.Window{Start: "03:00", End: "05:00"}
	a.settings.OSReboot = true
	os.MkdirAll(filepath.Dir(a.Paths.RebootRequired()), 0o755)
	os.WriteFile(a.Paths.RebootRequired(), nil, 0o644)
	c.t = time.Date(2026, 12, 22, 3, 30, 0, 0, time.UTC)
	a.resp = &versionsrv.Response{Channel: "stable", AgentVersion: "1.24.0",
		Candidates: []versionsrv.Candidate{cand("1.24.1", "normal", c.t.Add(-time.Hour))}}
	a.Plan(context.Background())
	if j := a.drain(); j == nil || j.action != "update" {
		t.Fatalf("the update goes before the reboot")
	}
	a.resp.Candidates = nil
	a.Plan(context.Background())
	if j := a.drain(); j == nil || j.action != "os-reboot" {
		t.Fatalf("no reboot in the window")
	}
	a.Plan(context.Background())
	if a.drain() != nil {
		t.Fatalf("reboot retried right away")
	}
}

// status.firstBoot says what a machine image's first boot could not do,
// until a version check after it succeeded.
func TestFirstBootNote(t *testing.T) {
	p := layout.Paths{Root: t.TempDir()}
	if n := firstBootNote(p, time.Time{}); n != nil {
		t.Fatalf("no first boot: %+v", n)
	}
	os.MkdirAll(p.LibDir(), 0o755)
	done := time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC)
	st := layout.FirstbootState{Schema: 1, FinishedAt: &done, Note: "no internet within 10m0s of the first start"}
	if err := control.WriteJSON(p.FirstbootStateFile(), st, 0o600); err != nil {
		t.Fatal(err)
	}
	n := firstBootNote(p, done.Add(-time.Hour))
	if n == nil || n.Note != st.Note || n.OSUpdated {
		t.Fatalf("%+v", n)
	}
	if n := firstBootNote(p, done.Add(time.Minute)); n != nil {
		t.Fatalf("still shown after a successful check: %+v", n)
	}
}

// The console of 1.25.0 reads no status with an advisory above 200
// characters, and it is the one that shows the update to the next version.
func TestAdvisoryFitsTheRunningConsole(t *testing.T) {
	a, c := newAgent(t)
	long := strings.Repeat("a", 196) + "\U0001f512" + strings.Repeat("b", 100)
	a.resp = &versionsrv.Response{Channel: "stable", Candidates: []versionsrv.Candidate{cand("1.99.0", "security", c.t)}}
	a.resp.Candidates[0].Advisory = &long
	for running, want := range map[string]string{
		"1.25.0": strings.Repeat("a", 196) + "...",
		"1.25.1": long,
	} {
		a.State.Update(func(s *state.State) { s.Current.Version = running })
		if got := *a.Status().Available.Advisory; got != want {
			t.Fatalf("webmail %s: advisory %q, want %q", running, got, want)
		}
	}
	a.resp.Candidates[0].Held = true
	a.State.Update(func(s *state.State) { s.Current.Version = "1.25.0" })
	if got := *a.Status().Available.Advisory; len(got) > 200 {
		t.Fatalf("a held version's advisory has %d characters", len(got))
	}
}

func consoleSettings(t *testing.T, a *Agent, seq uint64, channel string) {
	t.Helper()
	body := fmt.Sprintf(`{"schema":1,"seq":%d,"channel":%q,"window":{"start":"03:00","end":"05:00"},"timezone":"UTC","securityImmediately":false,"osUpdates":false,"osReboot":false}`, seq, channel)
	if err := os.WriteFile(filepath.Join(a.Paths.InDir(), control.SettingsName), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

// One file can't use up the numbers the console counts its changes with.
func TestSeqFarAheadIsRefused(t *testing.T) {
	a, c := newAgent(t)
	for _, seq := range []uint64{1<<64 - 1, 1 << 53, 1<<53 - 1, 1001} {
		a.settingsErr = nil
		consoleSettings(t, a, seq, "off")
		request(t, a, int(min(seq, 1<<62)), c.t, "restart")
		a.PollControl(context.Background())
		if a.Settings().Channel != "stable" || a.State.Get().SettingsSeq != 0 || a.settingsErr == nil || *a.settingsErr != codes.InvalidValue {
			t.Fatalf("settings with seq %d: channel %s, last seq %d, error %v", seq, a.Settings().Channel, a.State.Get().SettingsSeq, a.settingsErr)
		}
		if a.drain() != nil || a.State.Get().RequestSeq != 0 || reqErr(a) != codes.InvalidValue {
			t.Fatalf("request with seq %d ran, or its seq counts: %v", seq, reqErr(a))
		}
	}
	// The next numbers of a console that counts on are taken.
	consoleSettings(t, a, 1000, "beta")
	request(t, a, 1, c.t, "restart")
	a.PollControl(context.Background())
	if a.Settings().Channel != "beta" || a.settingsErr != nil || a.drain() == nil {
		t.Fatalf("a seq within reach was refused: %v %v", a.settingsErr, reqErr(a))
	}
}

func setOnHost(t *testing.T, a *Agent, channel string) {
	t.Helper()
	if _, err := a.handle(context.Background(), api.Request{Cmd: api.CmdChannel, Channel: channel}, nil); err != nil {
		t.Fatal(err)
	}
}

// An agent whose stored numbers are used up takes the console's changes
// again after a setting on the host, and not the file that was there before.
func TestHostSettingStartsUsedUpSeqsAgain(t *testing.T) {
	a, c := newAgent(t)
	a.State.Update(func(s *state.State) { s.SettingsSeq, s.RequestSeq = 1<<64-1, 1<<64-1 })
	consoleSettings(t, a, 1, "off")
	request(t, a, 1, c.t, "reboot")
	a.PollControl(context.Background())
	setOnHost(t, a, "stable")
	a.PollControl(context.Background())
	if a.Settings().Channel != "stable" || a.drain() != nil {
		t.Fatalf("a file from before was taken: channel %s", a.Settings().Channel)
	}
	if st := a.Status(); st.SettingsSeq != 0 || st.RequestSeq != 0 {
		t.Fatalf("status still says %d and %d", st.SettingsSeq, st.RequestSeq)
	}
	consoleSettings(t, a, 1, "beta")
	request(t, a, 1, c.t, "restart")
	a.PollControl(context.Background())
	if a.Settings().Channel != "beta" || a.drain() == nil {
		t.Fatalf("the console is still locked out: %v %v", a.settingsErr, reqErr(a))
	}
}

// Without that need a setting on the host leaves the numbers alone; only a
// file that can never be taken goes, since older webmails count on from it.
func TestHostSettingKeepsSeqs(t *testing.T) {
	a, _ := newAgent(t)
	consoleSettings(t, a, 3, "beta")
	a.PollControl(context.Background())
	setOnHost(t, a, "stable")
	a.PollControl(context.Background())
	if a.Settings().Channel != "stable" || a.State.Get().SettingsSeq != 3 {
		t.Fatalf("channel %s, seq %d", a.Settings().Channel, a.State.Get().SettingsSeq)
	}
	file := filepath.Join(a.Paths.InDir(), control.SettingsName)
	if _, err := os.Stat(file); err != nil {
		t.Fatalf("the console's last file is gone: %v", err)
	}
	consoleSettings(t, a, 90000, "off")
	a.PollControl(context.Background())
	setOnHost(t, a, "stable")
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatalf("a file with a seq out of reach stays: %v", err)
	}
}

// --force also takes a beta build older than the running one; nothing else
// does.
func TestForceAllowsAnOlderBuild(t *testing.T) {
	a, c := newAgent(t)
	a.settings.Channel = "beta"
	beta := cand("1.25.0", "normal", c.t)
	beta.Commit = strings.Repeat("a", 40)
	a.VS = fakeVS{&versionsrv.Response{Channel: "beta", Candidates: []versionsrv.Candidate{beta}}}
	for _, force := range []bool{false, true} {
		got, err := a.UpdateNowPick("sha-aaaaaaa", force)(context.Background())
		if err != nil || got.AllowOlder != force {
			t.Fatalf("force %v: %+v %v", force, got, err)
		}
	}
	a.Plan(context.Background())
	a.settings.Window = settings.Window{Start: "11:00", End: "13:00"}
	a.Plan(context.Background())
	if j := a.drain(); j == nil || j.target.AllowOlder {
		t.Fatalf("the planned update: %+v", j)
	}
}

type fakeVS struct{ r *versionsrv.Response }

func (f fakeVS) Fetch(ctx context.Context, channel, current, commit string) (*versionsrv.Response, error) {
	return f.r, nil
}

func TestMailProxyUpdatesInTheWindow(t *testing.T) {
	a, c := newAgent(t)
	a.Install = &layout.Install{MailProxy: true}
	a.Engine.ProxyProbe = func(context.Context) bool { return true }
	a.State.Update(func(s *state.State) {
		s.MailProxy = &state.MailProxy{Current: &state.Image{Version: "1.2.0", Digest: "sha256:aa"}}
	})
	a.proxyNewest = state.Image{Version: "1.2.1", Digest: "sha256:bb"}
	a.planMailProxy()
	if j := a.drain(); j != nil {
		t.Fatalf("%s started at noon, outside the window", j.action)
	}
	c.t = time.Date(2026, 12, 22, 3, 30, 0, 0, time.UTC)
	a.settings.Channel = settings.ChannelOff
	a.planMailProxy()
	if j := a.drain(); j != nil {
		t.Fatalf("%s started with updates off", j.action)
	}
	a.settings.Channel = settings.ChannelStable
	a.planMailProxy()
	if j := a.drain(); j == nil || j.action != engine.RunProxyUpdate || j.proxy.Version != "1.2.1" {
		t.Fatalf("no update in the window: %+v", j)
	}
	if s := a.Status().MailProxy; s == nil || s.Version != "1.2.0" || s.Available != "1.2.1" || !s.Healthy {
		t.Fatalf("status %+v", s)
	}
	a.Install.MailProxy = false
	if s := a.Status().MailProxy; s != nil {
		t.Fatalf("status names a mail proxy that isn't there: %+v", s)
	}
}

// An agent that starts on an existing install closes the folder it shares
// with the container to the host's other accounts, and leaves what the
// container's user reads and writes in it as it is.
func TestControlFolderIsClosedOnTheHost(t *testing.T) {
	p := layout.Paths{Root: t.TempDir()}
	if err := os.MkdirAll(p.OutLogsDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := EnsureDirs(p); err != nil {
		t.Fatal(err)
	}
	for dir, want := range map[string]os.FileMode{p.ControlDir(): 0o700, p.InDir(): 0o700, p.OutDir(): 0o755, p.OutLogsDir(): 0o755} {
		fi, err := os.Stat(dir)
		if err != nil {
			t.Fatal(err)
		}
		if got := fi.Mode().Perm(); got != want {
			t.Errorf("%s has mode %o, want %o", dir, got, want)
		}
	}
}

type countingVS chan string

func (v countingVS) Fetch(ctx context.Context, channel, current, commit string) (*versionsrv.Response, error) {
	v <- channel
	return &versionsrv.Response{Channel: channel}, nil
}

// The first change of channel asks the version server right away. Changing
// back and forth asks once a minute, and in the end about the channel in use.
func TestChannelChangesAskOnceAMinute(t *testing.T) {
	a, c := newAgent(t)
	vs := make(countingVS, 100)
	a.VS = vs
	tick := func() {
		a.Tick(context.Background())
		// The check that the tick started, if any, is over with its lock.
		a.checkMu.Lock()
		a.checkMu.Unlock()
	}
	seq := uint64(0)
	flip := func(channel string) {
		seq++
		consoleSettings(t, a, seq, channel)
		tick()
	}
	request(t, a, 1, c.t, "check")
	tick()
	if len(vs) != 1 || <-vs != "stable" {
		t.Fatal("the console's request did not ask")
	}
	flip("beta")
	if len(vs) != 1 || <-vs != "beta" {
		t.Fatal("the first change did not ask about the new channel")
	}
	for i := range 59 {
		c.t = c.t.Add(2 * time.Second)
		flip([]string{"stable", "beta"}[i%2])
	}
	if n := len(vs); n < 1 || n > 2 {
		t.Fatalf("%d checks in two minutes of changes", n)
	}
	for len(vs) > 0 {
		<-vs
	}
	c.t = c.t.Add(checkMinGap)
	tick()
	if a.response() == nil || a.response().Channel != a.Settings().Channel {
		t.Fatalf("no answer for %s", a.Settings().Channel)
	}
}

type fakeSelfUpdater struct {
	updated []string
}

func (f *fakeSelfUpdater) Update(ctx context.Context, runID, version string, rl *runlog.Log) error {
	f.updated = append(f.updated, version)
	return nil
}

func TestPausedRestoreBlocksNewJobsAndShowsInStatus(t *testing.T) {
	a, _ := newAgent(t)
	if err := a.State.Update(func(s *state.State) {
		s.Journal = &state.Journal{RunID: "20261230T080000Z-update", Action: "update", Step: state.StepRollback}
	}); err != nil {
		t.Fatal(err)
	}
	st := a.Status()
	if !strings.Contains(st.PendingRecovery, "20261230T080000Z-update") || !strings.Contains(st.PendingRecovery, "systemctl restart bulwark-agent") {
		t.Fatalf("PendingRecovery = %q", st.PendingRecovery)
	}
	j := &job{action: "restart", started: make(chan string, 1), done: make(chan result, 1)}
	res := a.execute(context.Background(), j)
	if res.Err == nil || codes.Of(res.Err) != codes.RestoreFailed {
		t.Fatalf("expected job to be refused while journal is open, got %+v", res)
	}

	// Self-update is allowed while a recovery is paused (when idle) so a fixed
	// agent can arrive and retry recovery after restarting.
	su := &fakeSelfUpdater{}
	a.SelfUpdater = su
	a.maybeSelfUpdate(&versionsrv.Response{AgentVersion: "1.27.0"})
	sj := a.drain()
	if sj == nil || sj.action != "self-update" || sj.version != "1.27.0" {
		t.Fatalf("self-update not enqueued while recovery paused: %+v", sj)
	}
	sres := a.execute(context.Background(), sj)
	if sres.Err != nil || len(su.updated) != 1 || su.updated[0] != "1.27.0" {
		t.Fatalf("self-update blocked while recovery paused: res=%+v updated=%v", sres, su.updated)
	}

	// Self-update must NOT start while another run is actively busy.
	a.mu.Lock()
	a.busy = true
	a.mu.Unlock()
	a.maybeSelfUpdate(&versionsrv.Response{AgentVersion: "1.27.1"})
	if busyJob := a.drain(); busyJob != nil {
		t.Fatalf("self-update enqueued while another run was busy: %+v", busyJob)
	}
}

type slowRecoverDocker struct {
	docker.API
	onDiscard func()
}

func (s *slowRecoverDocker) CleanupHelpers(ctx context.Context) error { return nil }
func (s *slowRecoverDocker) Inspect(ctx context.Context, name string) (docker.Container, error) {
	return docker.Container{Name: name, Exists: true, Running: false, Labels: map[string]string{docker.LabelDigest: "sha256:aa"}}, nil
}
func (s *slowRecoverDocker) Start(ctx context.Context, name string) error { return nil }
func (s *slowRecoverDocker) DiscardRestore(ctx context.Context, image, volume, dirName string) error {
	if s.onDiscard != nil {
		s.onDiscard()
	}
	return nil
}

// Prepare writes a fresh heartbeat BEFORE running Recover when a journal is
// open, so a recovery taking longer than GuardDelay (2m) is not killed and
// rolled back by the self-update guard.
func TestPrepareWritesHeartbeatBeforeSlowRecover(t *testing.T) {
	a, c := newAgent(t)
	a.Version = "1.27.0"
	a.Install = &layout.Install{Schema: 1, DataLayout: layout.LayoutSingle, Volumes: map[string]string{"/app/data": "bulwark-data"}}

	// Self-update probation marker written at t0; now is t0 + 5s.
	mAt := c.t
	c.t = c.t.Add(5 * time.Second)
	m := Marker{Schema: 1, RunID: "20261230T080000Z-self-update", From: "1.26.3", To: "1.27.0", At: mAt}
	if err := control.WriteJSON(a.Paths.SelfUpdateFile(), m, 0o600); err != nil {
		t.Fatal(err)
	}
	cur := a.State.Get().Current
	if err := a.State.Update(func(s *state.State) {
		s.Journal = &state.Journal{
			RunID: "20261230T080100Z-restore", Action: "restore",
			Step: state.StepRestore, RestorePhase: state.PhaseStage,
			StartedAt: mAt, From: cur, To: cur,
			Restore: "20261230T070000Z-backup", RestoreDir: ".bulwark-restore-slow",
		}
	}); err != nil {
		t.Fatal(err)
	}

	guardRan := false
	systemctlCalled := false
	dk := &slowRecoverDocker{
		onDiscard: func() {
			// Recovery takes longer than GuardDelay (3m > 2m); guard runs mid-recovery!
			c.t = c.t.Add(GuardDelay + time.Minute)
			msg, err := Guard(a.Paths, c.Now(), func(args ...string) error {
				systemctlCalled = true
				return nil
			})
			if err != nil {
				t.Errorf("Guard error: %v", err)
			}
			if !strings.Contains(msg, "agent 1.27.0 is up") {
				t.Errorf("Guard rolled back slow recovery: %q", msg)
			}
			guardRan = true
		},
	}
	a.Engine = &engine.Engine{
		Paths: a.Paths, Install: a.Install, Cfg: a.Cfg, Docker: dk,
		Clock: c, State: a.State, Backups: &backup.Store{Dir: a.Paths.BackupsDir(), Docker: dk},
	}
	// Make Reconcile/Proxy safe (nil Proxy not hit since Current is in slot a and we only need Recover to run DiscardRestore).
	a.Engine.Proxy = &noopProxy{port: layout.PortA}
	a.Engine.Probe = noopProbe{}
	if err := a.Prepare(context.Background()); err != nil {
		t.Fatalf("Prepare: %v", err)
	}
	if !guardRan {
		t.Fatal("slow recovery hook never ran")
	}
	if systemctlCalled {
		t.Fatal("Guard invoked systemctl rollback during slow recovery")
	}
	if _, err := os.Stat(a.Paths.SelfUpdateFile()); !os.IsNotExist(err) {
		t.Fatal("Guard did not clear self-update.json")
	}
	for _, s := range a.State.Get().SkippedAgent {
		if s == "1.27.0" {
			t.Fatal("1.27.0 was added to SkippedAgent")
		}
	}
}

type noopProxy struct{ port int }

func (n *noopProxy) Port() int { return n.port }
func (n *noopProxy) Switch(ctx context.Context, port int, builds []string) error {
	n.port = port
	return nil
}
func (n *noopProxy) Check(ctx context.Context, _ string) error { return nil }

type noopProbe struct{}

func (noopProbe) Ready(ctx context.Context, port int) (bool, string)    { return true, "ready" }
func (noopProbe) BuildID(ctx context.Context, port int) (string, error) { return "b1", nil }

// `bulwark backup prune` while recovery is paused must never delete the backup
// an open journal needs, even when it is older than the newest Keep backups.
func TestBackupPruneProtectsOpenJournalBackup(t *testing.T) {
	writeBackup := func(t *testing.T, dir, id string, at time.Time) {
		t.Helper()
		bdir := filepath.Join(dir, id)
		if err := os.MkdirAll(bdir, 0o700); err != nil {
			t.Fatal(err)
		}
		m := backup.Manifest{Schema: 1, ID: id, At: at, Version: "1.26.3", Digest: "sha256:aa", Layout: layout.LayoutSingle}
		if err := control.WriteJSON(filepath.Join(bdir, "manifest.json"), m, 0o600); err != nil {
			t.Fatal(err)
		}
	}

	for _, tc := range []struct {
		name    string
		journal *state.Journal
		needed  string
	}{
		{
			name:    "update-rollback-backupId",
			journal: &state.Journal{RunID: "20261225T010000Z-update", Action: "update", Step: state.StepRollback, BackupID: "20261225T010000Z-backup"},
			needed:  "20261225T010000Z-backup",
		},
		{
			name:    "manual-restore-id",
			journal: &state.Journal{RunID: "20261230T010000Z-restore", Action: "restore", Step: state.StepRestore, RestorePhase: state.PhaseSwap, Restore: "20261225T010000Z-backup"},
			needed:  "20261225T010000Z-backup",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, _ := newAgent(t)
			base := time.Date(2026, 12, 25, 1, 0, 0, 0, time.UTC)
			ids := []string{
				"20261225T010000Z-backup",
				"20261226T010000Z-backup",
				"20261227T010000Z-backup",
				"20261228T010000Z-backup",
				"20261229T010000Z-backup",
			}
			for i, id := range ids {
				writeBackup(t, a.Paths.BackupsDir(), id, base.Add(time.Duration(i)*24*time.Hour))
			}
			if err := a.State.Update(func(s *state.State) { s.Journal = tc.journal }); err != nil {
				t.Fatal(err)
			}
			out, err := a.handle(context.Background(), api.Request{Cmd: api.CmdBackupPrune}, func(string) {})
			if err != nil {
				t.Fatalf("CmdBackupPrune: %v", err)
			}
			if _, err := os.Stat(filepath.Join(a.Paths.BackupsDir(), tc.needed, "manifest.json")); err != nil {
				t.Fatalf("needed backup %s was pruned (out=%v): %v", tc.needed, out, err)
			}
			// Backup #4 (not needed and outside Keep=3) is still pruned.
			if _, err := os.Stat(filepath.Join(a.Paths.BackupsDir(), "20261226T010000Z-backup")); !os.IsNotExist(err) {
				t.Fatalf("unneeded old backup 20261226T010000Z-backup was not pruned")
			}
		})
	}
}

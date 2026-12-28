package agent

import (
	"context"
	"errors"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/settings"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/state"
)

// PollControl reads control/in/settings.json and control/in/request.json.
func (a *Agent) PollControl(ctx context.Context) {
	a.pollSettings()
	a.pollRequest(ctx)
}

func codePtr(err error) *codes.Code {
	c := codes.Of(err)
	return &c
}

func sameCode(a, b *codes.Code) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

func (a *Agent) setSettingsErr(c *codes.Code) {
	a.mu.Lock()
	changed := !sameCode(a.settingsErr, c)
	a.settingsErr = c
	a.mu.Unlock()
	if changed {
		a.writeStatus()
	}
}

func (a *Agent) pollSettings() {
	b, err := control.ReadIn(a.Paths.InDir(), control.SettingsName)
	if errors.Is(err, control.ErrNotPresent) {
		return
	}
	if err != nil {
		a.setSettingsErr(codePtr(err))
		return
	}
	seq, s, err := control.ParseSettings(b)
	if err != nil {
		a.setSettingsErr(codePtr(err))
		return
	}
	last := a.State.Get().SettingsSeq
	if seq <= last {
		return
	}
	if err := control.CheckSeq(last, seq); err != nil {
		a.setSettingsErr(codePtr(err))
		return
	}
	if err := a.ApplySettings(s, func(st *state.State) { st.SettingsSeq = seq }); err != nil {
		a.logf("apply console settings: %v", err)
		a.setSettingsErr(codePtr(codes.Wrap(codes.Internal, err)))
		return
	}
	a.logf("applied settings %d from the console", seq)
	a.setSettingsErr(nil)
}

// ApplySettings makes s the settings in effect. extra changes the state in
// the same write (the console's seq).
func (a *Agent) ApplySettings(s settings.Settings, extra func(*state.State)) error {
	if err := s.Validate(); err != nil {
		return codes.Wrap(codes.InvalidValue, err)
	}
	if err := SaveSettings(a.Paths, s); err != nil {
		return err
	}
	if extra != nil {
		if err := a.State.Update(extra); err != nil {
			return err
		}
	}
	a.mu.Lock()
	old := a.settings
	a.settings = s
	if old.Channel != s.Channel {
		// Ask about the new channel right away, but not more than once in
		// checkMinGap when it changes back and forth. One that still waits
		// asks about the channel in use by then.
		if a.nextCheck.IsZero() || !a.nextCheck.Equal(a.channelCheck) {
			at := a.now()
			if gap := a.channelCheck.Add(checkMinGap); gap.After(at) {
				at = gap
			}
			a.channelCheck, a.nextCheck = at, at
		}
	}
	a.mu.Unlock()
	if err := ApplyOSUpdates(a.Paths, s.OSUpdates); err != nil {
		a.logf("os updates: %v", err)
	}
	a.writeStatus()
	return nil
}

// ApplyHostSettings makes settings from the host's command line the ones in
// effect. When the console's numbers are used up, they start again at 1 with
// it; otherwise a file the console left with a number out of reach goes, so
// the console's next one counts on from the last one taken.
func (a *Agent) ApplyHostSettings(s settings.Settings) error {
	st := a.State.Get()
	restart := map[string]bool{}
	for name, last := range map[string]uint64{control.SettingsName: st.SettingsSeq, control.RequestName: a.lastRequestSeq()} {
		usedUp := control.SeqUsedUp(last)
		if err := control.DropUntakeable(a.Paths.InDir(), name, last, usedUp); err != nil {
			// A file left there would count as new once the numbers start again.
			a.logf("remove control/in/%s: %v", name, err)
			continue
		}
		restart[name] = usedUp
	}
	if restart[control.RequestName] {
		a.mu.Lock()
		a.requestSeen = 0
		a.mu.Unlock()
	}
	return a.ApplySettings(s, func(st *state.State) {
		if restart[control.SettingsName] {
			st.SettingsSeq = 0
		}
		if restart[control.RequestName] {
			st.RequestSeq = 0
		}
	})
}

// lastRequestSeq is the seq of the last request decided about, also when
// state.json could not be written since.
func (a *Agent) lastRequestSeq() uint64 {
	a.mu.Lock()
	defer a.mu.Unlock()
	return max(a.State.Get().RequestSeq, a.requestSeen)
}

func (a *Agent) pollRequest(ctx context.Context) {
	b, err := control.ReadIn(a.Paths.InDir(), control.RequestName)
	if errors.Is(err, control.ErrNotPresent) {
		return
	}
	a.mu.Lock()
	prevErr := a.requestErr
	a.mu.Unlock()
	if err != nil {
		if !sameCode(prevErr, codePtr(err)) {
			a.setRequestErr(codes.Of(err))
		}
		return
	}
	req, err := control.ParseRequest(b)
	if err != nil {
		if !sameCode(prevErr, codePtr(err)) {
			a.setRequestErr(codes.Of(err))
		}
		return
	}
	last := a.lastRequestSeq()
	if req.Seq <= last {
		// Already handled, or a replay.
		return
	}
	if err := control.CheckSeq(last, req.Seq); err != nil {
		if !sameCode(prevErr, codePtr(err)) {
			a.setRequestErr(codes.Of(err))
		}
		return
	}
	code := a.acceptRequest(ctx, req)
	a.mu.Lock()
	a.requestSeen = req.Seq
	a.requestErr = code
	a.mu.Unlock()
	if code != nil {
		a.logf("request %d (%s) refused: %s", req.Seq, req.Action, *code)
	} else {
		a.logf("request %d: %s", req.Seq, req.Action)
	}
	a.writeStatus()
}

// acceptRequest decides about a well-formed request with a new seq. The
// seq counts as handled either way. A request runs only once its seq and
// its place in the hourly limit are on disk.
func (a *Agent) acceptRequest(ctx context.Context, req control.Request) *codes.Code {
	now := a.now()
	refuse := func(c codes.Code) *codes.Code {
		if err := a.State.Update(func(s *state.State) { s.RequestSeq = req.Seq }); err != nil {
			a.logf("write state: %v", err)
		}
		return &c
	}
	if !req.Fresh(now) {
		return refuse(codes.StaleRequest)
	}
	if !a.idle() {
		return refuse(codes.Busy)
	}
	st := a.State.Get()
	if control.IsMutating(req.Action) {
		n := 0
		for _, t := range st.Requests {
			if now.Sub(t) < time.Hour {
				n++
			}
		}
		if n >= maxPerHour {
			return refuse(codes.RateLimited)
		}
	}
	if req.Action != control.ActionCheck && req.Action != control.ActionReboot && st.Current == nil {
		return refuse(codes.NotInstalled)
	}
	if req.Action == control.ActionCheck {
		a.mu.Lock()
		tooSoon := now.Sub(a.lastCheckReq) < checkMinGap
		if !tooSoon {
			a.lastCheckReq = now
		}
		a.mu.Unlock()
		if tooSoon {
			return refuse(codes.RateLimited)
		}
	}
	err := a.State.Update(func(s *state.State) {
		s.RequestSeq = req.Seq
		if control.IsMutating(req.Action) {
			var keep []time.Time
			for _, t := range s.Requests {
				if now.Sub(t) < time.Hour {
					keep = append(keep, t)
				}
			}
			s.Requests = append(keep, now.UTC())
		}
	})
	if err != nil {
		a.logf("write state: %v", err)
		c := codes.Internal
		return &c
	}
	switch req.Action {
	case control.ActionCheck:
		// The loop starts it, so it can't pile up behind a hanging one.
		a.mu.Lock()
		a.nextCheck = now
		a.mu.Unlock()
	case control.ActionUpdate:
		a.enqueue(&job{action: "update", request: true, pick: a.UpdateNowPick("", false)})
	case control.ActionRollback:
		a.enqueue(&job{action: "rollback", request: true})
	case control.ActionRestart:
		a.enqueue(&job{action: "restart", request: true})
	case control.ActionReboot:
		a.enqueue(&job{action: "reboot", request: true})
	}
	return nil
}

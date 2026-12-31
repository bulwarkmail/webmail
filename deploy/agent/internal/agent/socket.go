package agent

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"

	"golang.org/x/sys/unix"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/api"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/backup"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/engine"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/settings"
)

// Serve answers the CLI on the unix socket until ctx ends.
func (a *Agent) Serve(ctx context.Context) error {
	path := a.Paths.Socket()
	os.Remove(path)
	old := unix.Umask(0o077)
	l, err := net.Listen("unix", path)
	unix.Umask(old)
	if err != nil {
		return err
	}
	if err := os.Chmod(path, 0o600); err != nil {
		l.Close()
		return err
	}
	go func() {
		<-ctx.Done()
		l.Close()
	}()
	for {
		c, err := l.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			continue
		}
		go a.serveConn(ctx, c.(*net.UnixConn))
	}
}

// peerAllowed accepts root and the agent's own user.
func peerAllowed(c *net.UnixConn) bool {
	raw, err := c.SyscallConn()
	if err != nil {
		return false
	}
	var cred *unix.Ucred
	raw.Control(func(fd uintptr) {
		cred, _ = unix.GetsockoptUcred(int(fd), unix.SOL_SOCKET, unix.SO_PEERCRED)
	})
	return cred != nil && (cred.Uid == 0 || int(cred.Uid) == os.Geteuid())
}

func (a *Agent) serveConn(ctx context.Context, c *net.UnixConn) {
	defer c.Close()
	enc := json.NewEncoder(c)
	reply := func(data any, err error) {
		l := api.Line{OK: err == nil}
		if err != nil {
			l.Error = &api.Error{Code: codes.Of(err), Message: err.Error()}
		}
		if data != nil {
			l.Data, _ = json.Marshal(data)
		}
		enc.Encode(l)
	}
	if !peerAllowed(c) {
		reply(nil, codes.Wrap(codes.Internal, errors.New("only root may talk to the agent")))
		return
	}
	sc := bufio.NewScanner(c)
	sc.Buffer(make([]byte, 4096), 64<<10)
	if !sc.Scan() {
		return
	}
	var req api.Request
	if err := json.Unmarshal(sc.Bytes(), &req); err != nil {
		reply(nil, codes.Wrap(codes.InvalidFile, err))
		return
	}
	data, err := a.handle(ctx, req, func(id string) {
		enc.Encode(api.Line{Event: "started", RunID: id})
	})
	reply(data, err)
}

func busyErr() error {
	return codes.Wrap(codes.Busy, errors.New("another run is in progress; see `bulwark status`"))
}

// runJob queues j, reports its id and waits for it.
func (a *Agent) runJob(ctx context.Context, j *job, started func(string)) (any, error) {
	if !a.enqueue(j) {
		return nil, busyErr()
	}
	if id, ok := <-j.started; ok {
		started(id)
	}
	r := <-j.done
	if r.Err != nil {
		return nil, r.Err
	}
	if r.Run != nil && r.Run.Result != "ok" {
		reason := codes.Internal
		if r.Run.Reason != nil {
			reason = *r.Run.Reason
		}
		if r.Run.Note != "" {
			return r.Run, codes.Wrap(reason, fmt.Errorf("%s %s: %s", r.Run.Action, r.Run.Result, r.Run.Note))
		}
		return r.Run, codes.Wrap(reason, fmt.Errorf("%s %s", r.Run.Action, r.Run.Result))
	}
	return r.Run, nil
}

func (a *Agent) handle(ctx context.Context, req api.Request, started func(string)) (any, error) {
	switch req.Cmd {
	case api.CmdStatus:
		return a.Status(), nil
	case api.CmdCheck:
		if _, err := a.Check(ctx); err != nil {
			return nil, err
		}
		return a.Status(), nil
	case api.CmdUpdate:
		if a.State.Get().Current == nil && req.Version == "" {
			return nil, codes.Wrap(codes.NotInstalled, errors.New("nothing is installed yet; the agent installs the newest release after its first check"))
		}
		out, err := a.runJob(ctx, &job{action: "update", pick: a.UpdateNowPick(req.Version, req.Force)}, started)
		if req.Version != "" || (err != nil && codes.Of(err) != codes.NoUpdate) {
			return out, err
		}
		// The mail proxy too, with or without a newer webmail.
		img := a.mailProxyUpdate()
		if img == nil {
			return out, err
		}
		proxy, proxyErr := a.runJob(ctx, &job{action: engine.RunProxyUpdate, proxy: img}, started)
		if err != nil || proxyErr != nil {
			return proxy, proxyErr
		}
		return out, nil
	case api.CmdRollback:
		if req.MailProxy {
			return a.runJob(ctx, &job{action: engine.RunProxyRollback, restoreData: req.RestoreData}, started)
		}
		return a.runJob(ctx, &job{action: "rollback", restoreData: req.RestoreData}, started)
	case api.CmdRestart:
		if req.MailProxy {
			return a.runJob(ctx, &job{action: engine.RunProxyRestart}, started)
		}
		return a.runJob(ctx, &job{action: "restart"}, started)
	case api.CmdReboot:
		return a.runJob(ctx, &job{action: "reboot"}, started)
	case api.CmdBackupCreate:
		return a.runJob(ctx, &job{action: "backup"}, started)
	case api.CmdBackupRestore:
		if !backup.IDRe.MatchString(req.ID) {
			return nil, codes.Wrap(codes.NoBackup, fmt.Errorf("%q is not a backup id; see `bulwark backup list`", req.ID))
		}
		return a.runJob(ctx, &job{action: "restore", backupID: req.ID}, started)
	case api.CmdBackupList:
		return backup.Summaries(a.Engine.Backups.List()), nil
	case api.CmdBackupPrune:
		if !a.idle() {
			return nil, busyErr()
		}
		st := a.State.Get()
		var protect []string
		if st.Current != nil && st.Current.BackupBefore != "" {
			protect = append(protect, st.Current.BackupBefore)
		}
		if st.Journal != nil {
			if st.Journal.BackupID != "" {
				protect = append(protect, st.Journal.BackupID)
			}
			if st.Journal.Restore != "" {
				protect = append(protect, st.Journal.Restore)
			}
		}
		removed := a.Engine.Backups.Prune(protect...)
		a.writeStatus()
		if removed == nil {
			removed = []string{}
		}
		return map[string]any{"removed": removed}, nil
	case api.CmdChannel:
		s := a.Settings()
		if req.Channel == "" {
			return s, nil
		}
		s.Channel = req.Channel
		return a.change(s)
	case api.CmdWindow:
		s := a.Settings()
		if req.Window == nil && req.Timezone == "" {
			return s, nil
		}
		if req.Window != nil {
			s.Window = *req.Window
		}
		if req.Timezone != "" {
			s.Timezone = req.Timezone
		}
		return a.change(s)
	case api.CmdSet:
		s := a.Settings()
		var on bool
		switch req.Value {
		case "on":
			on = true
		case "off":
		default:
			return nil, codes.Wrap(codes.InvalidValue, fmt.Errorf("value must be on or off, not %q", req.Value))
		}
		switch req.Key {
		case "security-immediately":
			s.SecurityImmediately = on
		case "os-updates":
			s.OSUpdates = on
		case "os-reboot":
			s.OSReboot = on
		default:
			return nil, codes.Wrap(codes.InvalidValue, fmt.Errorf("unknown setting %q (security-immediately, os-updates, os-reboot)", req.Key))
		}
		return a.change(s)
	}
	return nil, codes.Wrap(codes.InvalidValue, fmt.Errorf("unknown command %q", req.Cmd))
}

func (a *Agent) change(s settings.Settings) (any, error) {
	if err := a.ApplyHostSettings(s); err != nil {
		return nil, err
	}
	return a.Settings(), nil
}

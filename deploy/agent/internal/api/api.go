// Package api is the protocol between the bulwark CLI and the running
// agent on /run/bulwark/agent.sock (root only). The client writes one JSON
// request line. Commands that start a run answer first with a "started"
// line carrying the run id (the CLI follows the run's log meanwhile); every
// command ends with one result line.
package api

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/settings"
)

// Commands.
const (
	CmdStatus        = "status"
	CmdCheck         = "check"
	CmdUpdate        = "update"
	CmdRollback      = "rollback"
	CmdRestart       = "restart"
	CmdReboot        = "reboot"
	CmdChannel       = "channel"
	CmdWindow        = "window"
	CmdSet           = "set"
	CmdBackupList    = "backup-list"
	CmdBackupCreate  = "backup-create"
	CmdBackupRestore = "backup-restore"
	CmdBackupPrune   = "backup-prune"
)

// Request is one CLI request.
type Request struct {
	Cmd         string           `json:"cmd"`
	Version     string           `json:"version,omitempty"`
	Force       bool             `json:"force,omitempty"`
	RestoreData bool             `json:"restoreData,omitempty"`
	Channel     string           `json:"channel,omitempty"`
	Window      *settings.Window `json:"window,omitempty"`
	Timezone    string           `json:"timezone,omitempty"`
	Key         string           `json:"key,omitempty"`
	Value       string           `json:"value,omitempty"`
	ID          string           `json:"id,omitempty"`
	// MailProxy: restart or roll back the mail proxy instead of the webmail.
	MailProxy bool `json:"mailProxy,omitempty"`
}

// Error is a failed command.
type Error struct {
	Code    codes.Code `json:"code"`
	Message string     `json:"message"`
}

func (e *Error) Error() string { return e.Message }

// WriteJSON prints v the way every --json answer looks.
func WriteJSON(w io.Writer, v any) {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	enc.Encode(v)
}

// Line is one line the agent sends.
type Line struct {
	Event string          `json:"event,omitempty"` // "started" before the result
	RunID string          `json:"runId,omitempty"`
	OK    bool            `json:"ok"`
	Error *Error          `json:"error,omitempty"`
	Data  json.RawMessage `json:"data,omitempty"`
}

// ErrNoAgent means nothing listens on the socket.
var ErrNoAgent = errors.New("the agent is not running (systemctl status bulwark-agent)")

// Call sends req and returns the result's data. onStart gets the run id
// when the command starts a run.
func Call(ctx context.Context, socket string, req Request, onStart func(runID string)) (json.RawMessage, error) {
	var d net.Dialer
	conn, err := d.DialContext(ctx, "unix", socket)
	if err != nil {
		var ne *net.OpError
		if errors.As(err, &ne) {
			return nil, fmt.Errorf("%w: %v", ErrNoAgent, err)
		}
		return nil, err
	}
	defer conn.Close()
	go func() {
		<-ctx.Done()
		conn.SetDeadline(time.Now())
	}()
	b, _ := json.Marshal(req)
	if _, err := conn.Write(append(b, '\n')); err != nil {
		return nil, err
	}
	sc := bufio.NewScanner(conn)
	sc.Buffer(make([]byte, 64<<10), 16<<20)
	for sc.Scan() {
		var l Line
		if err := json.Unmarshal(sc.Bytes(), &l); err != nil {
			return nil, fmt.Errorf("bad answer from the agent: %w", err)
		}
		if l.Event == "started" {
			if onStart != nil {
				onStart(l.RunID)
			}
			continue
		}
		if !l.OK {
			if l.Error == nil {
				return nil, errors.New("the agent reported an error")
			}
			return l.Data, l.Error
		}
		return l.Data, nil
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	return nil, errors.New("the agent closed the connection")
}

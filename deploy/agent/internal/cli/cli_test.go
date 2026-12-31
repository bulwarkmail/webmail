package cli

import (
	"bufio"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/api"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/settings"
)

// run runs one command line and returns the request the agent got, or nil.
func run(t *testing.T, args ...string) (status int, req *api.Request) {
	t.Helper()
	// A socket's path has to be short, which t.TempDir() is not.
	root, err := os.MkdirTemp("", "bw")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	p := layout.Paths{Root: root}
	if err := os.MkdirAll(filepath.Dir(p.Socket()), 0o755); err != nil {
		t.Fatal(err)
	}
	l, err := net.Listen("unix", p.Socket())
	if err != nil {
		t.Fatal(err)
	}
	got := make(chan *api.Request, 1)
	go func() {
		conn, err := l.Accept()
		if err != nil {
			got <- nil
			return
		}
		defer conn.Close()
		line, _ := bufio.NewReader(conn).ReadBytes('\n')
		var r api.Request
		json.Unmarshal(line, &r)
		got <- &r
		conn.Write([]byte(`{"ok":false,"error":{"code":"busy","message":"busy"}}` + "\n"))
	}()
	var out strings.Builder
	status = Main(Env{Stdout: &out, Stderr: &out}, append([]string{"--root", root}, args...))
	l.Close()
	return status, <-got
}

func TestUpdateTakesTheVersionAsAnArgument(t *testing.T) {
	if _, req := run(t, "update", "1.24.1"); req == nil || req.Version != "1.24.1" {
		t.Fatalf("request %+v", req)
	}
	for _, args := range [][]string{{"update", "1.24.1", "1.24.2"}, {"update", "1.24.1", "--version", "1.24.2"}, {"rollback", "1.24.1"}} {
		if status, req := run(t, args...); status != 2 || req != nil {
			t.Errorf("%v: status %d, request %+v", args, status, req)
		}
	}
}

func TestOnOffFlagsReadTheirValue(t *testing.T) {
	for arg, want := range map[string]bool{"--restore-data": true, "--restore-data=true": true, "--restore-data=false": false} {
		if _, req := run(t, "rollback", arg); req == nil || req.RestoreData != want {
			t.Errorf("%s: request %+v", arg, req)
		}
	}
	if status, req := run(t, "rollback", "--restore-data=no"); status != 2 || req != nil {
		t.Errorf("--restore-data=no: status %d, request %+v", status, req)
	}
}

func TestStatusTextShowsPendingRecoveryAndNote(t *testing.T) {
	now := time.Date(2026, 12, 30, 10, 0, 0, 0, time.UTC)
	reason := codes.DiskFull
	s := control.Status{
		State:           control.StateIdle,
		Settings:        settings.Default(),
		Current:         &control.Current{Version: "1.26.3", Since: now},
		PendingRecovery: "update run1 stopped at step rollback and left the webmail stopped",
		Last: &control.Run{
			ID:     "20261230T100000Z-restore",
			Action: "restore",
			From:   "1.26.3",
			To:     "1.26.3",
			Result: control.ResultFailed,
			Reason: &reason,
			Note:   "need 0.50 GB free; the existing data was not changed and the webmail kept running",
		},
		MailProxy: &control.MailProxy{
			Version: "1.3.3",
			Since:   now,
			Last: &control.Run{
				ID:     "20261230T100001Z-mail-proxy-update",
				Action: "mail-proxy-update",
				From:   "1.3.3",
				To:     "1.3.4",
				Result: control.ResultFailed,
				Reason: &reason,
				Note:   "proxy volume full; mail proxy stays stopped",
			},
		},
	}
	got := statusText(s, now)
	for _, want := range []string{
		"Recovery paused: update run1 stopped at step rollback",
		"Note: need 0.50 GB free; the existing data was not changed",
		"Mail proxy note: proxy volume full; mail proxy stays stopped",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("statusText missing %q:\n%s", want, got)
		}
	}
}

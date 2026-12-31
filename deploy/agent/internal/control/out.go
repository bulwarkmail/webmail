package control

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/settings"
)

// Heartbeat is control/out/heartbeat.json, rewritten every 15 seconds. The
// console treats the agent as present while At is younger than 90 seconds.
type Heartbeat struct {
	Schema       int       `json:"schema"`
	At           time.Time `json:"at"`
	AgentVersion string    `json:"agentVersion"`
}

// Current is the running webmail.
type Current struct {
	Version string    `json:"version"`
	Digest  string    `json:"digest"`
	Since   time.Time `json:"since"`
}

// Previous is what a rollback goes back to.
type Previous struct {
	Version string `json:"version"`
	Digest  string `json:"digest"`
}

// Available is the version an update would install.
type Available struct {
	Version       string     `json:"version"`
	Severity      string     `json:"severity"`
	Advisory      *string    `json:"advisory"`
	ReleasedAt    time.Time  `json:"releasedAt"`
	AutoInstallAt *time.Time `json:"autoInstallAt"`
	Held          bool       `json:"held"`
}

// Run is one finished run: status.last and one entry of history.json.
type Run struct {
	ID         string      `json:"id"`
	Action     string      `json:"action"`
	From       string      `json:"from"`
	To         string      `json:"to"`
	Result     string      `json:"result"`
	Reason     *codes.Code `json:"reason"`
	StartedAt  time.Time   `json:"startedAt"`
	FinishedAt time.Time   `json:"finishedAt"`
	// DataRestored is set when the run wrote a backup back into the data
	// volumes because the failed version had changed them.
	DataRestored *DataRestored `json:"dataRestored,omitempty"`
	// Note explains the state of the data after a failed, interrupted or
	// paused restore.
	Note string `json:"note,omitempty"`
}

// DataRestored says which backup a failed update restored and which
// changes that undid: everything saved between From (the backup) and Until
// (when the webmail stopped for the restore).
type DataRestored struct {
	Backup string    `json:"backup"`
	From   time.Time `json:"from"`
	Until  time.Time `json:"until"`
}

// Run actions and results.
const (
	RunUpdate     = "update"
	RunRollback   = "rollback"
	RunRestart    = "restart"
	RunSelfUpdate = "self-update"
	RunOSReboot   = "os-reboot"

	ResultOK         = "ok"
	ResultRolledBack = "rolled-back"
	ResultFailed     = "failed"
)

// Backup is one backup in status.backups.
type Backup struct {
	ID      string    `json:"id"`
	At      time.Time `json:"at"`
	Version string    `json:"version"`
	Bytes   int64     `json:"bytes"`
}

// Agent states.
const (
	StateIdle        = "idle"
	StateChecking    = "checking"
	StateUpdating    = "updating"
	StateRollingBack = "rolling-back"
	StateRestarting  = "restarting"
	StateRebooting   = "rebooting"
)

// Status is control/out/status.json.
type Status struct {
	Schema        int               `json:"schema"`
	AgentVersion  string            `json:"agentVersion"`
	Dev           bool              `json:"dev"`
	State         string            `json:"state"`
	Settings      settings.Settings `json:"settings"`
	SettingsSeq   uint64            `json:"settingsSeq"`
	SettingsError *codes.Code       `json:"settingsError"`
	RequestSeq    uint64            `json:"requestSeq"`
	RequestError  *codes.Code       `json:"requestError"`
	Current       *Current          `json:"current"`
	Previous      *Previous         `json:"previous"`
	Available     *Available        `json:"available"`
	NextRun       *time.Time        `json:"nextRun"`
	RebootPending bool              `json:"rebootPending"`
	Last          *Run              `json:"last"`
	Skipped       []string          `json:"skipped"`
	Backups       []Backup          `json:"backups"`
	// FirstBoot is set on a machine image whose first boot could not
	// install the OS updates or check for a newer webmail, until the
	// agent's first successful check after it.
	FirstBoot *FirstBoot `json:"firstBoot,omitempty"`
	// MailProxy is set on an install with the mail proxy.
	MailProxy *MailProxy `json:"mailProxy,omitempty"`
	// PendingRecovery is set when a run stopped with an open journal and
	// needs operator action and an agent restart.
	PendingRecovery string `json:"pendingRecovery,omitempty"`
}

// MailProxy is the mail proxy next to the webmail. Version is empty while it
// is not installed yet.
type MailProxy struct {
	Version   string    `json:"version"`
	Digest    string    `json:"digest"`
	Since     time.Time `json:"since"`
	Healthy   bool      `json:"healthy"`
	Previous  string    `json:"previous,omitempty"`
	Available string    `json:"available,omitempty"`
	Skipped   []string  `json:"skipped,omitempty"`
	Last      *Run      `json:"last,omitempty"`
}

// FirstBoot is what a machine image's first boot could not do.
type FirstBoot struct {
	FinishedAt     time.Time `json:"finishedAt"`
	OSUpdated      bool      `json:"osUpdated"`
	WebmailChecked bool      `json:"webmailChecked"`
	Note           string    `json:"note"`
}

// WriteFileAtomic writes b to path through a temporary file in the same
// directory and a rename, so readers never see a partial file.
func WriteFileAtomic(path string, b []byte, mode os.FileMode) error {
	dir := filepath.Dir(path)
	f, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	ok := false
	defer func() {
		if !ok {
			os.Remove(tmp)
		}
	}()
	if err := f.Chmod(mode); err != nil {
		f.Close()
		return err
	}
	if _, err := f.Write(b); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		return err
	}
	ok = true
	if d, err := os.Open(dir); err == nil {
		d.Sync()
		d.Close()
	}
	return nil
}

// WriteJSON writes v as indented JSON, atomically.
func WriteJSON(path string, v any, mode os.FileMode) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return fmt.Errorf("encode %s: %w", filepath.Base(path), err)
	}
	return WriteFileAtomic(path, append(b, '\n'), mode)
}

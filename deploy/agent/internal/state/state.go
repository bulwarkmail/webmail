// Package state is /var/lib/bulwark/state.json: what runs, what ran before,
// the sequence numbers of processed control files, skipped versions and the
// journal of the run in progress. Every change is written atomically before
// the agent acts on it, so a crash at any point leaves a journal that the
// next start finishes or undoes.
package state

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sort"
	"sync"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
)

// Image is one webmail build.
type Image struct {
	Channel string `json:"channel"` // stable or beta
	Repo    string `json:"repo"`    // ghcr.io/bulwarkmail/webmail
	Digest  string `json:"digest"`  // sha256:...
	Version string `json:"version"`
	Commit  string `json:"commit,omitempty"`
	// SignedAt is when the image's build provenance was signed; zero for one
	// that was not checked, or installed by an agent up to 1.25.0.
	SignedAt time.Time `json:"signedAt,omitzero"`
}

// Ref is the image by digest.
func (i Image) Ref() string { return i.Repo + "@" + i.Digest }

// Deployment is an image in a slot.
type Deployment struct {
	Image
	Slot  string    `json:"slot"` // a or b
	Since time.Time `json:"since"`
	// BackupBefore is the backup taken right before this deployment
	// replaced the one before it; rollback --restore-data restores it.
	BackupBefore string `json:"backupBefore,omitempty"`
}

// Journal steps, in order.
const (
	StepPrepare  = "prepare"
	StepVerify   = "verify"
	StepPull     = "pull"
	StepBackup   = "backup"
	StepStatic   = "static"
	StepStopOld  = "stop-current" // rollback --restore-data and restore: stop before writing data
	StepRestore  = "restore"
	StepStart    = "start"
	StepReady    = "ready"
	StepSwitch   = "switch"
	StepStop     = "stop-old"
	StepWatch    = "watch"
	StepRollback = "rollback" // undoing an update after the switch
)

// Restore phases inside StepRestore (and mail proxy's watch step). Keeping
// Journal.Step on a value agents up to 1.26.3 already handle lets the
// self-update guard recover cleanly if it rolls back while a restore is open.
const (
	PhaseStage  = "stage"  // unpack and verify backup beside live data (live untouched)
	PhaseSwap   = "swap"   // short rename swap on every volume (old data kept in restoreDir)
	PhaseCommit = "commit" // all volumes swapped and synced; removing old data
)

// Journal is the run in progress.
type Journal struct {
	RunID        string      `json:"runId"`
	Action       string      `json:"action"` // update, rollback, restart, restore
	Step         string      `json:"step"`
	RestorePhase string      `json:"restorePhase,omitempty"`
	StartedAt    time.Time   `json:"startedAt"`
	From         *Deployment `json:"from"`
	To           *Deployment `json:"to"`
	BackupID     string      `json:"backupId,omitempty"`
	Restore      string      `json:"restore,omitempty"` // backup to restore (rollback --restore-data, backup restore)
	RestoreDir   string      `json:"restoreDir,omitempty"`
	SwitchedAt   *time.Time  `json:"switchedAt,omitempty"`
	Reason       string      `json:"reason,omitempty"` // why a rollback step runs
	// Restored is set as soon as a rollback's restore finished, so an
	// agent that stops later does not restore the backup again.
	Restored *control.DataRestored `json:"restored,omitempty"`
	// KeepTarget leaves the target off the skip list when the rollback
	// finishes, for failures that are not the target's fault.
	KeepTarget bool `json:"keepTarget,omitempty"`
}

// StepLabel names the step and restore phase for logs and status.
func (j Journal) StepLabel() string {
	if j.RestorePhase != "" {
		return j.Step + "/" + j.RestorePhase
	}
	return j.Step
}

// MailProxy is what is known about the mail proxy, when the install has one.
type MailProxy struct {
	Current  *Image    `json:"current"`
	Since    time.Time `json:"since,omitzero"`
	Previous *Image    `json:"previous,omitempty"`
	// BackupBefore is the proxy's data from before Current was installed.
	BackupBefore string        `json:"backupBefore,omitempty"`
	Skipped      []string      `json:"skipped,omitempty"`
	Journal      *ProxyJournal `json:"journal,omitempty"`
	Last         *control.Run  `json:"last,omitempty"`
}

// ProxyJournal is the mail proxy run in progress. For a Rollback, From is the
// version to go back to and To the one that runs.
type ProxyJournal struct {
	RunID        string                `json:"runId"`
	Step         string                `json:"step"`
	RestorePhase string                `json:"restorePhase,omitempty"`
	StartedAt    time.Time             `json:"startedAt"`
	From         *Image                `json:"from"`
	To           Image                 `json:"to"`
	BackupID     string                `json:"backupId,omitempty"`
	RestoreDir   string                `json:"restoreDir,omitempty"`
	Rollback     bool                  `json:"rollback,omitempty"`
	Restored     *control.DataRestored `json:"restored,omitempty"`
}

// StepLabel names the step and restore phase for logs and status.
func (j ProxyJournal) StepLabel() string {
	if j.RestorePhase != "" {
		return j.Step + "/" + j.RestorePhase
	}
	return j.Step
}

// State is the whole file.
type State struct {
	Schema       int          `json:"schema"`
	Current      *Deployment  `json:"current"`
	Previous     *Deployment  `json:"previous"`
	SettingsSeq  uint64       `json:"settingsSeq"`
	RequestSeq   uint64       `json:"requestSeq"`
	Skipped      []string     `json:"skipped"`
	SkippedAgent []string     `json:"skippedAgent"`
	Journal      *Journal     `json:"journal"`
	Last         *control.Run `json:"last"`
	// Requests are the times of accepted update, rollback, restart and
	// reboot requests from control/in in the last hour.
	Requests  []time.Time `json:"requests"`
	LastCheck time.Time   `json:"lastCheck"`
	MailProxy *MailProxy  `json:"mailProxy,omitempty"`
}

// Store guards the file.
type Store struct {
	Path string
	mu   sync.Mutex
	s    State
}

// Open loads the state, or starts empty when there is none.
func Open(path string) (*Store, error) {
	st := &Store{Path: path, s: State{Schema: 1}}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return st, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(b, &st.s); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if st.s.Schema != 1 {
		return nil, fmt.Errorf("%s: schema %d is not supported", path, st.s.Schema)
	}
	return st, nil
}

// Get returns a copy of the state.
func (st *Store) Get() State {
	st.mu.Lock()
	defer st.mu.Unlock()
	return clone(st.s)
}

// Update changes the state and writes it before returning.
func (st *Store) Update(f func(*State)) error {
	st.mu.Lock()
	defer st.mu.Unlock()
	next := clone(st.s)
	f(&next)
	if err := control.WriteJSON(st.Path, next, 0o600); err != nil {
		return err
	}
	st.s = next
	return nil
}

func clone(s State) State {
	b, _ := json.Marshal(s)
	var c State
	json.Unmarshal(b, &c)
	return c
}

// AddSkipped adds key to list once, keeping it sorted.
func AddSkipped(list []string, key string) []string {
	for _, k := range list {
		if k == key {
			return list
		}
	}
	list = append(list, key)
	sort.Strings(list)
	return list
}

// RemoveSkipped drops key from list.
func RemoveSkipped(list []string, key string) []string {
	out := list[:0:0]
	for _, k := range list {
		if k != key {
			out = append(out, k)
		}
	}
	return out
}

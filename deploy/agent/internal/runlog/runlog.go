// Package runlog writes the plain-text log of one run, to
// /var/log/bulwark/<id>.log (root only) and control/out/logs/<id>.log (for
// the console). Each log stops at 256 KiB; the newest 50 are kept.
package runlog

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/backup"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/plain"
)

const (
	MaxBytes = 256 << 10
	Keep     = 50
)

// NewID returns a run id for action at now: 20261221T030000Z-update.
func NewID(now time.Time, action string) string {
	return now.UTC().Format("20060102T150405Z") + "-" + action
}

// Log is one run's log.
type Log struct {
	ID    string
	dirs  []string
	mu    sync.Mutex
	files []*os.File
	n     int
	full  bool
	now   func() time.Time
	// Echo, when set, gets every line too (the agent's journal output).
	Echo func(string)
}

// Open creates the log in each directory.
func Open(id string, now func() time.Time, dirs ...string) (*Log, error) {
	if !backup.IDRe.MatchString(id) {
		return nil, fmt.Errorf("bad run id %q", id)
	}
	l := &Log{ID: id, dirs: dirs, now: now}
	for i, d := range dirs {
		mode := os.FileMode(0o600)
		if i > 0 {
			mode = 0o644
		}
		if err := os.MkdirAll(d, 0o755); err != nil {
			l.Close()
			return nil, err
		}
		f, err := os.OpenFile(filepath.Join(d, id+".log"), os.O_WRONLY|os.O_CREATE|os.O_APPEND, mode)
		if err != nil {
			l.Close()
			return nil, err
		}
		f.Chmod(mode)
		l.files = append(l.files, f)
	}
	return l, nil
}

// Printf adds one entry, without terminal codes and control characters.
func (l *Log) Printf(format string, a ...any) {
	if l == nil {
		return
	}
	msg := plain.Entry(strings.TrimRight(fmt.Sprintf(format, a...), "\n"))
	line := l.now().UTC().Format("15:04:05") + " " + msg + "\n"
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.Echo != nil {
		l.Echo(l.ID + ": " + msg)
	}
	if l.full {
		return
	}
	if l.n+len(line) > MaxBytes-64 {
		line = "... log truncated at 256 KiB\n"
		l.full = true
	}
	for _, f := range l.files {
		f.WriteString(line)
	}
	l.n += len(line)
}

// Close closes the files and prunes old logs.
func (l *Log) Close() {
	if l == nil {
		return
	}
	l.mu.Lock()
	for _, f := range l.files {
		f.Close()
	}
	l.files = nil
	l.mu.Unlock()
	for _, d := range l.dirs {
		Prune(d)
	}
}

// Prune keeps the newest Keep logs in dir.
func Prune(dir string) {
	ents, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	var ids []string
	for _, e := range ents {
		id := strings.TrimSuffix(e.Name(), ".log")
		if e.Type().IsRegular() && id != e.Name() && backup.IDRe.MatchString(id) {
			ids = append(ids, id)
		}
	}
	sort.Sort(sort.Reverse(sort.StringSlice(ids)))
	for i, id := range ids {
		if i >= Keep {
			os.Remove(filepath.Join(dir, id+".log"))
		}
	}
}

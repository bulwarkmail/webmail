// Package control reads the files the webmail console writes into
// control/in and writes the agent's files into control/out.
//
// control/in belongs to the container's user, so everything in it is
// hostile input. A file is read only through its fixed name, without
// following symlinks, only when it is a regular file of at most 4 KiB that
// belongs to the container user or root, and it is decoded strictly. A
// rejected file changes nothing; its reason is a code in status.json.
package control

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/sys/unix"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/settings"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/strictjson"
)

const (
	SettingsName = "settings.json"
	RequestName  = "request.json"
	MaxInSize    = 4096

	// MaxRequestAge and MaxRequestAhead bound a request's "at".
	MaxRequestAge   = 10 * time.Minute
	MaxRequestAhead = 2 * time.Minute

	// MaxSeq is the highest seq a file may have, the highest number the
	// webmail counts to exactly. MaxSeqStep is how far a seq may be above
	// the last one taken, so one file can't use the numbers up.
	MaxSeq     = 1<<53 - 1
	MaxSeqStep = 1000
)

// CheckSeq says why seq can't follow last, the last one taken.
func CheckSeq(last, seq uint64) error {
	switch {
	case seq == 0:
		return codes.Wrap(codes.InvalidValue, errors.New("seq starts at 1"))
	case seq > MaxSeq:
		return codes.Wrap(codes.InvalidValue, fmt.Errorf("seq %d is above %d", seq, uint64(MaxSeq)))
	case seq > last && seq-last > MaxSeqStep:
		return codes.Wrap(codes.InvalidValue, fmt.Errorf("seq %d is more than %d above the last one, %d", seq, MaxSeqStep, last))
	}
	return nil
}

// SeqUsedUp reports whether last leaves too few numbers for the console to
// go on from.
func SeqUsedUp(last uint64) bool { return last > MaxSeq-MaxSeqStep }

// DropUntakeable removes a file of control/in whose seq can't follow last.
// With all set it goes whatever its seq is.
func DropUntakeable(dir, name string, last uint64, all bool) error {
	if !all {
		b, err := ReadIn(dir, name)
		if err != nil {
			return nil
		}
		var v struct {
			Seq uint64 `json:"seq"`
		}
		if json.Unmarshal(b, &v) != nil || CheckSeq(last, v.Seq) == nil {
			return nil
		}
	}
	// The container's user owns the directory and what is in it; RemoveAll
	// follows no links.
	return os.RemoveAll(filepath.Join(dir, name))
}

// Request actions.
const (
	ActionCheck    = "check"
	ActionUpdate   = "update"
	ActionRollback = "rollback"
	ActionRestart  = "restart"
	ActionReboot   = "reboot"
)

// ErrNotPresent means the file does not exist; that is not an error.
var ErrNotPresent = errors.New("not present")

// Owners are the uids allowed to own a file in control/in.
var Owners = []uint32{0, layout.ContainerUID}

// ReadIn reads one file of control/in. The error carries a code.
func ReadIn(dir, name string) ([]byte, error) {
	dfd, err := unix.Open(dir, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, codes.Wrap(codes.InvalidFile, fmt.Errorf("open %s: %w", dir, err))
	}
	defer unix.Close(dfd)
	fd, err := unix.Openat(dfd, name, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK|unix.O_CLOEXEC|unix.O_NOCTTY, 0)
	if err != nil {
		switch {
		case errors.Is(err, unix.ENOENT):
			return nil, ErrNotPresent
		case errors.Is(err, unix.ELOOP):
			return nil, codes.Wrap(codes.Symlink, fmt.Errorf("%s is a symbolic link", name))
		}
		return nil, codes.Wrap(codes.InvalidFile, fmt.Errorf("open %s: %w", name, err))
	}
	f := os.NewFile(uintptr(fd), name)
	defer f.Close()
	var st unix.Stat_t
	if err := unix.Fstat(fd, &st); err != nil {
		return nil, codes.Wrap(codes.InvalidFile, err)
	}
	if st.Mode&unix.S_IFMT != unix.S_IFREG {
		return nil, codes.Wrap(codes.InvalidFile, fmt.Errorf("%s is not a regular file", name))
	}
	owned := false
	for _, uid := range Owners {
		if st.Uid == uid {
			owned = true
		}
	}
	if !owned {
		return nil, codes.Wrap(codes.WrongOwner, fmt.Errorf("%s belongs to uid %d", name, st.Uid))
	}
	if st.Size > MaxInSize {
		return nil, codes.Wrap(codes.InvalidFile, fmt.Errorf("%s is larger than %d bytes", name, MaxInSize))
	}
	b, err := io.ReadAll(io.LimitReader(f, MaxInSize+1))
	if err != nil {
		return nil, codes.Wrap(codes.InvalidFile, err)
	}
	if len(b) > MaxInSize {
		return nil, codes.Wrap(codes.InvalidFile, fmt.Errorf("%s is larger than %d bytes", name, MaxInSize))
	}
	return b, nil
}

type wireWindow struct {
	Start *string `json:"start"`
	End   *string `json:"end"`
}

type wireSettings struct {
	Schema              *int        `json:"schema"`
	Seq                 *uint64     `json:"seq"`
	Channel             *string     `json:"channel"`
	Window              *wireWindow `json:"window"`
	Timezone            *string     `json:"timezone"`
	SecurityImmediately *bool       `json:"securityImmediately"`
	OSUpdates           *bool       `json:"osUpdates"`
	OSReboot            *bool       `json:"osReboot"`
}

type wireRequest struct {
	Schema *int    `json:"schema"`
	Seq    *uint64 `json:"seq"`
	At     *string `json:"at"`
	Action *string `json:"action"`
}

func decode(b []byte, v any) error {
	if err := strictjson.Unmarshal(b, v); err != nil {
		return codes.Wrap(codes.InvalidFile, err)
	}
	if err := strictjson.Required(v); err != nil {
		return codes.Wrap(codes.InvalidFile, err)
	}
	return nil
}

// ParseSettings decodes and validates control/in/settings.json.
func ParseSettings(b []byte) (uint64, settings.Settings, error) {
	var w wireSettings
	if err := decode(b, &w); err != nil {
		return 0, settings.Settings{}, err
	}
	if *w.Schema != 1 {
		return 0, settings.Settings{}, codes.Wrap(codes.InvalidFile, fmt.Errorf("schema %d", *w.Schema))
	}
	if err := CheckSeq(*w.Seq, *w.Seq); err != nil {
		return 0, settings.Settings{}, err
	}
	s := settings.Settings{
		Channel:             *w.Channel,
		Window:              settings.Window{Start: *w.Window.Start, End: *w.Window.End},
		Timezone:            *w.Timezone,
		SecurityImmediately: *w.SecurityImmediately,
		OSUpdates:           *w.OSUpdates,
		OSReboot:            *w.OSReboot,
	}
	if err := s.Validate(); err != nil {
		return 0, settings.Settings{}, codes.Wrap(codes.InvalidValue, err)
	}
	return *w.Seq, s, nil
}

// Request is a validated control/in/request.json.
type Request struct {
	Seq    uint64
	At     time.Time
	Action string
}

// ParseRequest decodes and validates control/in/request.json.
func ParseRequest(b []byte) (Request, error) {
	var w wireRequest
	if err := decode(b, &w); err != nil {
		return Request{}, err
	}
	if *w.Schema != 1 {
		return Request{}, codes.Wrap(codes.InvalidFile, fmt.Errorf("schema %d", *w.Schema))
	}
	if err := CheckSeq(*w.Seq, *w.Seq); err != nil {
		return Request{}, err
	}
	switch *w.Action {
	case ActionCheck, ActionUpdate, ActionRollback, ActionRestart, ActionReboot:
	default:
		return Request{}, codes.Wrap(codes.InvalidValue, fmt.Errorf("unknown action %q", *w.Action))
	}
	if !strings.HasSuffix(*w.At, "Z") || len(*w.At) > 40 {
		return Request{}, codes.Wrap(codes.InvalidValue, errors.New("at must be an RFC 3339 time in UTC"))
	}
	at, err := time.Parse(time.RFC3339Nano, *w.At)
	if err != nil {
		return Request{}, codes.Wrap(codes.InvalidValue, errors.New("at must be an RFC 3339 time in UTC"))
	}
	return Request{Seq: *w.Seq, At: at, Action: *w.Action}, nil
}

// Fresh reports whether a request may run at now: not older than ten
// minutes and not more than two minutes ahead.
func (r Request) Fresh(now time.Time) bool {
	return !r.At.Before(now.Add(-MaxRequestAge)) && !r.At.After(now.Add(MaxRequestAhead))
}

// IsMutating reports whether the action counts against the hourly limit.
func IsMutating(action string) bool {
	switch action {
	case ActionUpdate, ActionRollback, ActionRestart, ActionReboot:
		return true
	}
	return false
}

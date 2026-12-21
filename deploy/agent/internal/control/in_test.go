package control

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
)

const goodSettings = `{"schema":1,"seq":3,"channel":"beta","window":{"start":"22:00","end":"02:00"},"timezone":"Europe/Berlin","securityImmediately":true,"osUpdates":false,"osReboot":true}`

const goodRequest = `{"schema":1,"seq":7,"at":"2026-12-21T10:00:00.123Z","action":"update"}`

// allowMe lets the current user own test files, as uid 1001 or root would.
func allowMe(t *testing.T) {
	t.Helper()
	old := Owners
	Owners = append([]uint32{uint32(os.Getuid())}, old...)
	t.Cleanup(func() { Owners = old })
}

func write(t *testing.T, dir, name, body string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func codeOf(err error) codes.Code {
	return codes.Of(err)
}

func TestReadInGood(t *testing.T) {
	allowMe(t)
	dir := t.TempDir()
	write(t, dir, SettingsName, goodSettings)
	b, err := ReadIn(dir, SettingsName)
	if err != nil {
		t.Fatal(err)
	}
	seq, s, err := ParseSettings(b)
	if err != nil {
		t.Fatal(err)
	}
	if seq != 3 || s.Channel != "beta" || s.Window.Start != "22:00" || s.Timezone != "Europe/Berlin" || s.OSUpdates || !s.OSReboot {
		t.Fatalf("decoded %d %+v", seq, s)
	}
}

func TestReadInMissing(t *testing.T) {
	if _, err := ReadIn(t.TempDir(), SettingsName); !errors.Is(err, ErrNotPresent) {
		t.Fatalf("got %v", err)
	}
}

func TestReadInSymlink(t *testing.T) {
	allowMe(t)
	dir := t.TempDir()
	target := filepath.Join(t.TempDir(), "x.json")
	os.WriteFile(target, []byte(goodSettings), 0o600)
	if err := os.Symlink(target, filepath.Join(dir, SettingsName)); err != nil {
		t.Fatal(err)
	}
	if _, err := ReadIn(dir, SettingsName); codeOf(err) != codes.Symlink {
		t.Fatalf("symlink read: %v", err)
	}
}

func TestReadInDirectorySymlink(t *testing.T) {
	allowMe(t)
	real := t.TempDir()
	write(t, real, SettingsName, goodSettings)
	link := filepath.Join(t.TempDir(), "in")
	os.Symlink(real, link)
	if _, err := ReadIn(link, SettingsName); err == nil {
		t.Fatal("followed a symlinked directory")
	}
}

func TestReadInOversize(t *testing.T) {
	allowMe(t)
	dir := t.TempDir()
	write(t, dir, SettingsName, goodSettings+strings.Repeat(" ", MaxInSize))
	if _, err := ReadIn(dir, SettingsName); codeOf(err) != codes.InvalidFile {
		t.Fatalf("oversize: %v", err)
	}
}

func TestReadInFIFO(t *testing.T) {
	allowMe(t)
	dir := t.TempDir()
	if err := syscall.Mkfifo(filepath.Join(dir, RequestName), 0o600); err != nil {
		t.Skip(err)
	}
	done := make(chan error, 1)
	go func() { _, err := ReadIn(dir, RequestName); done <- err }()
	select {
	case err := <-done:
		if codeOf(err) != codes.InvalidFile {
			t.Fatalf("fifo: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("reading a FIFO blocked")
	}
}

func TestReadInWrongOwner(t *testing.T) {
	old := Owners
	Owners = []uint32{uint32(os.Getuid()) + 4242}
	t.Cleanup(func() { Owners = old })
	dir := t.TempDir()
	write(t, dir, SettingsName, goodSettings)
	if _, err := ReadIn(dir, SettingsName); codeOf(err) != codes.WrongOwner {
		t.Fatalf("wrong owner: %v", err)
	}
}

func TestParseSettingsRejects(t *testing.T) {
	cases := map[string]struct {
		body string
		code codes.Code
	}{
		"unknown field":  {strings.Replace(goodSettings, `"osReboot":true`, `"osReboot":true,"image":"evil"`, 1), codes.InvalidFile},
		"duplicate key":  {strings.Replace(goodSettings, `"seq":3`, `"seq":3,"seq":4`, 1), codes.InvalidFile},
		"case":           {strings.Replace(goodSettings, `"channel"`, `"Channel"`, 1), codes.InvalidFile},
		"missing field":  {strings.Replace(goodSettings, `,"osReboot":true`, ``, 1), codes.InvalidFile},
		"null field":     {strings.Replace(goodSettings, `"osReboot":true`, `"osReboot":null`, 1), codes.InvalidFile},
		"trailing data":  {goodSettings + `{}`, codes.InvalidFile},
		"wrong type":     {strings.Replace(goodSettings, `"seq":3`, `"seq":"3"`, 1), codes.InvalidFile},
		"negative seq":   {strings.Replace(goodSettings, `"seq":3`, `"seq":-3`, 1), codes.InvalidFile},
		"bad enum":       {strings.Replace(goodSettings, `"beta"`, `"nightly"`, 1), codes.InvalidValue},
		"bad zone":       {strings.Replace(goodSettings, `Europe/Berlin`, `Mars/Olympus`, 1), codes.InvalidValue},
		"zone charset":   {strings.Replace(goodSettings, `Europe/Berlin`, `../../etc/x`, 1), codes.InvalidValue},
		"short window":   {strings.Replace(goodSettings, `"end":"02:00"`, `"end":"22:15"`, 1), codes.InvalidValue},
		"bad clock":      {strings.Replace(goodSettings, `"22:00"`, `"25:00"`, 1), codes.InvalidValue},
		"schema":         {strings.Replace(goodSettings, `"schema":1`, `"schema":2`, 1), codes.InvalidFile},
		"seq zero":       {strings.Replace(goodSettings, `"seq":3`, `"seq":0`, 1), codes.InvalidValue},
		"nested unknown": {strings.Replace(goodSettings, `"end":"02:00"`, `"end":"02:00","tz":"x"`, 1), codes.InvalidFile},
		"invalid utf8":   {strings.Replace(goodSettings, `Europe/Berlin`, "Europe/\xff", 1), codes.InvalidFile},
		"not an object":  {`[1]`, codes.InvalidFile},
		"empty":          {``, codes.InvalidFile},
	}
	for name, c := range cases {
		_, _, err := ParseSettings([]byte(c.body))
		if codeOf(err) != c.code {
			t.Errorf("%s: got %v, want %s", name, err, c.code)
		}
	}
}

func TestParseRequest(t *testing.T) {
	r, err := ParseRequest([]byte(goodRequest))
	if err != nil {
		t.Fatal(err)
	}
	if r.Seq != 7 || r.Action != "update" {
		t.Fatalf("%+v", r)
	}
	bad := map[string]string{
		"bad action":     strings.Replace(goodRequest, `"update"`, `"shell"`, 1),
		"local time":     strings.Replace(goodRequest, `.123Z`, `+02:00`, 1),
		"not a time":     strings.Replace(goodRequest, `2026-12-21T10:00:00.123Z`, `yesterday Z`, 1),
		"unknown field":  strings.Replace(goodRequest, `}`, `,"version":"1.0.0"}`, 1),
		"duplicate":      strings.Replace(goodRequest, `"action":"update"`, `"action":"check","action":"update"`, 1),
		"float seq":      strings.Replace(goodRequest, `"seq":7`, `"seq":7.0`, 1),
		"missing action": strings.Replace(goodRequest, `,"action":"update"`, ``, 1),
	}
	for name, body := range bad {
		if _, err := ParseRequest([]byte(body)); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

func TestRequestFresh(t *testing.T) {
	now := time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC)
	for _, c := range []struct {
		at    time.Time
		fresh bool
	}{
		{now, true},
		{now.Add(-9 * time.Minute), true},
		{now.Add(-11 * time.Minute), false},
		{now.Add(time.Minute), true},
		{now.Add(3 * time.Minute), false},
	} {
		if got := (Request{At: c.at}).Fresh(now); got != c.fresh {
			t.Errorf("at %s: fresh=%v", c.at.Sub(now), got)
		}
	}
}

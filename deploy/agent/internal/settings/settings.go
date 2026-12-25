// Package settings holds the updater settings (channel, maintenance window,
// time zone, security and OS options) and the maintenance window logic.
package settings

import (
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"time"
)

const (
	ChannelStable = "stable"
	ChannelBeta   = "beta"
	ChannelOff    = "off"

	// MinWindow and MaxWindow bound the window length.
	MinWindow = 30 * time.Minute
	MaxWindow = 23 * time.Hour
)

// Window is a daily maintenance window in wall-clock time. End before
// Start wraps past midnight.
type Window struct {
	Start string `json:"start"`
	End   string `json:"end"`
}

// Settings are the effective updater settings. The same fields appear in
// control/in/settings.json (plus schema and seq) and in status.json.
type Settings struct {
	Channel             string `json:"channel"`
	Window              Window `json:"window"`
	Timezone            string `json:"timezone"`
	SecurityImmediately bool   `json:"securityImmediately"`
	OSUpdates           bool   `json:"osUpdates"`
	OSReboot            bool   `json:"osReboot"`
}

// Default is what a fresh install runs with until someone changes it.
func Default() Settings {
	return Settings{
		Channel:             ChannelStable,
		Window:              Window{Start: "03:00", End: "05:00"},
		Timezone:            "local",
		SecurityImmediately: true,
		OSUpdates:           true,
		OSReboot:            true,
	}
}

var (
	clockRe = regexp.MustCompile(`^([01][0-9]|2[0-3]):([0-5][0-9])$`)
	zoneRe  = regexp.MustCompile(`^[A-Za-z0-9_+/-]{1,64}$`)
)

// ParseClock parses "HH:MM" into minutes after midnight.
func ParseClock(s string) (int, error) {
	m := clockRe.FindStringSubmatch(s)
	if m == nil {
		return 0, fmt.Errorf("%q is not a time as HH:MM", s)
	}
	h, _ := strconv.Atoi(m[1])
	mm, _ := strconv.Atoi(m[2])
	return h*60 + mm, nil
}

// Length is the window's wall-clock length.
func (w Window) Length() (time.Duration, error) {
	s, err := ParseClock(w.Start)
	if err != nil {
		return 0, err
	}
	e, err := ParseClock(w.End)
	if err != nil {
		return 0, err
	}
	d := (e - s + 1440) % 1440
	return time.Duration(d) * time.Minute, nil
}

// Validate checks the window bounds.
func (w Window) Validate() error {
	d, err := w.Length()
	if err != nil {
		return err
	}
	if d < MinWindow || d > MaxWindow {
		return errors.New("the window must be between 30 minutes and 23 hours long")
	}
	return nil
}

// LoadZone resolves "local" or an IANA name.
func LoadZone(name string) (*time.Location, error) {
	if name == "local" {
		return time.Local, nil
	}
	if !zoneRe.MatchString(name) {
		return nil, fmt.Errorf("%q is not a time zone name", name)
	}
	if name == "Local" {
		return nil, fmt.Errorf("write the local zone as \"local\"")
	}
	loc, err := time.LoadLocation(name)
	if err != nil {
		return nil, fmt.Errorf("unknown time zone %q", name)
	}
	return loc, nil
}

// Validate checks every field.
func (s Settings) Validate() error {
	switch s.Channel {
	case ChannelStable, ChannelBeta, ChannelOff:
	default:
		return fmt.Errorf("channel must be stable, beta or off, not %q", s.Channel)
	}
	if err := s.Window.Validate(); err != nil {
		return err
	}
	if _, err := LoadZone(s.Timezone); err != nil {
		return err
	}
	return nil
}

// Location returns the settings' time zone. Settings are validated before
// they are stored, so this falls back to local time only for a zone that
// disappeared from the system's database.
func (s Settings) Location() *time.Location {
	loc, err := LoadZone(s.Timezone)
	if err != nil {
		return time.Local
	}
	return loc
}

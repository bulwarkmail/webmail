package settings

import (
	"testing"
	"time"
)

func mustZone(t *testing.T, name string) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation(name)
	if err != nil {
		t.Skipf("zone %s not available: %v", name, err)
	}
	return loc
}

func TestWindowValidate(t *testing.T) {
	cases := []struct {
		w  Window
		ok bool
	}{
		{Window{"03:00", "05:00"}, true},
		{Window{"23:30", "00:00"}, true},  // 30 min, wraps
		{Window{"23:45", "00:00"}, false}, // 15 min
		{Window{"03:00", "03:00"}, false}, // zero
		{Window{"03:00", "02:00"}, true},  // 23 h
		{Window{"03:00", "02:15"}, false}, // 23 h 15
		{Window{"3:00", "05:00"}, false},
		{Window{"24:00", "05:00"}, false},
		{Window{"03:60", "05:00"}, false},
	}
	for _, c := range cases {
		if err := c.w.Validate(); (err == nil) != c.ok {
			t.Errorf("%v: err=%v, want ok=%v", c.w, err, c.ok)
		}
	}
}

func TestWindowWrapsPastMidnight(t *testing.T) {
	loc := mustZone(t, "Europe/Berlin")
	w := Window{"23:00", "01:30"}
	at := func(d, h, m int) time.Time { return time.Date(2026, 6, d, h, m, 0, 0, loc) }
	for _, c := range []struct {
		t  time.Time
		in bool
	}{
		{at(10, 22, 59), false},
		{at(10, 23, 0), true},
		{at(11, 0, 15), true},
		{at(11, 1, 29), true},
		{at(11, 1, 30), false},
		{at(11, 12, 0), false},
	} {
		if got := w.Contains(c.t, loc); got != c.in {
			t.Errorf("%s: in=%v want %v", c.t, got, c.in)
		}
	}
	if got := w.EarliestFrom(at(11, 12, 0), loc); !got.Equal(at(11, 23, 0)) {
		t.Errorf("next start = %s", got)
	}
	if got := w.EarliestFrom(at(11, 0, 30), loc); !got.Equal(at(11, 0, 30)) {
		t.Errorf("inside the window the earliest time is now, got %s", got)
	}
}

func TestWindowTimeZone(t *testing.T) {
	tokyo := mustZone(t, "Asia/Tokyo")
	w := Window{"03:00", "04:00"}
	// 03:30 in Tokyo is 18:30 UTC the day before.
	in := time.Date(2026, 3, 1, 18, 30, 0, 0, time.UTC)
	if !w.Contains(in, tokyo) {
		t.Fatalf("18:30 UTC is 03:30 JST and inside the window")
	}
	if w.Contains(in, time.UTC) {
		t.Fatalf("18:30 UTC is outside 03:00-04:00 UTC")
	}
}

func TestWindowDST(t *testing.T) {
	loc := mustZone(t, "Europe/Berlin")
	w := Window{"02:00", "04:00"}
	// Spring forward: 2026-03-29 02:00 CET becomes 03:00 CEST. The window
	// still happens, from 03:00 CEST to 04:00 CEST.
	spring := time.Date(2026, 3, 29, 1, 30, 0, 0, time.UTC) // 03:30 CEST
	if !w.Contains(spring, loc) {
		t.Fatalf("03:30 CEST on the spring-forward day is inside 02:00-04:00")
	}
	sp, _ := w.Current(time.Date(2026, 3, 28, 12, 0, 0, 0, loc), loc)
	if d := sp.End.Sub(sp.Start); d <= 0 || d > 2*time.Hour {
		t.Fatalf("spring-forward window lasts %s", d)
	}
	// Fall back: 02:30 happens twice on 2026-10-25; both are inside.
	first := time.Date(2026, 10, 25, 0, 30, 0, 0, time.UTC)  // 02:30 CEST
	second := time.Date(2026, 10, 25, 1, 30, 0, 0, time.UTC) // 02:30 CET
	if !w.Contains(first, loc) || !w.Contains(second, loc) {
		t.Fatalf("both 02:30 on the fall-back day are inside the window")
	}
	// The day after spring forward, the window is at 02:00 CEST again.
	next := w.EarliestFrom(time.Date(2026, 3, 29, 12, 0, 0, 0, loc), loc)
	if want := time.Date(2026, 3, 30, 2, 0, 0, 0, loc); !next.Equal(want) {
		t.Fatalf("next window %s, want %s", next, want)
	}
}

func TestSettingsValidateZone(t *testing.T) {
	s := Default()
	for _, z := range []string{"local", "UTC", "Europe/Berlin"} {
		s.Timezone = z
		if err := s.Validate(); err != nil {
			t.Errorf("%s: %v", z, err)
		}
	}
	for _, z := range []string{"Mars/Base", "../etc/passwd", "Europe/Berlin ", "", "Local"} {
		s.Timezone = z
		if err := s.Validate(); err == nil {
			t.Errorf("%q accepted", z)
		}
	}
}

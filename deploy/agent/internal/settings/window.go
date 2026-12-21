package settings

import "time"

// Span is one occurrence of the window as real instants.
type Span struct {
	Start, End time.Time
}

// occurrence is the window that starts on the given local calendar day.
// time.Date normalises a wall-clock time that a DST change skips, so a
// window starting at 02:30 on the spring-forward day starts at 03:30. A
// wall-clock time that happens twice (fall back) starts at its first and
// ends at its second instance. An occurrence that a DST change squeezes to
// nothing is dropped.
func (w Window) occurrence(y int, m time.Month, d int, loc *time.Location) (Span, bool) {
	s, err := ParseClock(w.Start)
	if err != nil {
		return Span{}, false
	}
	e, err := ParseClock(w.End)
	if err != nil {
		return Span{}, false
	}
	start := wall(time.Date(y, m, d, s/60, s%60, 0, 0, loc), loc, -1)
	endDay := d
	if e <= s {
		endDay++
	}
	end := wall(time.Date(y, m, endDay, e/60, e%60, 0, 0, loc), loc, +1)
	if !end.After(start) {
		return Span{}, false
	}
	return Span{Start: start, End: end}, true
}

// spans returns the occurrences that start on the local days from two days
// before t to two days after it, in order.
func (w Window) spans(t time.Time, loc *time.Location) []Span {
	lt := t.In(loc)
	var out []Span
	for off := -2; off <= 2; off++ {
		if sp, ok := w.occurrence(lt.Year(), lt.Month(), lt.Day()+off, loc); ok {
			out = append(out, sp)
		}
	}
	return out
}

// Contains reports whether t falls inside an occurrence of the window.
func (w Window) Contains(t time.Time, loc *time.Location) bool {
	for _, sp := range w.spans(t, loc) {
		if !t.Before(sp.Start) && t.Before(sp.End) {
			return true
		}
	}
	return false
}

// Current returns the occurrence that contains t, or the next one that
// starts after t.
func (w Window) Current(t time.Time, loc *time.Location) (Span, bool) {
	for _, sp := range w.spans(t, loc) {
		if t.Before(sp.End) {
			return sp, true
		}
	}
	// Only reachable for a window that never occurs; look further ahead.
	return w.Current(t.Add(72*time.Hour), loc)
}

// EarliestFrom returns the first instant at or after t that lies inside the
// window.
func (w Window) EarliestFrom(t time.Time, loc *time.Location) time.Time {
	sp, ok := w.Current(t, loc)
	if !ok {
		return t
	}
	if t.Before(sp.Start) {
		return sp.Start
	}
	return t
}

// wall returns the earliest (dir < 0) or latest (dir > 0) instant that shows
// the same wall-clock time as t. DST shifts are at most two hours.
func wall(t time.Time, loc *time.Location, dir int) time.Time {
	lt := t.In(loc)
	best := t
	for _, d := range []time.Duration{30 * time.Minute, time.Hour, 90 * time.Minute, 2 * time.Hour} {
		c := t.Add(time.Duration(dir) * d).In(loc)
		if c.Year() == lt.Year() && c.YearDay() == lt.YearDay() && c.Hour() == lt.Hour() && c.Minute() == lt.Minute() {
			best = c
		}
	}
	return best
}

// Package plain makes text from outside the agent (container output, file
// names, command errors) safe for a terminal, the journal and a log file.
package plain

import (
	"io"
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

// terminalCodes are colour and cursor sequences (CSI and OSC) that a
// program writes for a terminal.
var terminalCodes = regexp.MustCompile(`\x1b(\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(\x07|\x1b\\)?)`)

// Line drops terminal codes and every other character that doesn't show,
// line breaks among them, keeping tabs.
func Line(s string) string {
	s = terminalCodes.ReplaceAllString(s, "")
	return strings.Map(func(r rune) rune {
		if r == '\t' || unicode.IsGraphic(r) {
			return r
		}
		return -1
	}, s)
}

// Lines cleans every line of s with Line and keeps the line breaks.
func Lines(s string) string {
	parts := strings.Split(s, "\n")
	for i := range parts {
		parts[i] = Line(parts[i])
	}
	return strings.Join(parts, "\n")
}

// Entry cleans a log entry. An entry that has several lines keeps them,
// each marked, so none of them reads as an entry of its own.
func Entry(s string) string {
	return strings.ReplaceAll(Lines(s), "\n", "\n  | ")
}

// Name is a file name for a log entry: as it is, or quoted when it has
// characters that don't show.
func Name(s string) string {
	if Line(s) == s {
		return s
	}
	return strconv.Quote(s)
}

// Writer cleans the lines of each Write before it passes them on. A write
// has to hold whole characters, as one from fmt.Fprintf does.
type Writer struct{ W io.Writer }

func (w Writer) Write(p []byte) (int, error) {
	if _, err := io.WriteString(w.W, Lines(string(p))); err != nil {
		return 0, err
	}
	return len(p), nil
}

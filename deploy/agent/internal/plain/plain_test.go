package plain

import (
	"fmt"
	"strings"
	"testing"
)

func TestLine(t *testing.T) {
	for in, want := range map[string]string{
		"\x1b[34m[INFO ]\x1b[0m 21:47 Using a store \x1b[90m{\"a\":1}\x1b[0m\r": `[INFO ] 21:47 Using a store {"a":1}`,
		"\x1b]8;;https://example.com\x07link\x1b]8;;\x07\tdone":                 "link\tdone",
		"Grüße aus 東京, 5\u00a0€":                                                "Grüße aus 東京, 5\u00a0€",
		"one\ntwo\u2028three":                                                   "onetwothree",
		"\u009b2Ja\u202eb":                                                      "2Jab",
	} {
		if got := Line(in); got != want {
			t.Errorf("Line(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestEntryMarksFurtherLines(t *testing.T) {
	if got, want := Entry("pull failed: denied\n03:00:00 ok"), "pull failed: denied\n  | 03:00:00 ok"; got != want {
		t.Fatalf("%q, want %q", got, want)
	}
}

func TestName(t *testing.T) {
	if got := Name("/app/data/settings/Jörg \"x\".json"); got != "/app/data/settings/Jörg \"x\".json" {
		t.Errorf("an ordinary name changed: %s", got)
	}
	if got := Name("a\nb\x1b[2J"); got != `"a\nb\x1b[2J"` {
		t.Errorf("%s", got)
	}
}

func TestWriter(t *testing.T) {
	var b strings.Builder
	n, err := fmt.Fprintf(Writer{&b}, "FAIL  %s\n", "\x1b[2Jcaddy: no such file")
	if err != nil || n != len("FAIL  \x1b[2Jcaddy: no such file\n") || b.String() != "FAIL  caddy: no such file\n" {
		t.Fatalf("%d %v %q", n, err, b.String())
	}
}

package versionsrv

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/settings"
)

var t0 = time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)

func cand(version, sev string, held bool, after time.Time) string {
	return fmt.Sprintf(`{"version":%q,"commit":null,"releasedAt":"2026-12-01T00:00:00Z","severity":%q,"advisory":null,"held":%v,"autoInstallAfter":%q}`,
		version, sev, held, after.Format(time.RFC3339))
}

func body(channel string, cands ...string) string {
	return fmt.Sprintf(`{"schema":2,"channel":%q,"checkedAt":"2026-12-21T12:00:00Z","candidates":[%s],"agent":{"version":"1.24.1"}}`,
		channel, strings.Join(cands, ","))
}

func mustParse(t *testing.T, b, channel string) *Response {
	t.Helper()
	r, err := Parse([]byte(b), channel)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func TestParseRejects(t *testing.T) {
	good := body("stable", cand("1.24.1", "normal", false, t0))
	if _, err := Parse([]byte(good), "stable"); err != nil {
		t.Fatal(err)
	}
	many := make([]string, 51)
	for i := range many {
		many[i] = cand(fmt.Sprintf("1.%d.0", 25+i), "normal", false, t0)
	}
	bad := map[string]string{
		"other channel":   body("beta", cand("1.24.1", "normal", false, t0)),
		"bad version":     body("stable", cand("1.24", "normal", false, t0)),
		"v prefix":        body("stable", cand("v1.24.1", "normal", false, t0)),
		"leading zero":    body("stable", cand("1.024.1", "normal", false, t0)),
		"bad severity":    body("stable", cand("1.24.1", "critical", false, t0)),
		"bad time":        strings.Replace(good, `"releasedAt":"2026-12-01T00:00:00Z"`, `"releasedAt":"yesterday"`, 1),
		"bad commit":      strings.Replace(good, `"commit":null`, `"commit":"abc"`, 1),
		"unknown field":   strings.Replace(good, `"held":false`, `"held":false,"image":"evil/x"`, 1),
		"duplicate":       strings.Replace(good, `"held":false`, `"held":false,"held":true`, 1),
		"schema 1":        strings.Replace(good, `"schema":2`, `"schema":1`, 1),
		"too many":        body("stable", many...),
		"twice":           body("stable", cand("1.24.1", "normal", false, t0), cand("1.24.1", "normal", false, t0)),
		"advisory ctrl":   strings.Replace(good, `"advisory":null`, `"advisory":"a\u001bb"`, 1),
		"agent version":   strings.Replace(good, `{"version":"1.24.1"}}`, `{"version":"latest"}}`, 1),
		"trailing":        good + " {}",
		"oversize":        good + strings.Repeat(" ", MaxBody),
		"missing agent":   strings.Replace(good, `,"agent":{"version":"1.24.1"}`, ``, 1),
		"beta, no commit": body("beta", cand("1.25.0-beta.1", "normal", false, t0)),
	}
	for name, b := range bad {
		if _, err := Parse([]byte(b), map[bool]string{true: "beta", false: "stable"}[strings.Contains(name, "beta")]); codes.Of(err) != codes.VersionServerInvalid {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// The live server sends a null agent version until a release carries the
// agent's binaries.
func TestParseTakesAnAnswerWithoutAnAgentRelease(t *testing.T) {
	b := strings.Replace(body("stable", cand("1.24.1", "normal", false, t0)), `{"version":"1.24.1"}}`, `{"version":null}}`, 1)
	r := mustParse(t, b, "stable")
	if r.AgentVersion != "" || len(r.Candidates) != 1 {
		t.Fatalf("%+v", r)
	}
}

func installed(v string, skipped ...string) Installed {
	in := Installed{Channel: "stable", Version: v, Skipped: map[string]bool{}}
	for _, s := range skipped {
		in.Skipped[s] = true
	}
	return in
}

func TestAutoTarget(t *testing.T) {
	past, future := t0.Add(-time.Hour), t0.Add(47*time.Hour)
	cases := []struct {
		name  string
		cands []string
		in    Installed
		want  string
		sec   bool
	}{
		{"newest due", []string{cand("1.24.1", "normal", false, past), cand("1.24.2", "normal", false, past)}, installed("1.24.0"), "1.24.2", false},
		{"held skipped over", []string{cand("1.24.1", "normal", false, past), cand("1.24.2", "normal", true, past)}, installed("1.24.0"), "1.24.1", false},
		{"delay not passed", []string{cand("1.24.1", "normal", false, past), cand("1.24.2", "normal", false, future)}, installed("1.24.0"), "1.24.1", false},
		{"nothing due", []string{cand("1.24.1", "normal", false, future)}, installed("1.24.0"), "", false},
		{"no downgrade", []string{cand("1.23.9", "normal", false, past), cand("1.24.0", "security", false, past)}, installed("1.24.0"), "", false},
		{"skipped", []string{cand("1.24.1", "normal", false, past), cand("1.24.2", "normal", false, past)}, installed("1.24.0", "1.24.2"), "1.24.1", false},
		{"includes security", []string{cand("1.24.1", "security", false, past), cand("1.24.2", "normal", false, past)}, installed("1.24.0"), "1.24.2", true},
		{"semver not list order", []string{cand("1.25.0", "normal", false, past), cand("1.24.9", "normal", false, past)}, installed("1.24.0"), "1.25.0", false},
	}
	for _, c := range cases {
		r := mustParse(t, body("stable", c.cands...), "stable")
		p := Auto(r, c.in, t0)
		got := ""
		if p != nil {
			got = p.Version
		}
		if got != c.want {
			t.Errorf("%s: got %q want %q", c.name, got, c.want)
		}
		if p != nil && p.Security != c.sec {
			t.Errorf("%s: security=%v", c.name, p.Security)
		}
	}
}

func TestNowIgnoresDelayButNotHold(t *testing.T) {
	r := mustParse(t, body("stable",
		cand("1.24.1", "normal", false, t0.Add(48*time.Hour)),
		cand("1.24.2", "normal", true, t0.Add(-time.Hour)),
	), "stable")
	p := Now(r, installed("1.24.0"))
	if p == nil || p.Version != "1.24.1" {
		t.Fatalf("got %+v", p)
	}
}

func TestFind(t *testing.T) {
	r := mustParse(t, body("stable",
		cand("1.24.1", "normal", false, t0),
		cand("1.24.2", "normal", true, t0),
	), "stable")
	in := installed("1.24.0", "1.24.1")
	if _, err := Find(r, in, "1.24.1", false); codes.Of(err) != codes.Skipped {
		t.Fatalf("skipped without force: %v", err)
	}
	if p, err := Find(r, in, "1.24.1", true); err != nil || p.Version != "1.24.1" {
		t.Fatalf("force: %v", err)
	}
	if _, err := Find(r, in, "1.24.2", true); codes.Of(err) != codes.Held {
		t.Fatalf("held: %v", err)
	}
	if _, err := Find(r, in, "9.9.9", true); codes.Of(err) != codes.UnknownVersion {
		t.Fatalf("unknown: %v", err)
	}
}

func TestBetaOrderAndKey(t *testing.T) {
	c1 := strings.Replace(cand("1.25.0-beta", "normal", false, t0), `"commit":null`, `"commit":"`+strings.Repeat("a", 40)+`"`, 1)
	c2 := strings.Replace(cand("1.24.9-beta", "normal", false, t0), `"commit":null`, `"commit":"`+strings.Repeat("b", 40)+`"`, 1)
	r := mustParse(t, body("beta", c1, c2), "beta")
	in := Installed{Channel: "beta", Version: "1.25.0-beta", Skipped: map[string]bool{}}
	p := Auto(r, in, t0)
	if p == nil || p.Commit[0] != 'b' {
		t.Fatalf("beta must follow the server's order, got %+v", p)
	}
	in.Skipped["sha-bbbbbbb"] = true
	if p := Auto(r, in, t0); p == nil || p.Commit[0] != 'a' {
		t.Fatalf("beta skip by commit, got %+v", p)
	}
}

func TestInstallAt(t *testing.T) {
	s := settings.Default()
	s.Timezone = "UTC"
	s.Window = settings.Window{Start: "03:00", End: "05:00"}
	p := &Pick{Candidate: Candidate{Version: "1.24.1", AutoInstallAfter: t0.Add(-time.Hour)}}
	at := InstallAt(p, s, t0)
	if want := time.Date(2026, 12, 22, 3, 0, 0, 0, time.UTC); !at.Equal(want) {
		t.Fatalf("normal release at %s, want %s", at, want)
	}
	p.Security = true
	if at := InstallAt(p, s, t0); !at.Equal(t0) {
		t.Fatalf("security outside the window at %s, want now", at)
	}
	s.SecurityImmediately = false
	if at := InstallAt(p, s, t0); at.Equal(t0) {
		t.Fatalf("security waits for the window without securityImmediately")
	}
	s.Channel = "off"
	if InstallAt(p, s, t0) != nil {
		t.Fatalf("channel off installs nothing automatically")
	}
	s.Channel = "stable"
	p.Security = false
	p.AutoInstallAfter = time.Date(2026, 12, 22, 4, 30, 0, 0, time.UTC)
	if at := InstallAt(p, s, t0); !at.Equal(p.AutoInstallAfter) {
		t.Fatalf("delay ending inside the window: %s", at)
	}
}

type fakeDoer struct {
	status int
	body   string
	url    string
}

func (f *fakeDoer) Do(r *http.Request) (*http.Response, error) {
	f.url = r.URL.String()
	return &http.Response{StatusCode: f.status, Body: io.NopCloser(strings.NewReader(f.body))}, nil
}

func TestFetch(t *testing.T) {
	d := &fakeDoer{status: 200, body: body("stable", cand("1.24.1", "normal", false, t0))}
	c := &Client{Base: "https://version.example", HTTP: d}
	r, err := c.Fetch(context.Background(), "stable", "1.24.0", strings.Repeat("c", 40))
	if err != nil || len(r.Candidates) != 1 {
		t.Fatalf("%v %+v", err, r)
	}
	if d.url != "https://version.example/v2/update?channel=stable&v=1.24.0" {
		t.Fatalf("url %s (commit goes only to beta)", d.url)
	}
	d.status = 503
	if _, err := c.Fetch(context.Background(), "stable", "1.24.0", ""); codes.Of(err) != codes.VersionServerUnreachable {
		t.Fatalf("503: %v", err)
	}
}

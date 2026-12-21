// Package versionsrv asks the version server which webmail and agent
// versions exist and picks what to install. The answer is remote input and
// is validated as strictly as the files in control/in.
package versionsrv

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"time"
	"unicode"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/semver"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/strictjson"
)

const (
	MaxBody       = 64 << 10
	MaxCandidates = 50
	MaxAdvisory   = 2048

	SeverityNormal   = "normal"
	SeveritySecurity = "security"
)

var commitRe = regexp.MustCompile(`^[0-9a-f]{40}$`)

// Candidate is one version newer than the running one.
type Candidate struct {
	Version          string
	Commit           string // empty when the server sent null
	ReleasedAt       time.Time
	Severity         string
	Advisory         *string
	Held             bool
	AutoInstallAfter time.Time
}

// Response is a validated answer.
type Response struct {
	Channel      string
	CheckedAt    time.Time
	Candidates   []Candidate // oldest first
	AgentVersion string      // empty while no release has an agent
}

type wireCandidate struct {
	Version          *string `json:"version"`
	Commit           *string `json:"commit" optional:"true"`
	ReleasedAt       *string `json:"releasedAt"`
	Severity         *string `json:"severity"`
	Advisory         *string `json:"advisory" optional:"true"`
	Held             *bool   `json:"held"`
	AutoInstallAfter *string `json:"autoInstallAfter"`
}

// The version is null until a release carries the agent's binaries.
type wireAgent struct {
	Version *string `json:"version" optional:"true"`
}

type wireResponse struct {
	Schema     *int             `json:"schema"`
	Channel    *string          `json:"channel"`
	CheckedAt  *string          `json:"checkedAt"`
	Candidates *[]wireCandidate `json:"candidates"`
	Agent      *wireAgent       `json:"agent"`
}

func invalid(format string, a ...any) error {
	return codes.Wrap(codes.VersionServerInvalid, fmt.Errorf(format, a...))
}

func parseTime(s string) (time.Time, bool) {
	if len(s) > 40 {
		return time.Time{}, false
	}
	t, err := time.Parse(time.RFC3339Nano, s)
	return t, err == nil
}

func cleanText(s string) bool {
	if len(s) > MaxAdvisory {
		return false
	}
	for _, r := range s {
		if r == unicode.ReplacementChar || (unicode.IsControl(r) && r != '\n') {
			return false
		}
	}
	return true
}

// Parse validates a response body for the given channel.
func Parse(body []byte, channel string) (*Response, error) {
	if len(body) > MaxBody {
		return nil, invalid("body larger than %d bytes", MaxBody)
	}
	var w wireResponse
	if err := strictjson.Unmarshal(body, &w); err != nil {
		return nil, invalid("%v", err)
	}
	if err := strictjson.Required(&w); err != nil {
		return nil, invalid("%v", err)
	}
	if *w.Schema != 2 {
		return nil, invalid("schema %d", *w.Schema)
	}
	if *w.Channel != channel {
		return nil, invalid("answer for channel %q, asked for %q", *w.Channel, channel)
	}
	r := &Response{Channel: channel}
	var ok bool
	if r.CheckedAt, ok = parseTime(*w.CheckedAt); !ok {
		return nil, invalid("checkedAt is not an RFC 3339 time")
	}
	if w.Agent.Version != nil {
		if !semver.Valid(*w.Agent.Version) {
			return nil, invalid("agent version %q", *w.Agent.Version)
		}
		r.AgentVersion = *w.Agent.Version
	}
	if len(*w.Candidates) > MaxCandidates {
		return nil, invalid("%d candidates, at most %d", len(*w.Candidates), MaxCandidates)
	}
	seen := map[string]bool{}
	for i, wc := range *w.Candidates {
		if err := strictjson.Required(&wc); err != nil {
			return nil, invalid("candidate %d: %v", i, err)
		}
		c := Candidate{Version: *wc.Version, Held: *wc.Held, Severity: *wc.Severity}
		if !semver.Valid(c.Version) {
			return nil, invalid("candidate %d: version %q", i, c.Version)
		}
		if wc.Commit != nil {
			if !commitRe.MatchString(*wc.Commit) {
				return nil, invalid("candidate %d: commit is not 40 hex digits", i)
			}
			c.Commit = *wc.Commit
		}
		if channel == "beta" && c.Commit == "" {
			return nil, invalid("candidate %d: a beta candidate needs a commit", i)
		}
		key := Key(channel, c)
		if seen[key] {
			return nil, invalid("candidate %d: %s listed twice", i, key)
		}
		seen[key] = true
		switch c.Severity {
		case SeverityNormal, SeveritySecurity:
		default:
			return nil, invalid("candidate %d: severity %q", i, c.Severity)
		}
		if wc.Advisory != nil {
			if !cleanText(*wc.Advisory) {
				return nil, invalid("candidate %d: advisory text", i)
			}
			a := *wc.Advisory
			c.Advisory = &a
		}
		if c.ReleasedAt, ok = parseTime(*wc.ReleasedAt); !ok {
			return nil, invalid("candidate %d: releasedAt", i)
		}
		if c.AutoInstallAfter, ok = parseTime(*wc.AutoInstallAfter); !ok {
			return nil, invalid("candidate %d: autoInstallAfter", i)
		}
		r.Candidates = append(r.Candidates, c)
	}
	return r, nil
}

// Key names a candidate in the skip list: the version on stable,
// "sha-<7 hex>" on beta, where versions are display only.
func Key(channel string, c Candidate) string {
	if channel == "beta" {
		return "sha-" + c.Commit[:7]
	}
	return c.Version
}

// Doer sends an HTTP request; *http.Client in production.
type Doer interface {
	Do(*http.Request) (*http.Response, error)
}

// Client asks one version server.
type Client struct {
	Base string // https://version.telemetry.bulwarkmail.org
	HTTP Doer
	UA   string
}

// NewHTTPClient is an HTTP client with normal certificate checks that does
// not follow redirects, so an answer never comes from another origin.
func NewHTTPClient() *http.Client {
	return &http.Client{
		Timeout: 30 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return errors.New("redirects are not followed")
		},
	}
}

// Fetch asks for the candidates newer than current on channel. commit is
// sent on beta only.
func (c *Client) Fetch(ctx context.Context, channel, current, commit string) (*Response, error) {
	q := url.Values{}
	q.Set("channel", channel)
	if current == "" {
		current = "0.0.0"
	}
	q.Set("v", current)
	if channel == "beta" && commitRe.MatchString(commit) {
		q.Set("commit", commit)
	}
	u := c.Base + "/v2/update?" + q.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, codes.Wrap(codes.Internal, err)
	}
	req.Header.Set("Accept", "application/json")
	if c.UA != "" {
		req.Header.Set("User-Agent", c.UA)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, codes.Wrap(codes.VersionServerUnreachable, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, codes.Wrap(codes.VersionServerUnreachable, fmt.Errorf("HTTP %d", resp.StatusCode))
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, MaxBody+1))
	if err != nil {
		return nil, codes.Wrap(codes.VersionServerUnreachable, err)
	}
	return Parse(body, channel)
}

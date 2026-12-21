package versionsrv

import (
	"fmt"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/semver"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/settings"
)

// Pick is a chosen candidate.
type Pick struct {
	Candidate
	// Security is true when the candidate or an older one it includes is a
	// security release.
	Security bool
}

// Installed describes the running webmail for target choice.
type Installed struct {
	Channel string // stable or beta: what the running image came from
	Version string
	Skipped map[string]bool
}

// candidates returns the indices of r.Candidates that may be installed at
// all: not held, not skipped and, on stable, newer than the running version.
func candidates(r *Response, in Installed) []int {
	var out []int
	for i, c := range r.Candidates {
		if c.Held || in.Skipped[Key(r.Channel, c)] {
			continue
		}
		if r.Channel == settings.ChannelStable && in.Version != "" && !semver.Less(in.Version, c.Version) {
			continue
		}
		out = append(out, i)
	}
	return out
}

// newest picks from idx: the highest version on stable, the last in the
// server's order on beta.
func newest(r *Response, idx []int) int {
	best := -1
	for _, i := range idx {
		if best < 0 {
			best = i
			continue
		}
		if r.Channel == settings.ChannelBeta {
			best = i
		} else if semver.Less(r.Candidates[best].Version, r.Candidates[i].Version) {
			best = i
		}
	}
	return best
}

// security reports whether any candidate in idx up to and including the
// target is a security release.
func security(r *Response, idx []int, target int) bool {
	for _, i := range idx {
		c := r.Candidates[i]
		upTo := i <= target
		if r.Channel == settings.ChannelStable {
			upTo = !semver.Less(r.Candidates[target].Version, c.Version)
		}
		if upTo && c.Severity == SeveritySecurity {
			return true
		}
	}
	return false
}

// Auto returns the candidate an automatic run installs now, or nil: the
// newest that is not held, not skipped, newer than the running version on
// stable, and whose autoInstallAfter has passed.
func Auto(r *Response, in Installed, now time.Time) *Pick {
	var due []int
	for _, i := range candidates(r, in) {
		if !r.Candidates[i].AutoInstallAfter.After(now) {
			due = append(due, i)
		}
	}
	t := newest(r, due)
	if t < 0 {
		return nil
	}
	return &Pick{Candidate: r.Candidates[t], Security: security(r, due, t)}
}

// Now returns what "update now" installs: the newest candidate that is not
// held or skipped, whatever its autoInstallAfter.
func Now(r *Response, in Installed) *Pick {
	idx := candidates(r, in)
	t := newest(r, idx)
	if t < 0 {
		return nil
	}
	return &Pick{Candidate: r.Candidates[t], Security: security(r, idx, t)}
}

// Find returns the named version ("1.24.1" on stable; the version or
// "sha-<7 hex>" on beta). force retries a skipped version; held versions
// are never installed.
func Find(r *Response, in Installed, version string, force bool) (*Pick, error) {
	for _, c := range r.Candidates {
		if c.Version != version && Key(r.Channel, c) != version {
			continue
		}
		if c.Held {
			return nil, codes.Wrap(codes.Held, fmt.Errorf("the version server holds %s back", version))
		}
		if in.Skipped[Key(r.Channel, c)] && !force {
			return nil, codes.Wrap(codes.Skipped, fmt.Errorf("%s failed before; retry it with --force", version))
		}
		if r.Channel == settings.ChannelStable && in.Version != "" && !semver.Less(in.Version, c.Version) {
			return nil, codes.Wrap(codes.UnknownVersion, fmt.Errorf("%s is not newer than the running %s", version, in.Version))
		}
		return &Pick{Candidate: c, Security: c.Severity == SeveritySecurity}, nil
	}
	return nil, codes.Wrap(codes.UnknownVersion, fmt.Errorf("the version server does not offer %s", version))
}

// InstallAt is when an automatic run installs p: right away for a security
// release with securityImmediately, otherwise at the first moment inside
// the maintenance window once autoInstallAfter has passed. nil on channel
// off.
func InstallAt(p *Pick, s settings.Settings, now time.Time) *time.Time {
	if p == nil || s.Channel == settings.ChannelOff {
		return nil
	}
	from := now
	if p.AutoInstallAfter.After(from) {
		from = p.AutoInstallAfter
	}
	if !(p.Security && s.SecurityImmediately) {
		from = s.Window.EarliestFrom(from, s.Location())
	}
	return &from
}

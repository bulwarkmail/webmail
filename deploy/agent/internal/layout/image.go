package layout

import (
	"encoding/json"
	"fmt"
	"regexp"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/strictjson"
)

// Baked is /etc/bulwark/image.json in a machine image: the webmail image
// the build pulled by digest after verifying its build provenance.
type Baked struct {
	Schema  int       `json:"schema"`
	Version string    `json:"version"`
	Repo    string    `json:"repo"`
	Digest  string    `json:"digest"`
	BuiltAt time.Time `json:"builtAt"`
	// SignedAt and Commit are from the webmail's build provenance; empty in
	// machine images up to 1.26.0.
	SignedAt time.Time `json:"signedAt,omitzero"`
	Commit   string    `json:"commit,omitempty"`
}

var digestRe = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

// LoadBaked reads image.json; nil without error when there is none.
func (p Paths) LoadBaked() (*Baked, error) {
	b, err := ReadRootFile(p.ImageFile(), 16<<10)
	if err != nil {
		if isNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	var bk Baked
	if err := strictjson.Unmarshal(b, &bk); err != nil {
		return nil, fmt.Errorf("image.json: %w", err)
	}
	if bk.Schema != 1 || bk.Version == "" || bk.Repo == "" || !digestRe.MatchString(bk.Digest) {
		return nil, fmt.Errorf("image.json: incomplete")
	}
	return &bk, nil
}

// Ref is the baked image by digest.
func (b *Baked) Ref() string { return b.Repo + "@" + b.Digest }

// FirstbootState is /var/lib/bulwark/firstboot.json: how far the first
// boot got, so a reboot or a crash continues where it stopped, and what it
// could not do (bulwark status shows that).
type FirstbootState struct {
	Schema int `json:"schema"`
	// Done maps each finished step to when it finished.
	Done map[string]time.Time `json:"done"`
	// Answers are the answers in use, once the answers step got them.
	Answers json.RawMessage `json:"answers,omitempty"`
	// UpdatesSince is the first attempt to reach the internet; the wait
	// for it is counted from here, across reboots.
	UpdatesSince *time.Time `json:"updatesSince,omitempty"`
	// Version is the webmail the setup step installs.
	Version        string `json:"version,omitempty"`
	OSUpdated      bool   `json:"osUpdated"`
	WebmailChecked bool   `json:"webmailChecked"`
	// Note says what the first boot could not do, for the admin.
	Note       string     `json:"note,omitempty"`
	FinishedAt *time.Time `json:"finishedAt,omitempty"`
}

// LoadFirstbootState reads the first boot's progress; a fresh state when
// there is none.
func (p Paths) LoadFirstbootState() (*FirstbootState, error) {
	st := &FirstbootState{Schema: 1, Done: map[string]time.Time{}}
	b, err := ReadRootFile(p.FirstbootStateFile(), 256<<10)
	if err != nil {
		if isNotExist(err) {
			return st, nil
		}
		return st, err
	}
	if err := json.Unmarshal(b, st); err != nil {
		return st, fmt.Errorf("%s: %w", p.FirstbootStateFile(), err)
	}
	if st.Done == nil {
		st.Done = map[string]time.Time{}
	}
	return st, nil
}

// FirstbootDoneFile marks a finished first boot; the unit's condition
// looks for it.
func (p Paths) FirstbootDoneFile() string { return p.j("var/lib/bulwark/firstboot.done") }

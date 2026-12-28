package layout

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/strictjson"
)

// Dev is /etc/bulwark/dev.json, for tests only. It must belong to root and
// must not be writable by anyone else. When it is present the agent logs a
// warning at every start and reports "dev": true in status. Every field is
// optional.
type Dev struct {
	StableImage   string `json:"stableImage,omitempty"`
	BetaImage     string `json:"betaImage,omitempty"`
	VersionServer string `json:"versionServer,omitempty"`
	// Repository is the GitHub repository ("owner/name") the signer
	// certificate must come from; the workflow paths are inside it.
	Repository      string `json:"repository,omitempty"`
	ReleaseWorkflow string `json:"releaseWorkflow,omitempty"`
	BranchWorkflow  string `json:"branchWorkflow,omitempty"`
	AgentWorkflow   string `json:"agentWorkflow,omitempty"`
	// AgentRefs replace refs/tags/<version> as the refs an agent binary's
	// attestation may name, for a dry run's binaries (refs/heads/main).
	AgentRefs       []string `json:"agentRefs,omitempty"`
	ReleaseDownload string   `json:"releaseDownload,omitempty"`
	// MailProxyImage, MailProxyRepository and MailProxyWorkflow are the same
	// for the mail proxy.
	MailProxyImage      string `json:"mailProxyImage,omitempty"`
	MailProxyRepository string `json:"mailProxyRepository,omitempty"`
	MailProxyWorkflow   string `json:"mailProxyWorkflow,omitempty"`
	// AllowUnsigned skips the attestation check, for images built locally.
	AllowUnsigned bool `json:"allowUnsigned,omitempty"`
	// CaddyReload replaces `systemctl reload caddy`, for a Caddy that runs
	// in a container during tests.
	CaddyReload []string `json:"caddyReload,omitempty"`
	// ACMECA is the ACME directory URL (https only) that setup writes into
	// the main Caddyfile as acme_ca, for an installer run against Let's
	// Encrypt's staging CA:
	// https://acme-staging-v02.api.letsencrypt.org/directory
	ACMECA string `json:"acmeCA,omitempty"`
	// Timings in seconds, to keep test runs short.
	ReadyTimeout int `json:"readyTimeout,omitempty"`
	ReadyStable  int `json:"readyStable,omitempty"`
	Watch        int `json:"watch,omitempty"`
	StopTimeout  int `json:"stopTimeout,omitempty"`
}

// Config is what the agent runs with: the fixed values, or dev.json's.
type Config struct {
	Dev             bool
	StableImage     string
	BetaImage       string
	VersionServer   string
	Repository      string
	ReleaseWorkflow string
	BranchWorkflow  string
	AgentWorkflow   string
	AgentRefs       []string
	ReleaseDownload string
	AllowUnsigned   bool

	MailProxyImage      string
	MailProxyRepository string
	MailProxyWorkflow   string

	CaddyReload  []string
	ACMECA       string
	ReadyTimeout time.Duration
	ReadyStable  time.Duration
	Watch        time.Duration
	StopTimeout  time.Duration
}

// Production is the configuration without dev.json.
func Production() Config {
	return Config{
		StableImage:     StableImage,
		BetaImage:       BetaImage,
		VersionServer:   VersionServer,
		Repository:      SourceRepository,
		ReleaseWorkflow: ReleaseWorkflow,
		BranchWorkflow:  BranchWorkflow,
		AgentWorkflow:   AgentWorkflow,
		ReleaseDownload: ReleaseDownload,

		MailProxyImage:      MailProxyImage,
		MailProxyRepository: MailProxyRepository,
		MailProxyWorkflow:   MailProxyWorkflow,

		CaddyReload:  []string{"systemctl", "reload", "caddy"},
		ReadyTimeout: 3 * time.Minute,
		ReadyStable:  10 * time.Second,
		Watch:        5 * time.Minute,
		StopTimeout:  90 * time.Second,
	}
}

// LoadConfig returns the production configuration, with dev.json applied
// when it exists.
func (p Paths) LoadConfig() (Config, error) {
	c := Production()
	b, err := ReadRootFile(p.DevFile(), 16<<10)
	if errors.Is(err, os.ErrNotExist) {
		return c, nil
	}
	if err != nil {
		return c, fmt.Errorf("dev.json: %w", err)
	}
	var d Dev
	if err := strictjson.Unmarshal(b, &d); err != nil {
		return c, fmt.Errorf("dev.json: %w", err)
	}
	c.Dev = true
	set := func(dst *string, v string) {
		if v != "" {
			*dst = v
		}
	}
	set(&c.StableImage, d.StableImage)
	set(&c.BetaImage, d.BetaImage)
	set(&c.VersionServer, d.VersionServer)
	set(&c.Repository, d.Repository)
	set(&c.ReleaseWorkflow, d.ReleaseWorkflow)
	set(&c.BranchWorkflow, d.BranchWorkflow)
	set(&c.AgentWorkflow, d.AgentWorkflow)
	set(&c.ReleaseDownload, d.ReleaseDownload)
	set(&c.MailProxyImage, d.MailProxyImage)
	set(&c.MailProxyRepository, d.MailProxyRepository)
	set(&c.MailProxyWorkflow, d.MailProxyWorkflow)
	for _, r := range d.AgentRefs {
		if !strings.HasPrefix(r, "refs/") {
			return c, fmt.Errorf("dev.json: agentRefs: %q is not a ref like refs/heads/main", r)
		}
	}
	c.AgentRefs = d.AgentRefs
	c.AllowUnsigned = d.AllowUnsigned
	if len(d.CaddyReload) > 0 {
		c.CaddyReload = d.CaddyReload
	}
	if d.ACMECA != "" {
		u, err := url.Parse(d.ACMECA)
		if err != nil || u.Scheme != "https" || u.Host == "" || strings.ContainsAny(d.ACMECA, " \t\r\n{}\"#") {
			return c, fmt.Errorf("dev.json: acmeCA must be an https URL")
		}
		c.ACMECA = d.ACMECA
	}
	dur := func(dst *time.Duration, s int) {
		if s > 0 {
			*dst = time.Duration(s) * time.Second
		}
	}
	dur(&c.ReadyTimeout, d.ReadyTimeout)
	dur(&c.ReadyStable, d.ReadyStable)
	dur(&c.Watch, d.Watch)
	dur(&c.StopTimeout, d.StopTimeout)
	u, err := url.Parse(c.VersionServer)
	if err != nil || u.Host == "" {
		return c, fmt.Errorf("dev.json: versionServer is not a URL")
	}
	// Plain HTTP only for a fake server on this machine.
	if u.Scheme != "https" && !(u.Scheme == "http" && IsLoopbackHost(u.Hostname())) {
		return c, fmt.Errorf("dev.json: versionServer must use https (http only on 127.0.0.1)")
	}
	return c, nil
}

// IsLoopbackHost reports whether h names this machine.
func IsLoopbackHost(h string) bool {
	return h == "127.0.0.1" || h == "::1" || h == "localhost"
}

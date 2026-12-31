package setup

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/proxy"
)

func randomHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

// WriteIfChanged writes content to path atomically unless the file
// already has exactly that content and mode. It reports whether it wrote.
func WriteIfChanged(path string, content []byte, mode os.FileMode) (bool, error) {
	if fi, err := os.Lstat(path); err == nil && fi.Mode().IsRegular() && fi.Mode().Perm() == mode {
		if old, err := os.ReadFile(path); err == nil && bytes.Equal(old, content) {
			return false, nil
		}
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return false, err
	}
	if err := control.WriteFileAtomic(path, content, mode); err != nil {
		return false, err
	}
	return true, os.Chmod(path, mode)
}

// MergeDaemonJSON sets "live-restore": true in Docker's daemon.json and
// keeps every other key. It reports whether the file has to change.
func MergeDaemonJSON(existing []byte) ([]byte, bool, error) {
	m := map[string]json.RawMessage{}
	if len(bytes.TrimSpace(existing)) > 0 {
		if err := json.Unmarshal(existing, &m); err != nil {
			return nil, false, fmt.Errorf("/etc/docker/daemon.json is not valid JSON (%v); fix it and run setup again", err)
		}
	}
	if v, ok := m["live-restore"]; ok && string(bytes.TrimSpace(v)) == "true" {
		return existing, false, nil
	}
	m["live-restore"] = json.RawMessage("true")
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b bytes.Buffer
	b.WriteString("{\n")
	for i, k := range keys {
		var v bytes.Buffer
		if err := json.Indent(&v, m[k], "  ", "  "); err != nil {
			return nil, false, err
		}
		kb, _ := json.Marshal(k)
		fmt.Fprintf(&b, "  %s: %s", kb, v.Bytes())
		if i < len(keys)-1 {
			b.WriteString(",")
		}
		b.WriteString("\n")
	}
	b.WriteString("}\n")
	return b.Bytes(), true, nil
}

// EnvVar is one variable of an env file.
type EnvVar struct{ Key, Value string }

var envKeyRe = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

// ParseEnvFile reads a Docker env file (--env-file): KEY=VALUE per line,
// the value taken literally, # comments and blank lines skipped. Of a
// repeated key the last line counts, as it does for Docker.
func ParseEnvFile(b []byte) []EnvVar {
	var out []EnvVar
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimRight(line, "\r")
		t := strings.TrimSpace(line)
		if t == "" || strings.HasPrefix(t, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		k = strings.TrimSpace(k)
		if !ok || !envKeyRe.MatchString(k) {
			continue
		}
		out = SetEnv(out, k, v)
	}
	return out
}

// EnvValue returns a variable's value.
func EnvValue(vars []EnvVar, key string) (string, bool) {
	for i := len(vars) - 1; i >= 0; i-- {
		if vars[i].Key == key {
			return vars[i].Value, true
		}
	}
	return "", false
}

// SetEnv sets or replaces a variable, keeping the order.
func SetEnv(vars []EnvVar, key, value string) []EnvVar {
	for i := range vars {
		if vars[i].Key == key {
			vars[i].Value = value
			return vars
		}
	}
	return append(vars, EnvVar{key, value})
}

// ProxyDepth is TRUSTED_PROXY_DEPTH for the proxy mode: Caddy alone in
// front (1), or the admin's own proxy before Caddy (2). An adopted install
// behind its own proxy had that proxy counted already; Caddy adds one.
func ProxyDepth(mode, current string, adopted bool) string {
	if mode != layout.ProxyLocal {
		return "1"
	}
	if adopted {
		return strconv.Itoa(max(proxyCount(current), 1) + 1)
	}
	return "2"
}

// proxyCount is the whole number TRUSTED_PROXY_DEPTH starts with, or 0. The
// webmail reads it that way: a comment after the value is part of it.
func proxyCount(value string) int {
	s := strings.TrimPrefix(strings.TrimSpace(value), "+")
	end := 0
	for end < len(s) && s[end] >= '0' && s[end] <= '9' {
		end++
	}
	n, err := strconv.Atoi(s[:end])
	if err != nil {
		return 0
	}
	return n
}

// FormatEnvFile writes vars in Docker's env file format. Values with a
// line break can't be written there.
func FormatEnvFile(header string, vars []EnvVar) ([]byte, error) {
	var b strings.Builder
	b.WriteString(header)
	seen := map[string]bool{}
	for _, v := range vars {
		if !envKeyRe.MatchString(v.Key) {
			return nil, fmt.Errorf("%q is not an environment variable name", v.Key)
		}
		if strings.ContainsAny(v.Value, "\n\r") {
			return nil, fmt.Errorf("%s has a line break in its value, which Docker's env file can't hold; put the value in a file and use %s_FILE where the webmail supports it", v.Key, v.Key)
		}
		if seen[v.Key] {
			continue
		}
		seen[v.Key] = true
		fmt.Fprintf(&b, "%s=%s\n", v.Key, v.Value)
	}
	return []byte(b.String()), nil
}

// EnvHeader starts webmail.env.
const EnvHeader = `# Written by bulwark setup: the webmail's environment, read when the agent
# starts a container. Change it and run ` + "`bulwark restart`" + `. Every variable is
# described in the webmail's .env.example.
`

// CaddyfileKind is what setup found in /etc/caddy/Caddyfile.
type CaddyfileKind int

const (
	CaddyfileNone  CaddyfileKind = iota // missing or empty
	CaddyfileOurs                       // written by setup
	CaddyfileStock                      // the Caddy package's example site
	CaddyfileOther                      // someone's own sites
)

var caddyComment = regexp.MustCompile(`(?m)^\s*#.*$`)

// ClassifyCaddyfile tells setup's own file, the package's example and
// someone's own configuration apart.
func ClassifyCaddyfile(b []byte) CaddyfileKind {
	s := string(b)
	if strings.TrimSpace(s) == "" {
		return CaddyfileNone
	}
	if strings.HasPrefix(s, proxy.CaddyfileHeader) {
		return CaddyfileOurs
	}
	body := strings.Join(strings.Fields(caddyComment.ReplaceAllString(s, "")), " ")
	switch body {
	case "", ":80 { root * /usr/share/caddy file_server }", ":80 { root * /usr/share/caddy file_server browse }":
		return CaddyfileStock
	}
	return CaddyfileOther
}

// BackupName is where a replaced file goes: next to it, with a timestamp.
func BackupName(path string, now time.Time) string {
	return path + ".before-bulwark-" + now.UTC().Format("20060102T150405Z")
}

// SetupRecord is /etc/bulwark/setup.json: what setup needs to know on the
// next run and for uninstall. The agent does not read it.
type SetupRecord struct {
	Schema  int    `json:"schema"`
	JMAPURL string `json:"jmapUrl,omitempty"`
	Email   string `json:"email,omitempty"`
	// CaddyfileBackup is the admin's Caddyfile setup replaced.
	CaddyfileBackup string `json:"caddyfileBackup,omitempty"`
	// Firewall lists the ufw rules setup added ("80/tcp"); UFWEnabled is
	// true when setup switched ufw on.
	Firewall   []string `json:"firewall,omitempty"`
	UFWEnabled bool     `json:"ufwEnabled,omitempty"`
	// FirewallLeft is true when uninstall could not undo all of it. The admin
	// may have done so since and set up ufw on their own, so what Firewall
	// and UFWEnabled still say is only named from then on, not undone.
	FirewallLeft bool `json:"firewallLeft,omitempty"`
	// Adopted is the compose container setup took over.
	Adopted *AdoptedRecord `json:"adopted,omitempty"`
	// Packages lists the apt packages setup installed.
	Packages []string `json:"packages,omitempty"`
	// LocalProxyDepth is TRUSTED_PROXY_DEPTH behind the admin's own proxy
	// (--no-caddy): set at a takeover and when the install moves to
	// --caddy, and used again when it moves back.
	LocalProxyDepth string `json:"localProxyDepth,omitempty"`
	// TrustedProxies are the admin's proxies on other machines
	// (--trusted-proxy). They are here and not in install.json because an
	// older agent refuses an install.json with a member it doesn't know.
	TrustedProxies []string `json:"trustedProxies,omitempty"`
}

// AdoptedRecord names the compose install setup took over.
type AdoptedRecord struct {
	Container  string `json:"container"`
	Project    string `json:"project,omitempty"`
	WorkingDir string `json:"workingDir,omitempty"`
}

// LoadSetupRecord reads setup.json, or an empty record.
func LoadSetupRecord(path string) (SetupRecord, error) {
	r := SetupRecord{Schema: 1}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return r, nil
	}
	if err != nil {
		return r, err
	}
	if err := json.Unmarshal(b, &r); err != nil {
		return r, fmt.Errorf("%s: %v", path, err)
	}
	return r, nil
}

// Save writes setup.json.
func (r SetupRecord) Save(path string) error {
	r.Schema = 1
	b, err := json.MarshalIndent(r, "", "  ")
	if err != nil {
		return err
	}
	_, err = WriteIfChanged(path, append(b, '\n'), 0o600)
	return err
}

func addUnique(list []string, s string) []string {
	if slices.Contains(list, s) {
		return list
	}
	return append(list, s)
}

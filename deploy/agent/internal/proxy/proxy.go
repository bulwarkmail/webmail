// Package proxy writes the Caddy configuration in front of the webmail
// containers and switches it between them.
//
// Setup writes the main Caddyfile from MainCaddyfile. It imports
// /etc/caddy/bulwark-upstream.caddy, which only the agent writes: the live
// container's port and the archive of old builds' static files.
package proxy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
)

// MainCaddyfile is the Caddyfile setup writes. With proxy "caddy" Caddy
// serves the hostname with automatic HTTPS. With "local" it serves plain
// HTTP on 127.0.0.1:3000 only, for a machine behind its own proxy. Both have
// the loopback listener on :3000, which the agent uses to check a switch.
// trusted (proxy "local" only) are the addresses of a proxy on another
// machine: :3000 then listens on every address, and Caddy itself turns
// everyone else away, because setup does not always manage the firewall.
// email, when set, is the ACME account's contact address (proxy "caddy"
// only); it must pass ValidEmail. acmeCA, when set, is the ACME directory
// Caddy uses instead of its default (proxy "caddy" only), from dev.json.
func MainCaddyfile(in *layout.Install, upstreamPath, email, acmeCA string, trusted []string) string {
	var b strings.Builder
	b.WriteString(CaddyfileHeader + " The Bulwark agent rewrites the imported\n")
	b.WriteString("# upstream file whenever it switches containers.\n")
	mail := ""
	if in.MailProxy {
		// The browser speaks JMAP to the mail proxy at the webmail's own address.
		mail = fmt.Sprintf("\t@bulwark_mail path /.well-known/jmap /jmap /jmap/*\n\thandle @bulwark_mail {\n\t\treverse_proxy 127.0.0.1:%d\n\t}\n", layout.PortMailProxy)
	}
	if in.Proxy == layout.ProxyLocal {
		from := strings.Join(append([]string{"127.0.0.1/32", "::1/128"}, trusted...), " ")
		fmt.Fprintf(&b, "{\n\tauto_https off\n\tservers {\n\t\ttrusted_proxies static %s\n\t}\n}\n\n", from)
		if len(trusted) > 0 {
			fmt.Fprintf(&b, "http://:%d {\n\t@proxy remote_ip %s\n\thandle @proxy {\n%s\t\timport %s\n\t}\n", layout.ProxyCheckPort, from, mail, upstreamPath)
			b.WriteString("\thandle {\n\t\trespond \"{remote_host} is not a trusted proxy of this server (bulwark setup --trusted-proxy)\" 403\n\t}\n}\n")
			return b.String()
		}
	}
	if in.Proxy == layout.ProxyCaddy {
		var g strings.Builder
		if email != "" && ValidEmail(email) {
			fmt.Fprintf(&g, "\temail %s\n", email)
		}
		if acmeCA != "" {
			fmt.Fprintf(&g, "\tacme_ca %s\n", acmeCA)
		}
		if g.Len() > 0 {
			fmt.Fprintf(&b, "{\n%s}\n\n", g.String())
		}
		fmt.Fprintf(&b, "%s {\n%s\timport %s\n}\n\n", in.Hostname, mail, upstreamPath)
	}
	fmt.Fprintf(&b, "http://:%d {\n\tbind 127.0.0.1 [::1]\n%s\timport %s\n}\n", layout.ProxyCheckPort, mail, upstreamPath)
	return b.String()
}

// CaddyfileHeader starts every Caddyfile setup writes; setup recognises its
// own file by it.
const CaddyfileHeader = "# Written by bulwark setup."

var emailRe = regexp.MustCompile(`^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}$`)

// ValidEmail reports whether s is an address Caddy can take as the ACME
// contact. Nothing outside a plain address gets into the Caddyfile.
func ValidEmail(s string) bool { return emailRe.MatchString(s) }

var buildRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// ValidBuildID reports whether s can be a Next.js build id directory.
func ValidBuildID(s string) bool { return buildRe.MatchString(s) }

// Upstream is the content of bulwark-upstream.caddy. builds are archived
// build ids, newest first; their files live in
// <staticDir>/<build>/_next/static/.
func Upstream(port int, staticDir string, builds []string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# Written by the Bulwark agent. The next switch replaces it.\n")
	fmt.Fprintf(&b, "# live 127.0.0.1:%d\n", port)
	var ok []string
	for _, id := range builds {
		if ValidBuildID(id) {
			ok = append(ok, id)
		}
	}
	if len(ok) > 0 {
		b.WriteString("@bulwark_static path /_next/static/*\n")
		b.WriteString("handle @bulwark_static {\n")
		fmt.Fprintf(&b, "\treverse_proxy 127.0.0.1:%d {\n", port)
		b.WriteString("\t\t@bulwark_gone status 404\n")
		b.WriteString("\t\thandle_response @bulwark_gone {\n")
		fmt.Fprintf(&b, "\t\t\troot * %s\n", staticDir)
		b.WriteString("\t\t\ttry_files")
		for _, id := range ok {
			fmt.Fprintf(&b, " /%s{path}", id)
		}
		b.WriteString("\n")
		b.WriteString("\t\t\theader Cache-Control \"public, max-age=31536000, immutable\"\n")
		b.WriteString("\t\t\tfile_server\n")
		b.WriteString("\t\t}\n\t}\n}\n")
	}
	b.WriteString("handle {\n")
	fmt.Fprintf(&b, "\treverse_proxy 127.0.0.1:%d\n", port)
	b.WriteString("}\n")
	return b.String()
}

var liveRe = regexp.MustCompile(`(?m)^# live 127\.0\.0\.1:([0-9]{1,5})$`)

// ParsePort reads the live port back from an upstream file.
func ParsePort(content string) (int, bool) {
	m := liveRe.FindStringSubmatch(content)
	if m == nil {
		return 0, false
	}
	p, err := strconv.Atoi(m[1])
	return p, err == nil
}

// API switches the proxy. Tests use a fake.
type API interface {
	// Port is the port the upstream file points at, 0 when there is none.
	Port() int
	// Switch points Caddy at port and reloads it.
	Switch(ctx context.Context, port int, builds []string) error
	// Check confirms that the proxy answers with the given build.
	Check(ctx context.Context, buildID string) error
}

// Caddy is the real proxy.
type Caddy struct {
	Paths  layout.Paths
	Reload []string // systemctl reload caddy
	HTTP   *http.Client
}

func (c *Caddy) Port() int {
	b, err := os.ReadFile(c.Paths.CaddyUpstream())
	if err != nil {
		return 0
	}
	p, _ := ParsePort(string(b))
	return p
}

func (c *Caddy) Switch(ctx context.Context, port int, builds []string) error {
	content := Upstream(port, c.Paths.Real(c.Paths.StaticDir()), builds)
	if err := os.MkdirAll(c.Paths.CaddyDir(), 0o755); err != nil {
		return codes.Wrap(codes.ProxyFailed, err)
	}
	if err := control.WriteFileAtomic(c.Paths.CaddyUpstream(), []byte(content), 0o644); err != nil {
		return codes.Wrap(codes.ProxyFailed, err)
	}
	if len(c.Reload) == 0 {
		return codes.Wrap(codes.ProxyFailed, errors.New("no reload command"))
	}
	rctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(rctx, c.Reload[0], c.Reload[1:]...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if len(msg) > 2000 {
			msg = msg[len(msg)-2000:]
		}
		return codes.Wrap(codes.ProxyFailed, fmt.Errorf("reload caddy: %v: %s", err, msg))
	}
	return nil
}

func (c *Caddy) Check(ctx context.Context, buildID string) error {
	url := fmt.Sprintf("http://127.0.0.1:%d", layout.ProxyCheckPort)
	deadline := time.Now().Add(15 * time.Second)
	var last error
	for time.Now().Before(deadline) {
		if buildID == "" {
			// The new container gave no build id (up to 1.24.0 the setup
			// wizard's gate answers 503 on /api/version until it ran): a
			// ready answer through the proxy has to do.
			if Ready(ctx, c.HTTP, layout.ProxyCheckPort) {
				return nil
			}
			last = errors.New("the proxy does not answer /api/ready with 200")
			select {
			case <-ctx.Done():
				return codes.Wrap(codes.ProxyFailed, ctx.Err())
			case <-time.After(500 * time.Millisecond):
			}
			continue
		}
		got, err := BuildID(ctx, c.HTTP, url)
		if err == nil && got == buildID {
			return nil
		}
		if err == nil {
			err = fmt.Errorf("proxy answers with build %q, want %q", got, buildID)
		}
		last = err
		select {
		case <-ctx.Done():
			return codes.Wrap(codes.ProxyFailed, ctx.Err())
		case <-time.After(500 * time.Millisecond):
		}
	}
	return codes.Wrap(codes.ProxyFailed, last)
}

// BuildID asks a webmail (directly or through the proxy) for its build id.
func BuildID(ctx context.Context, hc *http.Client, base string) (string, error) {
	if hc == nil {
		hc = http.DefaultClient
	}
	rctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(rctx, http.MethodGet, base+"/api/version", nil)
	if err != nil {
		return "", err
	}
	resp, err := hc.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("/api/version: HTTP %d", resp.StatusCode)
	}
	var v struct {
		BuildID string `json:"buildId"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&v); err != nil {
		return "", err
	}
	return v.BuildID, nil
}

// StateConfigUnreadable is /api/ready's state while the webmail can't read
// its admin configuration.
const StateConfigUnreadable = "config-unreadable"

// Ready reports whether the webmail on port answers /api/ready with 200.
func Ready(ctx context.Context, hc *http.Client, port int) bool {
	ok, _ := Readiness(ctx, hc, port)
	return ok
}

// Readiness is Ready with the state the webmail gives when it isn't ready,
// "" when it gives none or doesn't answer.
func Readiness(ctx context.Context, hc *http.Client, port int) (bool, string) {
	if hc == nil {
		hc = http.DefaultClient
	}
	rctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(rctx, http.MethodGet, fmt.Sprintf("http://127.0.0.1:%d/api/ready", port), nil)
	if err != nil {
		return false, ""
	}
	resp, err := hc.Do(req)
	if err != nil {
		return false, ""
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode == http.StatusOK {
		return true, ""
	}
	var v struct {
		State string `json:"state"`
	}
	if json.Unmarshal(body, &v) != nil {
		return false, ""
	}
	return false, v.State
}

// Package layout is the host layout of a Bulwark install: every path the
// agent, the CLI and setup touch, the install description that setup
// writes and the optional developer overrides. Nothing here is configurable
// through the files the webmail container can write.
package layout

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/strictjson"
)

// Fixed names. Images, version server and the trusted signer identity can
// only change through dev.json (root-owned, logged loudly).
const (
	StableImage      = "ghcr.io/bulwarkmail/webmail"
	BetaImage        = "ghcr.io/bulwarkmail/webmail-beta"
	VersionServer    = "https://version.telemetry.bulwarkmail.org"
	SourceRepository = "bulwarkmail/webmail"
	ReleaseWorkflow  = ".github/workflows/docker-publish-releases.yml"
	BranchWorkflow   = ".github/workflows/docker-publish.yml"
	AgentWorkflow    = ".github/workflows/agent-release.yml"
	ReleaseDownload  = "https://github.com/bulwarkmail/webmail/releases/download"

	ContainerA = "bulwark-webmail-a"
	ContainerB = "bulwark-webmail-b"
	// ContainerFiles never runs: the agent copies an image's static files
	// out of it and removes it.
	ContainerFiles = "bulwark-webmail-files"
	PortA          = 3001
	PortB          = 3002
	// The mail proxy for servers that speak IMAP instead of JMAP, optional.
	// Its container and the webmail's share a Docker network of their own.
	MailProxyImage      = "ghcr.io/bulwarkmail/legacy-proxy"
	MailProxyRepository = "bulwarkmail/legacy-proxy"
	MailProxyWorkflow   = ".github/workflows/docker.yml"
	// MailProxyTag follows the releases of one major version.
	MailProxyTag = "1"
	// MailProxyMinVersion is the first release with the admin API.
	MailProxyMinVersion = "1.2.0"
	ContainerMailProxy  = "bulwark-legacy-proxy"
	PortMailProxy       = 3003
	MailProxyNetwork    = "bulwark"
	// MailProxyHost is its name in that network.
	MailProxyHost   = "legacy-proxy"
	MailProxyVolume = "bulwark-legacy-proxy-data"
	// MailProxyTokenDir holds the shared token in both containers.
	MailProxyTokenDir = "/run/legacy-proxy"
	// ProxyCheckPort is the loopback plain-HTTP listener Caddy has in both
	// proxy modes. The agent checks the switch through it.
	ProxyCheckPort = 3000

	// ContainerUID is the webmail image's nextjs user; it owns control/in.
	ContainerUID = 1001
	ContainerGID = 1001

	// UpdaterDirInContainer is where the control directory appears inside
	// the webmail container (env BULWARK_UPDATER_DIR).
	UpdaterDirInContainer = "/run/bulwark-updater"

	BinaryName = "bulwark"
)

// Paths resolves every host path below Root. Root is "/" on a real host;
// tests and the end-to-end run use a throwaway directory.
type Paths struct {
	Root string
}

// Default is the real host layout.
var Default = Paths{Root: "/"}

func (p Paths) j(parts ...string) string {
	root := p.Root
	if root == "" {
		root = "/"
	}
	return filepath.Join(append([]string{root}, parts...)...)
}

func (p Paths) EtcDir() string          { return p.j("etc/bulwark") }
func (p Paths) InstallFile() string     { return p.j("etc/bulwark/install.json") }
func (p Paths) SettingsFile() string    { return p.j("etc/bulwark/settings.json") }
func (p Paths) DevFile() string         { return p.j("etc/bulwark/dev.json") }
func (p Paths) LibDir() string          { return p.j("var/lib/bulwark") }
func (p Paths) StateFile() string       { return p.j("var/lib/bulwark/state.json") }
func (p Paths) HistoryFile() string     { return p.j("var/lib/bulwark/history.json") }
func (p Paths) SelfUpdateFile() string  { return p.j("var/lib/bulwark/self-update.json") }
func (p Paths) ControlDir() string      { return p.j("var/lib/bulwark/control") }
func (p Paths) InDir() string           { return p.j("var/lib/bulwark/control/in") }
func (p Paths) OutDir() string          { return p.j("var/lib/bulwark/control/out") }
func (p Paths) OutLogsDir() string      { return p.j("var/lib/bulwark/control/out/logs") }
func (p Paths) BackupsDir() string      { return p.j("var/lib/bulwark/backups") }
func (p Paths) StaticDir() string       { return p.j("var/lib/bulwark/static") }
func (p Paths) TUFCacheDir() string     { return p.j("var/lib/bulwark/tuf") }
func (p Paths) DockerConfigDir() string { return p.j("var/lib/bulwark/docker") }
func (p Paths) DownloadDir() string     { return p.j("var/lib/bulwark/download") }
func (p Paths) LogDir() string          { return p.j("var/log/bulwark") }
func (p Paths) RunDir() string          { return p.j("run/bulwark") }
func (p Paths) Socket() string          { return p.j("run/bulwark/agent.sock") }
func (p Paths) CaddyDir() string        { return p.j("etc/caddy") }
func (p Paths) Caddyfile() string       { return p.j("etc/caddy/Caddyfile") }
func (p Paths) CaddyUpstream() string   { return p.j("etc/caddy/bulwark-upstream.caddy") }
func (p Paths) AptConf() string         { return p.j("etc/apt/apt.conf.d/52bulwark") }
func (p Paths) RebootRequired() string  { return p.j("var/run/reboot-required") }
func (p Paths) Binary() string          { return p.j("usr/local/bin", BinaryName) }
func (p Paths) PreviousBinary() string  { return p.j("usr/local/bin", BinaryName+".previous") }
func (p Paths) SystemdDir() string      { return p.j("etc/systemd/system") }

// The mail proxy's settings with its keys, and the token it shares with the
// webmail. The outer directory is root's alone, because the token file has to
// be readable for the containers' users.
func (p Paths) MailProxyEnv() string          { return p.j("etc/bulwark/legacy-proxy.env") }
func (p Paths) MailProxyDir() string          { return p.j("etc/bulwark/legacy-proxy") }
func (p Paths) MailProxyTokenHostDir() string { return p.j("etc/bulwark/legacy-proxy/shared") }
func (p Paths) MailProxyToken() string        { return p.j("etc/bulwark/legacy-proxy/shared/token") }
func (p Paths) MailProxyBackupsDir() string   { return p.j("var/lib/bulwark/backups/legacy-proxy") }

// Machine image files: what the image build baked in, the first boot's
// answers (written by cloud-init's write_files or by hand) and its
// progress, and the console's login banner.
func (p Paths) ImageFile() string          { return p.j("etc/bulwark/image.json") }
func (p Paths) FirstbootFile() string      { return p.j("etc/bulwark/firstboot.json") }
func (p Paths) FirstbootStateFile() string { return p.j("var/lib/bulwark/firstboot.json") }
func (p Paths) IssueFile() string          { return p.j("etc/issue.d/bulwark.issue") }

// Real maps a host path below Root to the path it has on a real host, for
// files that name other files (the Caddy upstream file). On a real host both
// are the same.
func (p Paths) Real(hostPath string) string {
	if p.Root == "" || p.Root == "/" {
		return hostPath
	}
	rel, err := filepath.Rel(p.Root, hostPath)
	if err != nil || strings.HasPrefix(rel, "..") {
		return hostPath
	}
	return "/" + rel
}

// Install is /etc/bulwark/install.json, written by setup.
type Install struct {
	Schema     int               `json:"schema"`
	Hostname   string            `json:"hostname"`
	Proxy      string            `json:"proxy"`
	DataLayout string            `json:"dataLayout"`
	EnvFile    string            `json:"envFile"`
	Volumes    map[string]string `json:"volumes,omitempty"`
	// MailProxy: the mail server speaks IMAP, so the mail proxy runs too.
	MailProxy bool `json:"mailProxy,omitempty"`
}

const (
	ProxyCaddy   = "caddy"
	ProxyLocal   = "local"
	LayoutSingle = "single"
	LayoutLegacy = "legacy"
	SingleVolume = "bulwark-data"
)

// LegacyMounts are the seven mount points of an adopted compose install, in
// the order docker-compose.yml lists them.
var LegacyMounts = []string{
	"/app/data/settings",
	"/app/data/admin",
	"/app/data/admin-state",
	"/app/data/telemetry",
	"/app/data/plugin-secrets",
	"/app/data/version-check",
	"/app/data/license",
}

var (
	volumeNameRe = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`)
	hostnameRe   = regexp.MustCompile(`^(?i)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$`)
)

// ValidVolumeName reports whether s is a Docker volume name.
func ValidVolumeName(s string) bool { return volumeNameRe.MatchString(s) }

// ValidMountSource reports whether s can hold data for a mount point: a
// Docker volume name, or the clean absolute path of a host directory that
// an adopted compose install bind-mounted. Docker mounts both the same way
// (--volume source:target).
func ValidMountSource(s string) bool {
	if strings.HasPrefix(s, "/") {
		return len(s) > 1 && len(s) <= 4096 && path.Clean(s) == s && !strings.ContainsAny(s, ":,\x00\n")
	}
	return ValidVolumeName(s)
}

// IsBindSource reports whether a mount source is a host directory.
func IsBindSource(s string) bool { return strings.HasPrefix(s, "/") }

// ValidHostname reports whether s is a DNS name.
func ValidHostname(s string) bool { return len(s) <= 253 && hostnameRe.MatchString(s) }

// Validate checks an install description and fills Volumes for the single
// layout.
func (in *Install) Validate() error {
	if in.Schema != 1 {
		return fmt.Errorf("install.json: schema %d is not supported", in.Schema)
	}
	switch in.Proxy {
	case ProxyCaddy:
		if !ValidHostname(in.Hostname) {
			return fmt.Errorf("install.json: hostname %q is not a DNS name", in.Hostname)
		}
	case ProxyLocal:
		if in.Hostname != "" && !ValidHostname(in.Hostname) {
			return fmt.Errorf("install.json: hostname %q is not a DNS name", in.Hostname)
		}
	default:
		return fmt.Errorf("install.json: proxy must be caddy or local, not %q", in.Proxy)
	}
	if !path.IsAbs(in.EnvFile) || path.Clean(in.EnvFile) != in.EnvFile {
		return fmt.Errorf("install.json: envFile must be a clean absolute path")
	}
	switch in.DataLayout {
	case LayoutSingle:
		if len(in.Volumes) == 0 {
			in.Volumes = map[string]string{"/app/data": SingleVolume}
		}
		if len(in.Volumes) != 1 || !ValidMountSource(in.Volumes["/app/data"]) {
			return fmt.Errorf("install.json: the single layout has exactly one volume on /app/data")
		}
	case LayoutLegacy:
		if len(in.Volumes) == 0 {
			in.Volumes = map[string]string{}
			for _, m := range LegacyMounts {
				in.Volumes[m] = "bulwark-" + path.Base(m)
			}
		}
		if len(in.Volumes) != len(LegacyMounts) {
			return fmt.Errorf("install.json: the legacy layout has exactly %d volumes", len(LegacyMounts))
		}
		for _, m := range LegacyMounts {
			name, ok := in.Volumes[m]
			if !ok {
				return fmt.Errorf("install.json: no volume for %s", m)
			}
			if !ValidMountSource(name) {
				return fmt.Errorf("install.json: %q is not a Docker volume name or an absolute host path", name)
			}
		}
	default:
		return fmt.Errorf("install.json: dataLayout must be single or legacy, not %q", in.DataLayout)
	}
	return nil
}

// MountOrder returns the volume mount points in a fixed order.
func (in *Install) MountOrder() []string {
	if in.DataLayout == LayoutSingle {
		return []string{"/app/data"}
	}
	return append([]string(nil), LegacyMounts...)
}

// ReadRootFile reads a root-owned config file that only root may write.
// It refuses symlinks and files that group or others can write.
func ReadRootFile(p string, max int64) ([]byte, error) {
	f, err := os.OpenFile(p, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !fi.Mode().IsRegular() {
		return nil, fmt.Errorf("%s is not a regular file", p)
	}
	if st, ok := fi.Sys().(*syscall.Stat_t); ok && st.Uid != 0 && os.Geteuid() == 0 {
		return nil, fmt.Errorf("%s must belong to root", p)
	}
	if fi.Mode().Perm()&0o022 != 0 {
		return nil, fmt.Errorf("%s must not be writable by group or others", p)
	}
	if fi.Size() > max {
		return nil, fmt.Errorf("%s is larger than %d bytes", p, max)
	}
	b, err := io.ReadAll(io.LimitReader(f, max+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > max {
		return nil, fmt.Errorf("%s is larger than %d bytes", p, max)
	}
	return b, nil
}

// LoadInstall reads and validates install.json.
func (p Paths) LoadInstall() (*Install, error) {
	b, err := ReadRootFile(p.InstallFile(), 64<<10)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("%s is missing: run `bulwark setup` first", p.InstallFile())
		}
		return nil, err
	}
	var in Install
	if err := strictjson.Unmarshal(b, &in); err != nil {
		return nil, fmt.Errorf("install.json: %w", err)
	}
	if err := in.Validate(); err != nil {
		return nil, err
	}
	return &in, nil
}

func isNotExist(err error) bool { return errors.Is(err, os.ErrNotExist) }

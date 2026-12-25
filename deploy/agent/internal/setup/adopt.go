package setup

import (
	"encoding/json"
	"fmt"
	"path"
	"sort"
	"strings"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/docker"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
)

// InspectContainer is the part of `docker container inspect` adoption
// reads.
type InspectContainer struct {
	ID    string `json:"Id"`
	Name  string `json:"Name"`
	Image string `json:"Image"` // image id
	State struct {
		Running bool   `json:"Running"`
		Status  string `json:"Status"`
	} `json:"State"`
	Config struct {
		Image  string            `json:"Image"` // the reference it was started from
		Env    []string          `json:"Env"`
		Labels map[string]string `json:"Labels"`
		Cmd    []string          `json:"Cmd"`
	} `json:"Config"`
	Args       []string `json:"Args"`
	HostConfig struct {
		PortBindings  map[string][]PortBinding `json:"PortBindings"`
		RestartPolicy struct {
			Name string `json:"Name"`
		} `json:"RestartPolicy"`
	} `json:"HostConfig"`
	Mounts []struct {
		Type        string `json:"Type"` // volume, bind, tmpfs
		Name        string `json:"Name"`
		Source      string `json:"Source"`
		Destination string `json:"Destination"`
	} `json:"Mounts"`
}

// PortBinding is one published port.
type PortBinding struct {
	HostIP   string `json:"HostIp"`
	HostPort string `json:"HostPort"`
}

// ParseInspect reads `docker container inspect` output (a JSON array).
func ParseInspect(b []byte) ([]InspectContainer, error) {
	var list []InspectContainer
	if err := json.Unmarshal(b, &list); err != nil {
		return nil, fmt.Errorf("docker inspect: %v", err)
	}
	return list, nil
}

// IsWebmailImage reports whether ref is a Bulwark webmail image
// (ghcr.io/bulwarkmail/webmail, -beta, with a tag or digest).
func IsWebmailImage(ref string) bool {
	return strings.HasPrefix(ref, "ghcr.io/bulwarkmail/webmail") && !strings.HasPrefix(ref, "ghcr.io/bulwarkmail/webmail-lite")
}

// Adoption is what setup takes over from a compose install.
type Adoption struct {
	Container  string // name without the leading slash
	ID         string
	Running    bool
	ImageRef   string // as started
	ImageID    string
	Project    string
	WorkingDir string
	ConfigFile string
	Layout     string            // layout.LayoutLegacy or LayoutSingle
	Volumes    map[string]string // mount point -> volume name or host path
	Binds      []string          // mount points backed by host directories
	// Published is the host address of container port 3000, "" when it
	// publishes none.
	PublishedIP   string
	PublishedPort string
	// Env is the container's environment without the image's defaults and
	// without the variables the agent sets itself.
	Env []EnvVar
}

// agentEnv are set by the agent on every container.
var agentEnv = map[string]bool{"HOSTNAME": true, "PORT": true, "BULWARK_UPDATER_DIR": true}

// PlanAdoption works out how to take over c. imageEnv is the image's own
// environment (docker image inspect .Config.Env), which is left out.
func PlanAdoption(c InspectContainer, imageEnv []string) (*Adoption, error) {
	a := &Adoption{
		Container: strings.TrimPrefix(c.Name, "/"), ID: c.ID, Running: c.State.Running,
		ImageRef: c.Config.Image, ImageID: c.Image,
		Project:    c.Config.Labels["com.docker.compose.project"],
		WorkingDir: c.Config.Labels["com.docker.compose.project.working_dir"],
		ConfigFile: c.Config.Labels["com.docker.compose.project.config_files"],
		Volumes:    map[string]string{},
	}
	var other []string
	for _, m := range c.Mounts {
		dst := path.Clean(m.Destination)
		if dst != "/app/data" && !strings.HasPrefix(dst, "/app/data/") {
			other = append(other, fmt.Sprintf("%s (%s %s)", dst, m.Type, mountSource(m.Type, m.Name, m.Source)))
			continue
		}
		var src string
		switch m.Type {
		case "volume":
			src = m.Name
		case "bind":
			src = path.Clean(m.Source)
			a.Binds = append(a.Binds, dst)
		default:
			return nil, fmt.Errorf("%s keeps %s on a %s mount, which goes away with the container; move it to a volume first", a.Container, dst, m.Type)
		}
		if !layout.ValidMountSource(src) {
			return nil, fmt.Errorf("%s mounts %q on %s, which the agent can't mount the same way", a.Container, src, dst)
		}
		a.Volumes[dst] = src
	}
	sort.Strings(a.Binds)
	if len(other) > 0 {
		sort.Strings(other)
		return nil, fmt.Errorf("%s has mounts outside /app/data that the agent does not carry over: %s. Remove them from the compose file (or put a CA certificate's content in the environment) and run setup again", a.Container, strings.Join(other, ", "))
	}
	switch {
	case len(a.Volumes) == 1 && a.Volumes["/app/data"] != "":
		a.Layout = layout.LayoutSingle
	case a.Volumes["/app/data"] != "":
		return nil, fmt.Errorf("%s mounts /app/data and directories inside it; setup takes over either one volume on /app/data or the seven of docker-compose.yml", a.Container)
	case len(a.Volumes) == 0:
		return nil, fmt.Errorf("%s keeps its data inside the container (no volume on /app/data), so it would be lost; add the volumes from today's docker-compose.yml, run `docker compose up -d` and run setup again", a.Container)
	default:
		var missing, extra []string
		known := map[string]bool{}
		for _, m := range layout.LegacyMounts {
			known[m] = true
			if a.Volumes[m] == "" {
				missing = append(missing, m)
			}
		}
		for m := range a.Volumes {
			if !known[m] {
				extra = append(extra, m)
			}
		}
		if len(extra) > 0 {
			sort.Strings(extra)
			return nil, fmt.Errorf("%s mounts %s, which the agent does not know; setup takes over the volumes of docker-compose.yml only", a.Container, strings.Join(extra, ", "))
		}
		if len(missing) > 0 {
			return nil, fmt.Errorf("%s has no volume on %s, so what it keeps there would be lost; add the missing volumes from today's docker-compose.yml, run `docker compose up -d` and run setup again", a.Container, strings.Join(missing, ", "))
		}
		a.Layout = layout.LayoutLegacy
	}
	for _, b := range c.HostConfig.PortBindings["3000/tcp"] {
		a.PublishedIP, a.PublishedPort = b.HostIP, b.HostPort
		if b.HostIP == "127.0.0.1" || b.HostIP == "::1" {
			break
		}
	}
	img := map[string]bool{}
	for _, e := range imageEnv {
		img[e] = true
	}
	for _, e := range c.Config.Env {
		if img[e] {
			continue
		}
		k, v, ok := strings.Cut(e, "=")
		if !ok || agentEnv[k] || !envKeyRe.MatchString(k) {
			continue
		}
		a.Env = append(a.Env, EnvVar{k, v})
	}
	return a, nil
}

func mountSource(typ, name, src string) string {
	if typ == "volume" {
		return name
	}
	return src
}

// LocalPort reports whether the old container published port 3000 so that
// a proxy on this machine (or anywhere, for 0.0.0.0) reached it there.
func (a *Adoption) LocalPort() bool {
	return a.PublishedPort == "3000"
}

// Install is the install description for the adopted data.
func (a *Adoption) Install(hostname, proxyMode string) *layout.Install {
	vols := map[string]string{}
	for k, v := range a.Volumes {
		vols[k] = v
	}
	return &layout.Install{Schema: 1, Hostname: hostname, Proxy: proxyMode, DataLayout: a.Layout,
		EnvFile: "/etc/bulwark/webmail.env", Volumes: vols}
}

// Summary describes the adoption for the admin.
func (a *Adoption) Summary() []string {
	state := "stopped"
	if a.Running {
		state = "running"
	}
	lines := []string{fmt.Sprintf("Found %s (%s, %s)", a.Container, a.ImageRef, state)}
	if a.Project != "" {
		lines = append(lines, fmt.Sprintf("  compose project %s in %s", a.Project, a.WorkingDir))
	}
	mounts := make([]string, 0, len(a.Volumes))
	for m := range a.Volumes {
		mounts = append(mounts, m)
	}
	sort.Strings(mounts)
	for _, m := range mounts {
		kind := "volume"
		if layout.IsBindSource(a.Volumes[m]) {
			kind = "host directory"
		}
		lines = append(lines, fmt.Sprintf("  %s: %s %s", m, kind, a.Volumes[m]))
	}
	if a.PublishedPort != "" {
		ip := a.PublishedIP
		if ip == "" {
			ip = "0.0.0.0"
		}
		lines = append(lines, fmt.Sprintf("  published on %s:%s", ip, a.PublishedPort))
	}
	keys := make([]string, len(a.Env))
	for i, e := range a.Env {
		keys[i] = e.Key
	}
	if len(keys) > 0 {
		lines = append(lines, "  environment: "+strings.Join(keys, ", "))
	}
	return lines
}

// Watchtower reports whether the Watchtower container w updates target.
func Watchtower(w InspectContainer, target InspectContainer) bool {
	ref := w.Config.Image
	if !strings.Contains(ref, "watchtower") {
		return false
	}
	name := strings.TrimPrefix(target.Name, "/")
	args := append(append([]string{}, w.Config.Cmd...), w.Args...)
	labelMode := false
	var names []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "--label-enable":
			labelMode = true
		case strings.HasPrefix(a, "-"):
			// Flags with a value: skip it.
			if !strings.Contains(a, "=") && i+1 < len(args) && flagTakesValue(a) {
				i++
			}
		default:
			names = append(names, strings.TrimPrefix(a, "/"))
		}
	}
	for _, e := range w.Config.Env {
		if e == "WATCHTOWER_LABEL_ENABLE=true" || e == "WATCHTOWER_LABEL_ENABLE=1" {
			labelMode = true
		}
	}
	enabled := target.Config.Labels["com.centurylinklabs.watchtower.enable"]
	if enabled == "false" {
		return false
	}
	if labelMode && enabled != "true" {
		return false
	}
	if len(names) == 0 {
		return true
	}
	for _, n := range names {
		if n == name {
			return true
		}
	}
	return false
}

// flagTakesValue reports whether the value of Watchtower's flag f is the next
// argument.
func flagTakesValue(f string) bool {
	switch f {
	case "--host", "-H", "--api-version", "-a", "--interval", "-i", "--schedule", "-s", "--stop-timeout", "-t",
		"--scope", "--disable-containers", "-x", "--http-api-token", "--log-level", "--log-format", "-l", "--porcelain", "-P",
		"--notifications", "-n", "--notifications-level", "--notifications-delay", "--notifications-hostname",
		"--notification-url", "--notification-template", "--notification-title-tag",
		"--notification-email-from", "--notification-email-to", "--notification-email-delay",
		"--notification-email-server", "--notification-email-server-port", "--notification-email-server-user",
		"--notification-email-server-password", "--notification-email-subjecttag",
		"--notification-slack-hook-url", "--notification-slack-identifier", "--notification-slack-channel",
		"--notification-slack-icon-emoji", "--notification-slack-icon-url",
		"--notification-msteams-hook", "--notification-gotify-url", "--notification-gotify-token":
		return true
	}
	return false
}

// ManagedByAgent reports whether c is one of the agent's own containers.
func ManagedByAgent(c InspectContainer) bool {
	return c.Config.Labels[docker.LabelManaged] == "1"
}

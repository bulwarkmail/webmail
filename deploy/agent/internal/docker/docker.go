// Package docker drives Docker through the docker CLI with fixed argument
// vectors. Nothing passes through a shell on the host.
package docker

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
)

// Label keys on the containers the agent manages.
const (
	LabelManaged = "org.bulwarkmail.agent"
	LabelVersion = "org.bulwarkmail.version"
	LabelDigest  = "org.bulwarkmail.digest"
	LabelChannel = "org.bulwarkmail.channel"
	LabelCommit  = "org.bulwarkmail.commit"
)

// Container is what the agent needs from `docker inspect`.
type Container struct {
	Name         string
	Exists       bool
	Running      bool
	Restarting   bool
	Status       string
	StartedAt    time.Time
	RestartCount int
	Labels       map[string]string
}

// Mount is one volume or bind mount.
type Mount struct {
	Source   string // volume name or absolute host path
	Target   string
	ReadOnly bool
}

// RunSpec is a container of the webmail, or of the mail proxy.
type RunSpec struct {
	Name     string
	Image    string // repo@sha256:...
	HostPort int    // published on 127.0.0.1
	// ContainerPort is the port behind HostPort (0: the webmail's 3000), and
	// HealthPath what its health check asks for ("": the webmail's).
	ContainerPort int
	HealthPath    string
	// Network is a Docker network the container joins instead of the default
	// one, under NetworkAlias when that is set. Run creates it.
	Network      string
	NetworkAlias string
	EnvFile      string
	Env          []string
	Mounts       []Mount
	Labels       map[string]string
	// StopTimeout is how long `docker stop` waits before SIGKILL.
	StopTimeout time.Duration
}

// API is the part of Docker the agent uses. Tests use a fake.
type API interface {
	Inspect(ctx context.Context, name string) (Container, error)
	Pull(ctx context.Context, ref string) error
	Run(ctx context.Context, spec RunSpec) error
	// Create makes a container of a local image that is not started, to copy
	// the image's files out with CopyFrom.
	Create(ctx context.Context, name, image string) error
	Start(ctx context.Context, name string) error
	Stop(ctx context.Context, name string, timeout time.Duration) error
	Remove(ctx context.Context, name string) error
	Logs(ctx context.Context, name string, tail int) (string, error)
	CopyFrom(ctx context.Context, name, src, dst string) error
	// VolumeExport writes a tar of the volume's contents to w.
	VolumeExport(ctx context.Context, image, volume string, w io.Writer) error
	// VolumeImport empties the volume and extracts the tar from r into it.
	VolumeImport(ctx context.Context, image, volume string, r io.Reader) error
	// VolumeSize is the volume's size in bytes, roughly.
	VolumeSize(ctx context.Context, image, volume string) (int64, error)
	RootDir(ctx context.Context) (string, error)
	RemoveImage(ctx context.Context, ref string) error
}

// CLI runs the docker binary.
type CLI struct {
	Bin string   // "docker"
	Env []string // extra environment, e.g. DOCKER_CONFIG
}

func (c *CLI) cmd(ctx context.Context, args ...string) *exec.Cmd {
	bin := c.Bin
	if bin == "" {
		bin = "docker"
	}
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Env = append(os.Environ(), c.Env...)
	cmd.WaitDelay = 10 * time.Second
	return cmd
}

// limited keeps the first max bytes and drops the rest. The buffer is not
// embedded: its ReadFrom would go around the limit.
type limited struct {
	buf bytes.Buffer
	max int
}

func (l *limited) Write(p []byte) (int, error) {
	if room := l.max - l.buf.Len(); room > 0 {
		l.buf.Write(p[:min(room, len(p))])
	}
	return len(p), nil
}

func (l *limited) String() string { return l.buf.String() }

func (c *CLI) run(ctx context.Context, stdin io.Reader, stdout io.Writer, args ...string) (string, error) {
	cmd := c.cmd(ctx, args...)
	out := &limited{max: 1 << 20}
	errb := &limited{max: 64 << 10}
	cmd.Stdin = stdin
	if stdout != nil {
		cmd.Stdout = stdout
	} else {
		cmd.Stdout = out
	}
	cmd.Stderr = errb
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(errb.String())
		if msg == "" {
			msg = err.Error()
		}
		return out.String(), codes.Wrap(codes.DockerFailed, fmt.Errorf("docker %s: %s", args[0], msg))
	}
	return out.String(), nil
}

// pidsLimit bounds the processes and threads of a webmail container, far
// above the few dozen it uses, so a runaway one can't take the host's.
const pidsLimit = 2048

// RunArgs builds `docker run` arguments for spec.
func RunArgs(spec RunSpec) []string {
	port, health := spec.ContainerPort, spec.HealthPath
	if port == 0 {
		port = 3000
	}
	if health == "" {
		health = "/api/health"
	}
	args := []string{"run", "--detach",
		"--name", spec.Name,
		"--restart", "unless-stopped",
		"--publish", fmt.Sprintf("127.0.0.1:%d:%d", spec.HostPort, port),
		"--security-opt", "no-new-privileges",
		"--cap-drop", "ALL",
		"--pids-limit", strconv.Itoa(pidsLimit),
		"--log-opt", "max-size=10m", "--log-opt", "max-file=3",
		// The same check as docker-compose.yml.
		"--health-cmd", fmt.Sprintf("wget --no-verbose --tries=1 --spider http://127.0.0.1:%d%s", port, health),
		"--health-interval", "30s",
		"--health-timeout", "5s",
		"--health-retries", "3",
		"--health-start-period", "10s",
	}
	if spec.Network != "" {
		args = append(args, "--network", spec.Network)
		if spec.NetworkAlias != "" {
			args = append(args, "--network-alias", spec.NetworkAlias)
		}
	}
	if spec.StopTimeout > 0 {
		args = append(args, "--stop-timeout", strconv.Itoa(int(spec.StopTimeout.Seconds())))
	}
	if spec.EnvFile != "" {
		args = append(args, "--env-file", spec.EnvFile)
	}
	for _, e := range spec.Env {
		args = append(args, "--env", e)
	}
	for _, m := range spec.Mounts {
		v := m.Source + ":" + m.Target
		if m.ReadOnly {
			v += ":ro"
		}
		args = append(args, "--volume", v)
	}
	keys := make([]string, 0, len(spec.Labels))
	for k := range spec.Labels {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		args = append(args, "--label", k+"="+spec.Labels[k])
	}
	return append(args, spec.Image)
}

func (c *CLI) Run(ctx context.Context, spec RunSpec) error {
	if spec.Network != "" {
		if err := c.ensureNetwork(ctx, spec.Network); err != nil {
			return codes.Wrap(codes.StartFailed, err)
		}
	}
	_, err := c.run(ctx, nil, nil, RunArgs(spec)...)
	if err != nil {
		return codes.Wrap(codes.StartFailed, err)
	}
	return nil
}

// ensureNetwork creates a Docker network that isn't there yet.
func (c *CLI) ensureNetwork(ctx context.Context, name string) error {
	if _, err := c.run(ctx, nil, nil, "network", "inspect", "--format", "{{.Name}}", name); err == nil {
		return nil
	}
	_, err := c.run(ctx, nil, nil, "network", "create", "--label", LabelManaged+"=1", name)
	return err
}

// CreateArgs builds `docker create` arguments for a container that only
// holds an image's files.
func CreateArgs(name, image string) []string {
	return []string{"create", "--name", name, "--network", "none", "--pull", "never", "--label", LabelManaged + "=1", image}
}

func (c *CLI) Create(ctx context.Context, name, image string) error {
	_, err := c.run(ctx, nil, nil, CreateArgs(name, image)...)
	return err
}

type inspectJSON struct {
	Name  string
	State struct {
		Status     string
		Running    bool
		Restarting bool
		StartedAt  string
	}
	RestartCount int
	Config       struct {
		Labels map[string]string
	}
}

func (c *CLI) Inspect(ctx context.Context, name string) (Container, error) {
	cmd := c.cmd(ctx, "container", "inspect", name)
	out, errb := &limited{max: 4 << 20}, &limited{max: 64 << 10}
	cmd.Stdout, cmd.Stderr = out, errb
	if err := cmd.Run(); err != nil {
		if strings.Contains(strings.ToLower(errb.String()), "no such") {
			return Container{Name: name}, nil
		}
		return Container{}, codes.Wrap(codes.DockerFailed, fmt.Errorf("docker inspect: %s", strings.TrimSpace(errb.String())))
	}
	var list []inspectJSON
	if err := json.Unmarshal(out.buf.Bytes(), &list); err != nil || len(list) != 1 {
		return Container{}, codes.Wrap(codes.DockerFailed, errors.New("docker inspect: unexpected output"))
	}
	j := list[0]
	started, _ := time.Parse(time.RFC3339Nano, j.State.StartedAt)
	return Container{
		Name: name, Exists: true, Running: j.State.Running, Restarting: j.State.Restarting,
		Status: j.State.Status, StartedAt: started, RestartCount: j.RestartCount, Labels: j.Config.Labels,
	}, nil
}

func (c *CLI) Pull(ctx context.Context, ref string) error {
	if _, err := c.run(ctx, nil, nil, "pull", "--quiet", ref); err != nil {
		return codes.Wrap(codes.PullFailed, err)
	}
	return nil
}

func (c *CLI) Start(ctx context.Context, name string) error {
	_, err := c.run(ctx, nil, nil, "start", name)
	return err
}

func (c *CLI) Stop(ctx context.Context, name string, timeout time.Duration) error {
	_, err := c.run(ctx, nil, nil, "stop", "--time", strconv.Itoa(int(timeout.Seconds())), name)
	return err
}

func (c *CLI) Remove(ctx context.Context, name string) error {
	ct, err := c.Inspect(ctx, name)
	if err != nil {
		return err
	}
	if !ct.Exists {
		return nil
	}
	_, err = c.run(ctx, nil, nil, "rm", "--force", name)
	return err
}

func (c *CLI) Logs(ctx context.Context, name string, tail int) (string, error) {
	cmd := c.cmd(ctx, "logs", "--tail", strconv.Itoa(tail), name)
	out := &limited{max: 128 << 10}
	cmd.Stdout, cmd.Stderr = out, out
	err := cmd.Run()
	return out.String(), err
}

func (c *CLI) CopyFrom(ctx context.Context, name, src, dst string) error {
	_, err := c.run(ctx, nil, nil, "cp", name+":"+src, dst)
	return err
}

// helperArgs runs a short-lived container of an image that is already on
// the host, with no network and only the capabilities the job needs.
func helperArgs(image, volume, target string, ro bool, caps []string, entrypoint string, cmd ...string) []string {
	v := volume + ":" + target
	if ro {
		v += ":ro"
	}
	args := []string{"run", "--rm", "--interactive", "--network", "none", "--user", "0:0",
		"--security-opt", "no-new-privileges", "--cap-drop", "ALL"}
	for _, c := range caps {
		args = append(args, "--cap-add", c)
	}
	args = append(args, "--volume", v, "--entrypoint", entrypoint, "--pull", "never", image)
	return append(args, cmd...)
}

func (c *CLI) VolumeExport(ctx context.Context, image, volume string, w io.Writer) error {
	_, err := c.run(ctx, nil, w, helperArgs(image, volume, "/data", true,
		[]string{"DAC_READ_SEARCH"}, "tar", "-C", "/data", "-cf", "-", ".")...)
	return err
}

func (c *CLI) VolumeImport(ctx context.Context, image, volume string, r io.Reader) error {
	_, err := c.run(ctx, r, nil, helperArgs(image, volume, "/data", false,
		[]string{"CHOWN", "FOWNER", "DAC_OVERRIDE"}, "sh", "-c",
		"find /data -mindepth 1 -maxdepth 1 -exec rm -rf {} + && tar -C /data -xpf -")...)
	return err
}

func (c *CLI) VolumeSize(ctx context.Context, image, volume string) (int64, error) {
	out, err := c.run(ctx, nil, nil, helperArgs(image, volume, "/data", true,
		[]string{"DAC_READ_SEARCH"}, "du", "-sk", "/data")...)
	if err != nil {
		return 0, err
	}
	f := strings.Fields(out)
	if len(f) == 0 {
		return 0, codes.Wrap(codes.DockerFailed, errors.New("du: no output"))
	}
	kb, err := strconv.ParseInt(f[0], 10, 64)
	if err != nil {
		return 0, codes.Wrap(codes.DockerFailed, fmt.Errorf("du: %q", f[0]))
	}
	return kb * 1024, nil
}

func (c *CLI) RootDir(ctx context.Context) (string, error) {
	out, err := c.run(ctx, nil, nil, "info", "--format", "{{.DockerRootDir}}")
	return strings.TrimSpace(out), err
}

func (c *CLI) RemoveImage(ctx context.Context, ref string) error {
	_, err := c.run(ctx, nil, nil, "image", "rm", ref)
	return err
}

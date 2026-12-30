// Package docker drives Docker through the docker CLI with fixed argument
// vectors. Nothing passes through a shell on the host.
package docker

import (
	"bytes"
	"context"
	"crypto/rand"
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

// Size is how much a volume holds, in bytes.
type Size struct {
	// Used is the disk space it takes.
	Used int64
	// Files is the length of its files together. Sparse files are longer
	// than the space they take, and an export has their whole length.
	Files int64
}

// FSInfo describes the filesystem backing a volume.
type FSInfo struct {
	ID        string // filesystem identifier (volumes sharing ID share free space)
	Free      uint64 // bytes available to non-root (matching df)
	BlockSize uint64
}

// EntryMtime is a directory or symlink whose metadata BusyBox tar -xpf does
// not preserve: directory/symlink mtimes and symlink ownership (lchown).
type EntryMtime struct {
	Path  string
	Unix  int64
	Owner string // "uid:gid" for symlinks, empty otherwise
}

// RestorePrefix marks temporary restore directories inside a volume.
const RestorePrefix = ".bulwark-restore-"

// LabelHelper marks short-lived helper containers so leftovers from a daemon
// crash under live-restore can be removed before another run touches data.
const LabelHelper = "bulwark.helper"

// NewRestoreDir returns a fresh, unpredictable staging directory name.
func NewRestoreDir() string {
	return RestorePrefix + strings.ToLower(rand.Text())
}

// ValidRestoreDir reports whether name is a safe top-level restore directory.
func ValidRestoreDir(name string) bool {
	if !strings.HasPrefix(name, RestorePrefix) || len(name) <= len(RestorePrefix) {
		return false
	}
	for _, r := range name[len(RestorePrefix):] {
		if (r < 'a' || r > 'z') && (r < '0' || r > '9') {
			return false
		}
	}
	return true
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
	// VolumeExport writes a tar of the volume's contents to w, excluding
	// temporary restore directories.
	VolumeExport(ctx context.Context, image, volume string, w io.Writer) error
	// VolumeFS returns the filesystem ID and free space of volume.
	VolumeFS(ctx context.Context, image, volume string) (FSInfo, error)
	// StageVolume unpacks r into a fresh 0700 root-owned directory named
	// dirName inside volume and restores directory/symlink mtimes without
	// touching live files.
	StageVolume(ctx context.Context, image, volume, dirName string, r io.Reader, mtimes []EntryMtime) error
	// ExportStaged writes a tar of the unpacked backup in dirName/new to w.
	ExportStaged(ctx context.Context, image, volume, dirName string, w io.Writer) error
	// SwapVolume moves live entries to dirName/old, fsyncs a marker, and moves
	// dirName/new into /data. Idempotent and reversible via UndoVolume.
	SwapVolume(ctx context.Context, image, volume, dirName string) error
	// UndoVolume restores live entries from dirName/old back to /data and
	// removes dirName. Idempotent across crashes at any line.
	UndoVolume(ctx context.Context, image, volume, dirName string) error
	// DiscardRestore removes dirName (staged data after failure or old data
	// after commit) and keeps /data's mtime intact.
	DiscardRestore(ctx context.Context, image, volume, dirName string) error
	// VolumeSize is how much the volume holds, roughly, excluding restore
	// staging directories.
	VolumeSize(ctx context.Context, image, volume string) (Size, error)
	// CleanupHelpers removes orphaned helper containers left by a daemon crash.
	CleanupHelpers(ctx context.Context) error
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
	// Bound docker stop so a wedged containerd shim cannot stall the agent forever.
	limit := max(timeout, 5*time.Second) + 30*time.Second
	sctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	_, err := c.run(sctx, nil, nil, "stop", "--time", strconv.Itoa(int(timeout.Seconds())), name)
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

// helperArgs runs a short-lived container with no network and only the
// capabilities the job needs. The image is pinned by its digest. Docker
// fetches it only when it is gone, as after a prune while the service was
// stopped.
func helperArgs(image, volume, target string, ro bool, caps []string, entrypoint string, cmd ...string) []string {
	v := volume + ":" + target
	if ro {
		v += ":ro"
	}
	// Without a log driver Docker doesn't keep an export's data as the
	// container's log.
	args := []string{"run", "--rm", "--interactive", "--network", "none", "--log-driver", "none", "--user", "0:0",
		"--security-opt", "no-new-privileges", "--cap-drop", "ALL", "--label", LabelHelper + "=1"}
	for _, c := range caps {
		args = append(args, "--cap-add", c)
	}
	args = append(args, "--volume", v, "--entrypoint", entrypoint, "--pull", "missing", image)
	return append(args, cmd...)
}

// helper runs the container of args (see helperArgs) under a name of its
// own. Docker leaves it running when the command ends early, as when w takes
// no more, so it goes then.
func (c *CLI) helper(ctx context.Context, stdin io.Reader, stdout io.Writer, args []string) (string, error) {
	name := "bulwark-helper-" + strings.ToLower(rand.Text())
	out, err := c.run(ctx, stdin, stdout, append([]string{args[0], "--name", name}, args[1:]...)...)
	if err != nil {
		rctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
		defer cancel()
		c.run(rctx, nil, nil, "rm", "--force", name)
	}
	return out, err
}

func (c *CLI) CleanupHelpers(ctx context.Context) error {
	out, err := c.run(ctx, nil, nil, "ps", "-aq", "--filter", "label="+LabelHelper+"=1")
	if err != nil {
		return err
	}
	ids := strings.Fields(out)
	if len(ids) == 0 {
		return nil
	}
	_, err = c.run(ctx, nil, nil, append([]string{"rm", "--force"}, ids...)...)
	return err
}

func (c *CLI) VolumeExport(ctx context.Context, image, volume string, w io.Writer) error {
	_, err := c.helper(ctx, nil, w, helperArgs(image, volume, "/data", true,
		[]string{"DAC_READ_SEARCH"}, "tar", "-C", "/data", "--exclude=./"+RestorePrefix+"*", "-cf", "-", "."))
	return err
}

func (c *CLI) VolumeFS(ctx context.Context, image, volume string) (FSInfo, error) {
	out, err := c.helper(ctx, nil, nil, helperArgs(image, volume, "/data", true,
		[]string{"DAC_READ_SEARCH"}, "stat", "-f", "-c", "%i %a %S", "/data"))
	if err != nil {
		return FSInfo{}, err
	}
	return parseFSInfo(out)
}

func parseFSInfo(out string) (FSInfo, error) {
	f := strings.Fields(out)
	if len(f) < 3 {
		return FSInfo{}, codes.Wrap(codes.DockerFailed, fmt.Errorf("stat -f: unexpected output %q", strings.TrimSpace(out)))
	}
	avail, err := strconv.ParseUint(f[1], 10, 64)
	if err != nil {
		return FSInfo{}, codes.Wrap(codes.DockerFailed, fmt.Errorf("stat -f: %w", err))
	}
	bsize, err := strconv.ParseUint(f[2], 10, 64)
	if err != nil {
		return FSInfo{}, codes.Wrap(codes.DockerFailed, fmt.Errorf("stat -f: %w", err))
	}
	var free uint64
	if bsize > 0 && avail > (^uint64(0))/bsize {
		free = ^uint64(0)
	} else {
		free = avail * bsize
	}
	return FSInfo{ID: f[0], Free: free, BlockSize: bsize}, nil
}

// stageScript creates a fresh root-owned 0700 outer directory (failing atomically
// if any file, directory or symlink already has that name) and unpacks the tar
// stream into $dir/new so live data is untouched and unreadable by the webmail.
const stageScript = `set -e
dir="/data/$1"
old_meta=$(stat -c '%u:%g %a %Y' /data)
old_owner=${old_meta%% *}
rest=${old_meta#* }
old_mode=${rest%% *}
old_mtime=${rest#* }
mkdir -m 0700 -- "$dir"
printf '%s\n' "$old_meta" > "$dir/old-meta.tmp"
sync
mv -- "$dir/old-meta.tmp" "$dir/old-meta"
sync
mkdir -- "$dir/new"
chown "$old_owner" "$dir/new"
chmod "$old_mode" "$dir/new"
touch -h -d "@$old_mtime" "$dir/new"
tar -C "$dir/new" -xpf -
stat -c '%u:%g %a %Y' "$dir/new" > "$dir/new-meta.tmp"
sync
mv -- "$dir/new-meta.tmp" "$dir/new-meta"
sync`

const mtimeScript = `set -e
dir="/data/$1"; shift
test ! -L "$dir" && test -d "$dir" && [ "$(stat -c '%u' "$dir")" = "0" ]
test ! -L "$dir/new" && test -d "$dir/new"
while [ $# -ge 3 ]; do
  if [ "$1" != "-" ]; then
    chown -h "$1" -- "$dir/new/$3"
  fi
  if [ "$2" != "-" ]; then
    touch -h -d "$2" -- "$dir/new/$3"
  fi
  shift 3
done
stat -c '%u:%g %a %Y' "$dir/new" > "$dir/new-meta.tmp"
sync
mv "$dir/new-meta.tmp" "$dir/new-meta"
sync`

const exportStagedScript = `set -e
dir="/data/$1"
test ! -L "$dir" && test -d "$dir" && [ "$(stat -c '%u' "$dir")" = "0" ]
test ! -L "$dir/new" && test -d "$dir/new"
exec tar -C "$dir/new" -cf - .`

// swapScript moves live entries into $dir/old, fsyncs $dir/saved, then moves
// $dir/new entries into /data and applies the archived owner, mode and mtime
// of /data. Refuses once undoScript has started ($dir/undoing), and is safe to
// retry or undo after a crash at any line.
const swapScript = `set -e
dir="/data/$1"
test ! -L "$dir" && test -d "$dir" && [ "$(stat -c '%u' "$dir")" = "0" ]
if [ -e "$dir/undoing" ] || [ -L "$dir/undoing" ]; then
  echo "restore directory is being undone, refusing to swap" >&2
  exit 1
fi
if [ ! -e "$dir/new" ] && [ -f "$dir/saved" ]; then
  if [ -s "$dir/new-meta" ]; then
    read owner mode mtime < "$dir/new-meta"
    if [ -n "$owner" ] && [ -n "$mode" ] && [ -n "$mtime" ]; then
      chown "$owner" /data
      chmod "$mode" /data
      touch -h -d "@$mtime" /data
    fi
  fi
  sync
  exit 0
fi
test ! -L "$dir/new" && test -d "$dir/new"
if [ ! -f "$dir/old-meta" ]; then
  stat -c '%u:%g %a %Y' /data > "$dir/old-meta.tmp"
  sync
  mv -- "$dir/old-meta.tmp" "$dir/old-meta"
  sync
fi
if [ ! -f "$dir/new-meta" ]; then
  stat -c '%u:%g %a %Y' "$dir/new" > "$dir/new-meta.tmp"
  sync
  mv -- "$dir/new-meta.tmp" "$dir/new-meta"
  sync
fi
mkdir -p -- "$dir/old"
if [ ! -f "$dir/saved" ]; then
  for f in /data/* /data/.[!.]* /data/..?*; do
    [ -e "$f" ] || [ -L "$f" ] || continue
    base=${f#/data/}
    case "$base" in
      .bulwark-restore-*) continue ;;
    esac
    mv -- "$f" "$dir/old/"
  done
  : > "$dir/saved.tmp"
  sync
  mv -- "$dir/saved.tmp" "$dir/saved"
  sync
fi
for f in "$dir/new"/* "$dir/new"/.[!.]* "$dir/new"/..?*; do
  [ -e "$f" ] || [ -L "$f" ] || continue
  mv -- "$f" /data/
done
rmdir -- "$dir/new"
read owner mode mtime < "$dir/new-meta"
if [ -n "$owner" ] && [ -n "$mode" ] && [ -n "$mtime" ]; then
  chown "$owner" /data
  chmod "$mode" /data
  touch -h -d "@$mtime" /data
fi
sync`

// undoScript marks $dir/undoing before touching anything so swapScript never
// mistakes an interrupted undo for a fresh swap, removes $dir/new, restores
// live entries from $dir/old back to /data, and removes $dir.
const undoScript = `set -e
dir="/data/$1"
[ -e "$dir" ] || [ -L "$dir" ] || exit 0
test ! -L "$dir" && test -d "$dir" && [ "$(stat -c '%u' "$dir")" = "0" ]
if [ ! -f "$dir/undoing" ]; then
  : > "$dir/undoing.tmp"
  sync
  mv -- "$dir/undoing.tmp" "$dir/undoing"
  sync
fi
rm -rf -- "$dir/new"
sync
if [ -d "$dir/old" ]; then
  if [ -f "$dir/saved" ]; then
    for f in /data/* /data/.[!.]* /data/..?*; do
      [ -e "$f" ] || [ -L "$f" ] || continue
      base=${f#/data/}
      case "$base" in
        .bulwark-restore-*) continue ;;
      esac
      rm -rf -- "$f"
    done
    rm -f -- "$dir/saved"
    sync
  fi
  for f in "$dir/old"/* "$dir/old"/.[!.]* "$dir/old"/..?*; do
    [ -e "$f" ] || [ -L "$f" ] || continue
    mv -- "$f" /data/
  done
  rmdir -- "$dir/old"
fi
if [ -s "$dir/old-meta" ]; then
  read owner mode mtime < "$dir/old-meta"
  rm -rf -- "$dir"
  if [ -n "$owner" ] && [ -n "$mode" ] && [ -n "$mtime" ]; then
    chown "$owner" /data
    chmod "$mode" /data
    touch -h -d "@$mtime" /data
  fi
else
  mtime=$(stat -c '%Y' /data)
  rm -rf -- "$dir"
  touch -h -d "@$mtime" /data
fi
sync`

// discardScript removes $dir (unpacked backup after failure or old live data
// after commit) and restores /data's archived/previous mtime after removal.
// It refuses if $dir/old exists unless the swap finished cleanly ($dir/saved
// present, $dir/new absent, and $dir/undoing absent), protecting the only copy
// of live data on a half-swapped volume.
const discardScript = `set -e
dir="/data/$1"
[ -e "$dir" ] || [ -L "$dir" ] || exit 0
test ! -L "$dir" && test -d "$dir" && [ "$(stat -c '%u' "$dir")" = "0" ]
if [ -e "$dir/old" ] || [ -L "$dir/old" ]; then
  if [ -e "$dir/undoing" ] || [ -L "$dir/undoing" ] || [ ! -f "$dir/saved" ] || [ -e "$dir/new" ] || [ -L "$dir/new" ]; then
    echo "refusing to discard restore directory while old data is still needed" >&2
    exit 1
  fi
fi
owner=""; mode=""; mtime=""
if [ -f "$dir/saved" ] && [ ! -e "$dir/new" ] && [ ! -e "$dir/undoing" ] && [ -s "$dir/new-meta" ]; then
  read owner mode mtime < "$dir/new-meta"
  rm -f -- "$dir/old-meta"
elif [ -s "$dir/old-meta" ]; then
  read owner mode mtime < "$dir/old-meta"
fi
rm -rf -- "$dir/old" "$dir/new"
rm -rf -- "$dir"
if [ -n "$owner" ] && [ -n "$mode" ] && [ -n "$mtime" ]; then
  chown "$owner" /data
  chmod "$mode" /data
  touch -h -d "@$mtime" /data
fi
sync`

var restoreCaps = []string{"CHOWN", "FOWNER", "DAC_OVERRIDE"}

func (c *CLI) StageVolume(ctx context.Context, image, volume, dirName string, r io.Reader, mtimes []EntryMtime) error {
	if !ValidRestoreDir(dirName) {
		return codes.Wrap(codes.Internal, fmt.Errorf("invalid restore directory %q", dirName))
	}
	if _, err := c.helper(ctx, r, nil, helperArgs(image, volume, "/data", false,
		restoreCaps, "sh", "-c", stageScript, "restore", dirName)); err != nil {
		return err
	}
	// Restore symlink ownership and directory/symlink mtimes bottom-up in
	// batches so ARG_MAX is never approached and arbitrary filenames are
	// passed as argv without escaping.
	const batch = 150
	for i := 0; i < len(mtimes); i += batch {
		end := min(i+batch, len(mtimes))
		args := make([]string, 0, 3+3*(end-i))
		args = append(args, "-c", mtimeScript, "restore", dirName)
		for _, m := range mtimes[i:end] {
			owner := "-"
			if m.Owner != "" {
				owner = m.Owner
			}
			ts := "-"
			if m.Unix > 0 {
				ts = "@" + strconv.FormatInt(m.Unix, 10)
			}
			args = append(args, owner, ts, m.Path)
		}
		if _, err := c.helper(ctx, nil, nil, helperArgs(image, volume, "/data", false,
			restoreCaps, "sh", args...)); err != nil {
			return err
		}
	}
	return nil
}

func (c *CLI) ExportStaged(ctx context.Context, image, volume, dirName string, w io.Writer) error {
	if !ValidRestoreDir(dirName) {
		return codes.Wrap(codes.Internal, fmt.Errorf("invalid restore directory %q", dirName))
	}
	_, err := c.helper(ctx, nil, w, helperArgs(image, volume, "/data", true,
		[]string{"DAC_READ_SEARCH"}, "sh", "-c", exportStagedScript, "restore", dirName))
	return err
}

func (c *CLI) SwapVolume(ctx context.Context, image, volume, dirName string) error {
	if !ValidRestoreDir(dirName) {
		return codes.Wrap(codes.Internal, fmt.Errorf("invalid restore directory %q", dirName))
	}
	_, err := c.helper(ctx, nil, nil, helperArgs(image, volume, "/data", false,
		restoreCaps, "sh", "-c", swapScript, "restore", dirName))
	return err
}

func (c *CLI) UndoVolume(ctx context.Context, image, volume, dirName string) error {
	if !ValidRestoreDir(dirName) {
		return codes.Wrap(codes.Internal, fmt.Errorf("invalid restore directory %q", dirName))
	}
	_, err := c.helper(ctx, nil, nil, helperArgs(image, volume, "/data", false,
		restoreCaps, "sh", "-c", undoScript, "restore", dirName))
	return err
}

func (c *CLI) DiscardRestore(ctx context.Context, image, volume, dirName string) error {
	if !ValidRestoreDir(dirName) {
		return codes.Wrap(codes.Internal, fmt.Errorf("invalid restore directory %q", dirName))
	}
	_, err := c.helper(ctx, nil, nil, helperArgs(image, volume, "/data", false,
		restoreCaps, "sh", "-c", discardScript, "restore", dirName))
	return err
}

// sizeScript prints the KiB in use and then the bytes of all files, excluding
// temporary restore directories so leftovers are never counted.
const sizeScript = `used=$(find /data -mindepth 1 -maxdepth 1 ! -name '.bulwark-restore-*' -exec du -sk {} + 2>/dev/null | awk '{ n += $1 } END { printf "%.0f\n", n + 0 }')
files=$(find /data -path '/data/.bulwark-restore-*' -prune -o -type f -exec stat -c %s {} + 2>/dev/null | awk '{ n += $1 } END { printf "%.0f\n", n + 0 }')
printf '%s /data\n%s\n' "$used" "$files"`

func (c *CLI) VolumeSize(ctx context.Context, image, volume string) (Size, error) {
	out, err := c.helper(ctx, nil, nil, helperArgs(image, volume, "/data", true,
		[]string{"DAC_READ_SEARCH"}, "sh", "-c", sizeScript))
	if err != nil {
		return Size{}, err
	}
	return parseSize(out)
}

func parseSize(out string) (Size, error) {
	f := strings.Fields(out)
	if len(f) == 0 {
		return Size{}, codes.Wrap(codes.DockerFailed, errors.New("du: no output"))
	}
	kb, err := strconv.ParseInt(f[0], 10, 64)
	if err != nil {
		return Size{}, codes.Wrap(codes.DockerFailed, fmt.Errorf("du: %q", f[0]))
	}
	s := Size{Used: kb * 1024}
	// "<KiB> /data <bytes>"; without the last one the files count as they lie
	// on the disk.
	if len(f) > 2 {
		if n, err := strconv.ParseFloat(f[2], 64); err == nil {
			s.Files = int64(min(n, 1<<62))
		}
	}
	s.Files = max(s.Files, s.Used)
	return s, nil
}

func (c *CLI) RootDir(ctx context.Context) (string, error) {
	out, err := c.run(ctx, nil, nil, "info", "--format", "{{.DockerRootDir}}")
	return strings.TrimSpace(out), err
}

func (c *CLI) RemoveImage(ctx context.Context, ref string) error {
	_, err := c.run(ctx, nil, nil, "image", "rm", ref)
	return err
}

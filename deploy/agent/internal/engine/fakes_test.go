package engine

import (
	"archive/tar"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/backup"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/docker"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/state"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/verify"
)

type fakeClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *fakeClock) Sleep(ctx context.Context, d time.Duration) error {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
	return ctx.Err()
}

// behaviour of an image, by digest.
type behaviour struct {
	readyAfter time.Duration // 0: never ready
	state      string        // what /api/ready says while it isn't ready
	dieAfter   time.Duration // 0: never dies
	write      string        // written into the data volume on start
}

type fakeContainer struct {
	docker.Container
	digest string
}

type fakeDocker struct {
	mu         sync.Mutex
	clock      *fakeClock
	images     map[string]behaviour // digest -> behaviour
	containers map[string]*fakeContainer
	volumes    map[string]map[string]string // volume -> file -> content
	imports    int
	pulls      []string
	logs       string // what the containers print
	// Where a symbolic link the image has as BUILD_ID, or below static, points.
	buildIDLink string
	staticLink  string
}

func newFakeDocker(c *fakeClock) *fakeDocker {
	return &fakeDocker{clock: c, images: map[string]behaviour{}, containers: map[string]*fakeContainer{},
		volumes: map[string]map[string]string{"bulwark-data": {"settings/user.json": "original"}}}
}

func digestOf(ref string) string {
	return ref[strings.LastIndexByte(ref, '@')+1:]
}

// tick applies dieAfter.
func (d *fakeDocker) tick(c *fakeContainer) {
	b := d.images[c.digest]
	if c.Running && b.dieAfter > 0 && d.clock.Now().Sub(c.StartedAt) >= b.dieAfter {
		c.Running = false
		c.Status = "exited"
	}
}

func (d *fakeDocker) Inspect(ctx context.Context, name string) (docker.Container, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	c, ok := d.containers[name]
	if !ok {
		return docker.Container{Name: name}, nil
	}
	d.tick(c)
	return c.Container, nil
}

func (d *fakeDocker) Pull(ctx context.Context, ref string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.pulls = append(d.pulls, ref)
	return nil
}

func (d *fakeDocker) start(c *fakeContainer) {
	c.Running, c.Status = true, "running"
	c.StartedAt = d.clock.Now()
	if w := d.images[c.digest].write; w != "" {
		if c.Name == layout.ContainerMailProxy {
			d.volumes[layout.MailProxyVolume]["proxy.db"] = w
		} else {
			d.volumes["bulwark-data"]["settings/user.json"] = w
		}
	}
}

func (d *fakeDocker) Run(ctx context.Context, spec docker.RunSpec) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if _, ok := d.containers[spec.Name]; ok {
		return codes.Wrap(codes.StartFailed, errors.New("name in use"))
	}
	c := &fakeContainer{Container: docker.Container{Name: spec.Name, Exists: true, Labels: spec.Labels}, digest: digestOf(spec.Image)}
	d.containers[spec.Name] = c
	d.start(c)
	return nil
}

func (d *fakeDocker) Create(ctx context.Context, name, image string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if _, ok := d.containers[name]; ok {
		return errors.New("name in use")
	}
	d.containers[name] = &fakeContainer{Container: docker.Container{Name: name, Exists: true, Status: "created"}, digest: digestOf(image)}
	return nil
}

func (d *fakeDocker) Start(ctx context.Context, name string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	c, ok := d.containers[name]
	if !ok {
		return errors.New("no such container")
	}
	if !c.Running {
		d.start(c)
	}
	return nil
}

func (d *fakeDocker) Stop(ctx context.Context, name string, timeout time.Duration) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if c, ok := d.containers[name]; ok {
		c.Running, c.Status = false, "exited"
	}
	return nil
}

func (d *fakeDocker) Remove(ctx context.Context, name string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	delete(d.containers, name)
	return nil
}

func (d *fakeDocker) Logs(ctx context.Context, name string, tail int) (string, error) {
	return d.logs, nil
}

func (d *fakeDocker) CopyFrom(ctx context.Context, name, src, dst string) error {
	d.mu.Lock()
	c, ok := d.containers[name]
	d.mu.Unlock()
	if !ok {
		return errors.New("no such container")
	}
	// A running webmail could have changed its own files.
	if !c.StartedAt.IsZero() {
		return errors.New("copied from a container that ran")
	}
	if filepath.Base(src) == "BUILD_ID" {
		if d.buildIDLink != "" {
			return os.Symlink(d.buildIDLink, dst)
		}
		return os.WriteFile(dst, []byte("build-"+c.digest[len(c.digest)-4:]), 0o644)
	}
	if err := os.MkdirAll(filepath.Join(dst, "chunks"), 0o755); err != nil {
		return err
	}
	if d.staticLink != "" {
		if err := os.Symlink(d.staticLink, filepath.Join(dst, "chunks", "link.js")); err != nil {
			return err
		}
		if err := os.Symlink(filepath.Dir(d.staticLink), filepath.Join(dst, "dir")); err != nil {
			return err
		}
	}
	return os.WriteFile(filepath.Join(dst, "chunks", "app.js"), []byte("js"), 0o644)
}

func (d *fakeDocker) VolumeExport(ctx context.Context, image, volume string, w io.Writer) error {
	d.mu.Lock()
	files := map[string]string{}
	for k, v := range d.volumes[volume] {
		files[k] = v
	}
	d.mu.Unlock()
	tw := tar.NewWriter(w)
	names := make([]string, 0, len(files))
	for k := range files {
		names = append(names, k)
	}
	sort.Strings(names)
	for _, n := range names {
		tw.WriteHeader(&tar.Header{Name: n, Mode: 0o600, Size: int64(len(files[n]))})
		tw.Write([]byte(files[n]))
	}
	return tw.Close()
}

func (d *fakeDocker) VolumeImport(ctx context.Context, image, volume string, r io.Reader) error {
	tr := tar.NewReader(r)
	files := map[string]string{}
	for {
		h, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		b, _ := io.ReadAll(tr)
		files[h.Name] = string(b)
	}
	d.mu.Lock()
	d.volumes[volume] = files
	d.imports++
	d.mu.Unlock()
	return nil
}

func (d *fakeDocker) VolumeSize(ctx context.Context, image, volume string) (docker.Size, error) {
	return docker.Size{Used: 1 << 20, Files: 1 << 20}, nil
}
func (d *fakeDocker) RootDir(ctx context.Context) (string, error)       { return "/var/lib/docker", nil }
func (d *fakeDocker) RemoveImage(ctx context.Context, ref string) error { return nil }

func (d *fakeDocker) data() string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.volumes["bulwark-data"]["settings/user.json"]
}

func (d *fakeDocker) running(name string) bool {
	c, _ := d.Inspect(context.Background(), name)
	return c.Running
}

// fakeProber answers for the container published on a port.
type fakeProber struct{ d *fakeDocker }

func (p fakeProber) container(port int) *fakeContainer {
	name := layout.ContainerA
	if port == layout.PortB {
		name = layout.ContainerB
	}
	p.d.mu.Lock()
	defer p.d.mu.Unlock()
	c, ok := p.d.containers[name]
	if !ok {
		return nil
	}
	p.d.tick(c)
	return c
}

func (p fakeProber) Ready(ctx context.Context, port int) (bool, string) {
	c := p.container(port)
	if c == nil || !c.Running {
		return false, ""
	}
	b := p.d.images[c.digest]
	if b.readyAfter > 0 && p.d.clock.Now().Sub(c.StartedAt) >= b.readyAfter {
		return true, ""
	}
	return false, b.state
}

func (p fakeProber) BuildID(ctx context.Context, port int) (string, error) {
	c := p.container(port)
	if c == nil {
		return "", errors.New("down")
	}
	return "build-" + c.digest[len(c.digest)-4:], nil
}

type fakeProxy struct {
	port     int
	switches []int
	failNext bool
	onSwitch func() // runs first in every Switch
}

func (p *fakeProxy) Port() int { return p.port }
func (p *fakeProxy) Switch(ctx context.Context, port int, builds []string) error {
	if p.onSwitch != nil {
		p.onSwitch()
	}
	if p.failNext {
		p.failNext = false
		return codes.Wrap(codes.ProxyFailed, errors.New("reload failed"))
	}
	p.port = port
	p.switches = append(p.switches, port)
	return nil
}
func (p *fakeProxy) Check(ctx context.Context, build string) error { return nil }

type fakeVerifier struct {
	digests map[string]string // tag -> digest
	bad     map[string]bool   // digest -> fails verification
	prov    map[string]verify.Provenance
	asked   map[string]verify.Identity // digest -> the signer asked for last
	// versions are the version labels, by digest.
	versions map[string]string
}

func (v *fakeVerifier) ResolveDigest(ctx context.Context, ref string) (string, error) {
	d, ok := v.digests[ref]
	if !ok {
		return "", codes.Wrap(codes.PullFailed, fmt.Errorf("no %s", ref))
	}
	return d, nil
}

func (v *fakeVerifier) ImageProvenance(ctx context.Context, repo, digest string, id verify.Identity) (verify.Provenance, error) {
	v.asked[digest] = id
	if v.bad[digest] {
		return verify.Provenance{}, codes.Wrap(codes.AttestationFailed, errors.New("bad signer"))
	}
	return v.prov[digest], nil
}

func (v *fakeVerifier) ImageVersion(ctx context.Context, repo, digest string) (string, error) {
	return v.versions[digest], nil
}

type fakeDisk struct{ free uint64 }

func (f fakeDisk) Free(string) (uint64, error) { return f.free, nil }

const (
	dOld           = "sha256:" + "1111111111111111111111111111111111111111111111111111111111111111"
	dNew           = "sha256:" + "2222222222222222222222222222222222222222222222222222222222222222"
	dBroken        = "sha256:" + "3333333333333333333333333333333333333333333333333333333333333333"
	dDying         = "sha256:" + "4444444444444444444444444444444444444444444444444444444444444444"
	dMigrateBroken = "sha256:" + "5555555555555555555555555555555555555555555555555555555555555555"
)

type rig struct {
	t      *testing.T
	e      *Engine
	clock  *fakeClock
	docker *fakeDocker
	proxy  *fakeProxy
	ver    *fakeVerifier
	paths  layout.Paths
}

func newRig(t *testing.T) *rig {
	t.Helper()
	root := t.TempDir()
	p := layout.Paths{Root: root}
	for _, d := range []string{p.LibDir(), p.OutDir(), p.BackupsDir(), p.StaticDir(), p.LogDir(), p.InDir()} {
		os.MkdirAll(d, 0o755)
	}
	clock := &fakeClock{t: time.Date(2026, 12, 21, 3, 0, 0, 0, time.UTC)}
	d := newFakeDocker(clock)
	d.images[dOld] = behaviour{readyAfter: 5 * time.Second}
	d.images[dNew] = behaviour{readyAfter: 5 * time.Second, write: "new-format"}
	d.images[dBroken] = behaviour{}
	d.images[dDying] = behaviour{readyAfter: 5 * time.Second, dieAfter: 2 * time.Minute, write: "new-format"}
	d.images[dMigrateBroken] = behaviour{write: "migrated"}
	r := &rig{t: t, clock: clock, docker: d, proxy: &fakeProxy{}, paths: p,
		ver: &fakeVerifier{digests: map[string]string{
			"ghcr.io/bulwarkmail/webmail:1.23.0": dOld,
			"ghcr.io/bulwarkmail/webmail:1.24.0": dNew,
			"ghcr.io/bulwarkmail/webmail:1.24.1": dBroken,
			"ghcr.io/bulwarkmail/webmail:1.24.2": dDying,
			"ghcr.io/bulwarkmail/webmail:1.24.3": dMigrateBroken,
		}, bad: map[string]bool{}, prov: map[string]verify.Provenance{}, asked: map[string]verify.Identity{}}}
	r.e = r.engine()
	return r
}

func (r *rig) engine() *Engine {
	st, err := state.Open(r.paths.StateFile())
	if err != nil {
		r.t.Fatal(err)
	}
	in := &layout.Install{Schema: 1, Proxy: "local", DataLayout: "single", EnvFile: "/etc/bulwark/webmail.env"}
	if err := in.Validate(); err != nil {
		r.t.Fatal(err)
	}
	cfg := layout.Production()
	return &Engine{
		Paths: r.paths, Install: in, Cfg: cfg, Docker: r.docker, Proxy: r.proxy,
		Probe: fakeProber{r.docker}, Clock: r.clock, Verifier: r.ver, Disk: fakeDisk{free: 100 << 30},
		State: st, Backups: &backup.Store{Dir: r.paths.BackupsDir(), Docker: r.docker},
	}
}

func target(version string) Target {
	return Target{
		Image:    state.Image{Channel: "stable", Repo: "ghcr.io/bulwarkmail/webmail", Version: version},
		Tag:      "ghcr.io/bulwarkmail/webmail:" + version,
		Identity: verify.Identity{Repository: "bulwarkmail/webmail", Workflow: "w", Refs: verify.StableRefs(version)},
		Skip:     version,
	}
}

// Package setup is `bulwark setup` and `bulwark uninstall`: it checks the
// machine, installs Docker, Caddy, unattended-upgrades and ufw from their
// apt repositories, writes the host layout, takes over an existing compose
// install, starts the first webmail through the agent's engine and hands
// over to the agent. Every step can run again: a second run repairs or
// upgrades the install and never touches data or existing secrets.
package setup

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/unix"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/agent"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/api"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/docker"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/engine"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/plain"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/proxy"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/runlog"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/semver"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/settings"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/state"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/units"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/versionsrv"
)

// Env is what setup runs with.
type Env struct {
	// Version is this binary's version, the webmail version it installs.
	Version string
	Stdin   io.Reader
	Stdout  io.Writer
	Stderr  io.Writer
	// NewEngine builds the agent's engine (cmd/bulwark wires it), so the
	// first install runs the same code as every update.
	NewEngine func(p layout.Paths, in *layout.Install, cfg layout.Config, st *state.Store) *engine.Engine
}

// Result is what --json prints under "data".
type Result struct {
	URL       string   `json:"url"`
	SetupLink string   `json:"setupLink,omitempty"`
	AdminURL  string   `json:"adminUrl"`
	Version   string   `json:"version"`
	Proxy     string   `json:"proxy"`
	Hostname  string   `json:"hostname,omitempty"`
	Adopted   string   `json:"adopted,omitempty"`
	MailProxy string   `json:"mailProxy,omitempty"`
	Notes     []string `json:"notes,omitempty"`
}

// StepError is a failed step and how to go on.
type StepError struct {
	Step string
	Err  error
	How  string
}

func (e *StepError) Error() string { return e.Step + ": " + e.Err.Error() }

func fail(step string, err error, how string) error {
	return &StepError{Step: step, Err: err, How: how}
}

const rerun = "Fix this and run `sudo bulwark setup` again; what is done so far stays."

// out prints one line per step.
type out struct {
	w     io.Writer
	notes []string
}

func (o *out) line(mark, s string)          { fmt.Fprintf(o.w, "%-6s%s\n", mark, plain.Entry(s)) }
func (o *out) ok(format string, a ...any)   { o.line("ok", fmt.Sprintf(format, a...)) }
func (o *out) skip(format string, a ...any) { o.line("skip", fmt.Sprintf(format, a...)) }
func (o *out) note(format string, a ...any) {
	s := fmt.Sprintf(format, a...)
	o.notes = append(o.notes, s)
	o.line("note", s)
}

// run is one setup run.
type run struct {
	env  Env
	opts Options
	o    *out
	sys  sys
	p    layout.Paths
	ask  Asker
	osi  OS

	prevInstall *layout.Install
	rec         SetupRecord
	st          *state.Store
	adopt       *Adoption
	adoptRaw    InspectContainer
	watchtower  []string
	in          *layout.Install
	answers     Answers
	version     string
	dockerOK    bool

	binaryChanged   bool
	unitsChanged    bool
	settingsChanged bool
	noAsk           bool

	// envChanged: webmail.env of an existing install changed. newContainer:
	// this run started a webmail container, which read the current file.
	envChanged bool
	// mailProxyAdded: an existing install got the mail proxy.
	mailProxyAdded bool
	newContainer   bool
	// agentStopped: firstMailProxy stopped the agent; a failed setup starts it
	// again.
	agentStopped bool
	// snap holds the files a proxy mode switch rewrites, to put back when
	// the switch fails.
	snap []snapFile
	// prevTrusted are the trusted proxies before this run, for the same.
	prevTrusted    []string
	agentRestart   bool
	webmailRestart bool
}

// Main runs `bulwark setup` and returns the exit status.
func Main(env Env, args []string) int {
	opts, err := ParseSetup(args)
	if err != nil {
		return usage(env, opts.JSON, err)
	}
	logw := env.Stdout
	if opts.JSON {
		logw = env.Stderr
	}
	r := &run{env: env, opts: opts, o: &out{w: logw}, p: layout.Default}
	res, err := r.run(context.Background())
	if err != nil {
		return report(env, opts.JSON, nil, err)
	}
	res.Notes = r.o.notes
	if opts.JSON {
		api.WriteJSON(env.Stdout, map[string]any{"ok": true, "data": res})
		return 0
	}
	fmt.Fprintln(env.Stdout)
	fmt.Fprintf(env.Stdout, "Bulwark Webmail %s runs at %s\n", res.Version, res.URL)
	if res.MailProxy != "" {
		fmt.Fprintf(env.Stdout, "Mail proxy %s runs next to it\n", res.MailProxy)
	}
	if res.SetupLink != "" {
		fmt.Fprintf(env.Stdout, "\nFinish the setup in your browser (the link works for one hour):\n\n  %s\n\n", res.SetupLink)
		fmt.Fprintln(env.Stdout, "Later: `sudo bulwark restart` issues a new link, `sudo bulwark setup` prints it.")
	} else {
		fmt.Fprintf(env.Stdout, "Admin dashboard: %s\n", res.AdminURL)
	}
	fmt.Fprintln(env.Stdout, "Updates: `sudo bulwark status`. Run the installer again to repair or upgrade.")
	return 0
}

// Run runs setup with opts, the way the first boot of a machine image
// does: no questions, progress to w.
func Run(ctx context.Context, env Env, opts Options, w io.Writer) (*Result, error) {
	if opts.Set == nil {
		opts.Set = map[string]bool{}
	}
	r := &run{env: env, opts: opts, o: &out{w: w}, p: layout.Default, noAsk: true}
	res, err := r.run(ctx)
	if res != nil {
		res.Notes = r.o.notes
	}
	return res, err
}

func usage(env Env, asJSON bool, err error) int {
	var ue UsageError
	if errors.As(err, &ue) && (ue.Msg == SetupUsage || ue.Msg == UninstallUsage) {
		fmt.Fprint(env.Stdout, ue.Msg)
		return 0
	}
	if asJSON {
		api.WriteJSON(env.Stdout, map[string]any{"ok": false, "error": map[string]string{"code": "invalid-value", "message": err.Error()}, "data": nil})
	} else {
		fmt.Fprintf(env.Stderr, "bulwark: %v\n", err)
	}
	return 2
}

func report(env Env, asJSON bool, data any, err error) int {
	var ue UsageError
	if errors.As(err, &ue) {
		return usage(env, asJSON, err)
	}
	msg := err.Error()
	how := ""
	var se *StepError
	if errors.As(err, &se) {
		how = se.How
	}
	if asJSON {
		e := map[string]string{"code": "setup-failed", "message": msg}
		if how != "" {
			e["how"] = how
		}
		api.WriteJSON(env.Stdout, map[string]any{"ok": false, "error": e, "data": data})
		return 1
	}
	if se != nil && se.Step == "preflight" {
		// One line per problem.
		for _, line := range strings.Split(se.Err.Error(), "\n") {
			fmt.Fprintf(env.Stderr, "FAIL  %s\n", line)
		}
	} else {
		fmt.Fprintf(env.Stderr, "FAIL  %s\n", plain.Entry(msg))
	}
	if how != "" {
		fmt.Fprintf(env.Stderr, "      %s\n", how)
	}
	return 1
}

func (r *run) setupRecordPath() string { return filepath.Join(r.p.EtcDir(), "setup.json") }

// openAsker finds a terminal to ask on: stdin, or /dev/tty when stdin is
// the pipe of `curl | sh`.
func openAsker(stdin io.Reader, w io.Writer) Asker {
	if f, ok := stdin.(*os.File); ok && isTerminal(f) {
		return &LineAsker{In: bufio.NewReader(f), Out: w}
	}
	tty, err := os.OpenFile("/dev/tty", os.O_RDWR, 0)
	if err != nil {
		return nil
	}
	if !isTerminal(tty) {
		tty.Close()
		return nil
	}
	return &LineAsker{In: bufio.NewReader(tty), Out: tty}
}

func isTerminal(f *os.File) bool {
	_, err := unix.IoctlGetTermios(int(f.Fd()), unix.TCGETS)
	return err == nil
}

func (r *run) run(ctx context.Context) (*Result, error) {
	if err := r.checkHost(ctx); err != nil {
		return nil, err
	}
	if err := r.loadPrevious(ctx); err != nil {
		return nil, err
	}
	if err := r.resolveAnswers(); err != nil {
		return nil, err
	}
	if err := r.preflight(ctx); err != nil {
		return nil, err
	}
	if err := r.confirmAdoption(); err != nil {
		return nil, err
	}
	if r.switching() {
		fmt.Fprintf(r.o.w, "      moving the webmail from %s to %s\n", describeInstall(r.prevInstall, r.prevTrusted), describeInstall(&layout.Install{Hostname: r.answers.Hostname, Proxy: r.proxyMode()}, r.answers.TrustedProxies))
		r.snap = r.snapshot()
	}
	steps := []func(context.Context) error{
		r.installBinary,
		r.writeLayout,
		r.writeCaddyfile,
		r.installPackages,
		r.startCaddy,
		r.firewall,
		r.installUnits,
		r.writeMailProxy,
		r.firstMailProxy,
		r.firstWebmail,
		r.startAgent,
		r.upgradeWebmail,
		r.restartWebmail,
		r.waitReady,
	}
	if err := r.runSteps(ctx, steps); err != nil {
		return nil, err
	}
	return r.result(ctx)
}

func (r *run) runSteps(ctx context.Context, steps []func(context.Context) error) error {
	for _, s := range steps {
		if err := s(ctx); err != nil {
			if r.snap != nil {
				return r.revertSwitch(ctx, err)
			}
			if r.agentStopped {
				r.sys.systemctl(ctx, "start", "bulwark-agent")
			}
			return err
		}
	}
	return nil
}

// switching reports whether this run moves an existing install between
// Caddy with a hostname and the local mode behind the admin's own proxy.
func (r *run) switching() bool {
	return r.prevInstall != nil && r.prevInstall.Proxy != r.proxyMode()
}

type snapFile struct {
	path string
	mode os.FileMode
	b    []byte
}

// snapshot reads the files a mode switch rewrites.
func (r *run) snapshot() []snapFile {
	var out []snapFile
	for _, f := range []struct {
		path string
		mode os.FileMode
	}{
		{r.p.InstallFile(), 0o644},
		{filepath.Join(r.p.Root, r.prevInstall.EnvFile), 0o600},
		{r.p.Caddyfile(), 0o644},
	} {
		if b, err := os.ReadFile(f.path); err == nil {
			out = append(out, snapFile{f.path, f.mode, b})
		}
	}
	return out
}

// revertSwitch puts the old mode back after a failed switch: the files,
// Caddy, the firewall rules, the agent and the webmail's settings.
func (r *run) revertSwitch(ctx context.Context, cause error) error {
	fmt.Fprintf(r.o.w, "      the switch failed, going back to %s\n", describeInstall(r.prevInstall, r.prevTrusted))
	ok := true
	for _, f := range r.snap {
		if _, err := WriteIfChanged(f.path, f.b, f.mode); err != nil {
			fmt.Fprintf(r.o.w, "      could not restore %s: %v\n", f.path, err)
			ok = false
		}
	}
	r.in = r.prevInstall
	r.rec.TrustedProxies = r.prevTrusted
	if err := r.rec.Save(r.setupRecordPath()); err != nil {
		fmt.Fprintf(r.o.w, "      could not restore %s: %v\n", r.setupRecordPath(), err)
		ok = false
	}
	if err := r.sys.systemctl(ctx, "reload", "caddy"); err != nil {
		if err := r.sys.systemctl(ctx, "restart", "caddy"); err != nil {
			fmt.Fprintf(r.o.w, "      Caddy did not start with the old Caddyfile: %v\n", err)
			ok = false
		}
	}
	if !r.opts.SkipFirewall {
		if err := r.firewall(ctx); err != nil {
			fmt.Fprintf(r.o.w, "      could not put the firewall rules back: %v\n", err)
			ok = false
		}
	}
	if r.agentRestart {
		r.sys.systemctl(ctx, "restart", "bulwark-agent.service")
	}
	if r.webmailRestart {
		if err := r.agentRestartWebmail(ctx); err != nil {
			fmt.Fprintf(r.o.w, "      the webmail did not restart with its old settings: %v\n", err)
			ok = false
		}
	}
	var se *StepError
	if !errors.As(cause, &se) {
		return cause
	}
	back := *se
	if ok {
		back.How = "The webmail runs as before, " + describeInstall(r.prevInstall, r.prevTrusted) + ". " + se.How
	} else {
		back.How = "Going back did not finish either; the lines above say what is left. " + se.How
	}
	return &back
}

// checkHost: root, OS, architecture, systemd.
func (r *run) checkHost(ctx context.Context) error {
	if os.Geteuid() != 0 {
		return fail("not root", errors.New("setup changes the system and has to run as root"), "Run it with sudo: `sudo bulwark setup`, or `curl -fsSL https://bulwarkmail.org/install.sh | sudo sh`.")
	}
	b, err := os.ReadFile("/etc/os-release")
	if err != nil {
		b = nil
	}
	r.osi = ParseOSRelease(b)
	if err := r.osi.Check(runtime.GOARCH); err != nil {
		return fail("unsupported system", err, "Install Bulwark on a supported system, or run the container yourself: https://bulwarkmail.org/docs")
	}
	if fi, err := os.Stat("/run/systemd/system"); err != nil || !fi.IsDir() {
		return fail("no systemd", errors.New("this machine does not run systemd, which runs the Bulwark agent"), "Use a full VM with systemd (most containers and WSL without systemd don't have it), or run the container yourself: https://bulwarkmail.org/docs")
	}
	r.o.ok("%s on %s", r.osi.Pretty, runtime.GOARCH)
	return nil
}

// loadPrevious reads an earlier install and looks for a compose install
// to take over.
func (r *run) loadPrevious(ctx context.Context) error {
	if _, err := os.Stat(r.p.InstallFile()); err == nil {
		in, err := r.p.LoadInstall()
		if err != nil {
			return fail("read install.json", err, "Fix or remove /etc/bulwark/install.json and run setup again.")
		}
		r.prevInstall = in
	}
	rec, err := LoadSetupRecord(r.setupRecordPath())
	if err != nil {
		return fail("read setup.json", err, "Fix or remove /etc/bulwark/setup.json and run setup again.")
	}
	r.rec, r.prevTrusted = rec, rec.TrustedProxies
	// An uninstall that left firewall changes in setup.json without saying
	// that they remain has undone them. ufw is the admin's since then, and a
	// later uninstall leaves it alone.
	if r.prevInstall != nil && !rec.FirewallLeft && (rec.UFWEnabled || len(rec.Firewall) > 0) && uninstalled(r.p) {
		r.rec.Firewall, r.rec.UFWEnabled = nil, false
		if err := r.rec.Save(r.setupRecordPath()); err != nil {
			return fail("write setup.json", err, rerun)
		}
	}
	st, err := state.Open(r.p.StateFile())
	if err != nil {
		return fail("read state.json", err, "Fix or remove /var/lib/bulwark/state.json and run setup again.")
	}
	r.st = st
	r.version = r.env.Version
	if r.opts.Set["--version"] {
		r.version = r.opts.Version
	}
	if !semver.Valid(r.version) || strings.Contains(r.version, "-dev") {
		return fail("webmail version", fmt.Errorf("this is a development build (%s) without a webmail version", r.env.Version), "Pass the version to install: --version 1.24.0.")
	}
	if _, err := r.sys.Run(ctx, "docker", "version", "--format", "{{.Server.Version}}"); err == nil {
		r.dockerOK = true
	}
	if r.prevInstall != nil {
		r.o.ok("found the install from an earlier run (%s)", describeInstall(r.prevInstall, r.prevTrusted))
		return nil
	}
	if !r.dockerOK {
		return nil
	}
	return r.findCompose(ctx)
}

// uninstalled reports whether uninstall ran after the last setup: it leaves
// nothing in /var/lib/bulwark but the backups. A missing state.json alone does
// not say so, because a setup that stopped before the first webmail ran has
// none either, and its firewall changes still have to be undone.
func uninstalled(p layout.Paths) bool {
	ents, err := os.ReadDir(p.LibDir())
	if err != nil {
		return errors.Is(err, os.ErrNotExist)
	}
	for _, e := range ents {
		if filepath.Join(p.LibDir(), e.Name()) != p.BackupsDir() {
			return false
		}
	}
	return true
}

func describeInstall(in *layout.Install, trusted []string) string {
	if in.Proxy == layout.ProxyLocal && len(trusted) > 0 {
		return "behind your proxy at " + strings.Join(trusted, ", ") + ", on port 3000"
	}
	if in.Proxy == layout.ProxyLocal {
		return "behind your proxy on 127.0.0.1:3000"
	}
	return in.Hostname
}

// findCompose looks for a container of the webmail image that the agent
// does not manage.
func (r *run) findCompose(ctx context.Context) error {
	ids, err := r.sys.Run(ctx, "docker", "ps", "-a", "-q", "--no-trunc")
	if err != nil {
		return fail("list containers", err, rerun)
	}
	if strings.TrimSpace(ids) == "" {
		return nil
	}
	args := append([]string{"container", "inspect"}, strings.Fields(ids)...)
	raw, err := r.sys.Run(ctx, "docker", args...)
	if err != nil {
		return fail("inspect containers", err, rerun)
	}
	list, err := ParseInspect([]byte(raw))
	if err != nil {
		return fail("inspect containers", err, rerun)
	}
	var found []InspectContainer
	for _, c := range list {
		if IsWebmailImage(c.Config.Image) && !ManagedByAgent(c) {
			found = append(found, c)
		}
	}
	if len(found) == 0 {
		return nil
	}
	pick := -1
	running := 0
	for i, c := range found {
		if c.State.Running {
			running++
			pick = i
		}
	}
	if len(found) == 1 {
		pick = 0
	} else if running != 1 {
		var names []string
		for _, c := range found {
			names = append(names, strings.TrimPrefix(c.Name, "/")+" ("+c.State.Status+")")
		}
		return fail("existing installs", fmt.Errorf("found several webmail containers: %s", strings.Join(names, ", ")),
			"Keep the one to take over running, remove the others (`docker rm <name>`, volumes stay) and run setup again.")
	}
	c := found[pick]
	imgEnv := []string{}
	if out, err := r.sys.Run(ctx, "docker", "image", "inspect", "--format", "{{json .Config.Env}}", c.Image); err == nil {
		json.Unmarshal([]byte(out), &imgEnv)
	}
	a, err := PlanAdoption(c, imgEnv)
	if err != nil {
		return fail("existing install", err, "Setup did not change anything.")
	}
	r.adopt, r.adoptRaw = a, c
	for _, w := range list {
		if Watchtower(w, c) {
			r.watchtower = append(r.watchtower, strings.TrimPrefix(w.Name, "/"))
		}
	}
	return nil
}

// resolveAnswers fills hostname, JMAP URL and proxy mode from flags, an
// earlier run, an adopted install or the admin.
func (r *run) resolveAnswers() error {
	prev := Answers{JMAPURL: r.rec.JMAPURL, TrustedProxies: r.rec.TrustedProxies}
	need := Need{Hostname: true}
	if r.prevInstall != nil {
		prev.Hostname = r.prevInstall.Hostname
		prev.NoCaddy = r.prevInstall.Proxy == layout.ProxyLocal
	} else if r.adopt != nil {
		if r.adopt.LocalPort() {
			prev.NoCaddy = true
		}
		if v, ok := EnvValue(r.adopt.Env, "JMAP_SERVER_URL"); ok {
			prev.JMAPURL = v
		}
	} else {
		need.JMAPURL = true
	}
	prev.MailProxy = r.prevInstall != nil && r.prevInstall.MailProxy
	var ask Asker
	if a := openAsker(r.env.Stdin, r.o.w); a != nil && !r.noAsk {
		ask = a
	}
	r.ask = ask
	ans, err := Resolve(r.opts, prev, need, ask)
	if err != nil {
		return err
	}
	r.answers = ans
	return nil
}

func (r *run) proxyMode() string {
	if r.answers.NoCaddy {
		return layout.ProxyLocal
	}
	return layout.ProxyCaddy
}

// trustedProxies are the proxies on other machines that r.in lets in.
func (r *run) trustedProxies() []string {
	if r.in.Proxy != layout.ProxyLocal {
		return nil
	}
	return r.rec.TrustedProxies
}

// preflight checks everything that can stop the install before changing
// anything, and reports every problem at once.
func (r *run) preflight(ctx context.Context) error {
	var problems []error
	local := r.answers.NoCaddy
	ssOut, _ := r.sys.Run(ctx, "ss", "-Hltnp")
	ls := ParseSS(ssOut)
	allowed := map[string]bool{"caddy": true, "docker-proxy": true}
	ports := []int{layout.ProxyCheckPort, layout.PortA, layout.PortB}
	if !local {
		ports = append([]int{80, 443}, ports...)
	}
	if r.answers.MailProxy {
		ports = append(ports, layout.PortMailProxy)
	}
	if c := PortConflicts(ls, ports, allowed); len(c) > 0 {
		problems = append(problems, PortError(c, local))
	}
	hostChanged := r.prevInstall == nil || r.prevInstall.Hostname != r.answers.Hostname || r.prevInstall.Proxy != r.proxyMode()
	if !local && !r.opts.SkipDNS && hostChanged {
		if err := r.checkDNS(ctx, ls); err != nil {
			problems = append(problems, err)
		}
	}
	if r.answers.JMAPURL != "" && (r.opts.Set["--jmap-url"] || (r.prevInstall == nil && r.adopt == nil)) {
		if err := CheckJMAP(ctx, &http.Client{Timeout: 20 * time.Second}, r.answers.JMAPURL); err != nil {
			problems = append(problems, err)
		}
	}
	if b, err := os.ReadFile(r.p.Caddyfile()); err == nil && ClassifyCaddyfile(b) == CaddyfileOther {
		problems = append(problems, caddyfileOtherError(r.p.Caddyfile()))
	}
	if local && r.sys.Has("caddy") {
		if out, err := r.sys.run(ctx, nil, nil, "caddy", "version"); err == nil {
			if err := CaddyVersionError(out); err != nil {
				problems = append(problems, err)
			}
		}
	}
	diskPath := "/var/lib"
	if _, err := os.Stat("/var/lib/docker"); err == nil {
		diskPath = "/var/lib/docker"
	}
	var sf unix.Statfs_t
	if unix.Statfs(diskPath, &sf) == nil {
		if err := DiskError(diskPath, sf.Bavail*uint64(sf.Bsize)); err != nil {
			problems = append(problems, err)
		}
	}
	if w := RAMWarning(MemTotal(readFile("/proc/meminfo"))); w != "" {
		r.o.note("%s", w)
	}
	if r.adopt != nil {
		if v := r.adoptedVersion(ctx); v != "" && semver.Valid(v) && semver.Less(r.version, v) {
			problems = append(problems, fmt.Errorf("%s runs webmail %s, newer than %s, which this installer installs; going back could break its data. Run the newest installer, or pass --version %s", r.adopt.Container, v, r.version, v))
		}
	}
	if len(problems) == 0 {
		r.o.ok("preflight checks passed")
		return nil
	}
	how := "Apart from the `bulwark` command, nothing was changed. Fix this and run `sudo bulwark setup` again."
	if len(problems) > 1 {
		how = "Apart from the `bulwark` command, nothing was changed. Fix these problems and run `sudo bulwark setup` again."
	}
	return &StepError{Step: "preflight", Err: errors.Join(problems...), How: how}
}

func (r *run) checkDNS(ctx context.Context, ls []Listener) error {
	cctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	ips, err := net.DefaultResolver.LookupIPAddr(cctx, r.answers.Hostname)
	resolved := PublicDNS(ips)
	var dnsErr *net.DNSError
	if err != nil && !(errors.As(err, &dnsErr) && dnsErr.IsNotFound) {
		return fmt.Errorf("could not look up %s: %v. Check this machine's DNS resolver, or pass --skip-dns-check", r.answers.Hostname, err)
	}
	addrs := hostAddrs()
	res := CompareDNS(resolved, AllAddrs(addrs))
	if err := res.Error(r.answers.Hostname); err != nil {
		port80Free := len(PortConflicts(ls, []int{80}, nil)) == 0
		if len(resolved) > 0 && port80Free && ReachProbe(ctx, r.answers.Hostname, resolved) {
			// Behind NAT the public address is not on an interface, but the
			// hostname reaches this machine.
			return nil
		}
		return err
	}
	return nil
}

// hostAddrs are the addresses of the machine's own interfaces, without
// Docker's bridges, which no DNS record points at.
func hostAddrs() []net.Addr {
	ifs, err := net.Interfaces()
	if err != nil {
		return nil
	}
	var out []net.Addr
	for _, i := range ifs {
		if !ContainerInterface(i.Name) {
			a, _ := i.Addrs()
			out = append(out, a...)
		}
	}
	return out
}

// ContainerInterface reports Docker's bridge and veth interfaces.
func ContainerInterface(name string) bool {
	return name == "docker0" || strings.HasPrefix(name, "br-") || strings.HasPrefix(name, "veth")
}

// adoptedVersion is the webmail version of the adopted container's image.
func (r *run) adoptedVersion(ctx context.Context) string {
	out, err := r.sys.Run(ctx, "docker", "image", "inspect", "--format", `{{index .Config.Labels "org.opencontainers.image.version"}}`, r.adopt.ImageID)
	if err != nil {
		return ""
	}
	return strings.TrimPrefix(strings.TrimSpace(out), "v")
}

// confirmAdoption shows what setup found and asks before switching.
func (r *run) confirmAdoption() error {
	if r.adopt == nil {
		return nil
	}
	for _, l := range r.adopt.Summary() {
		fmt.Fprintln(r.o.w, l)
	}
	fmt.Fprintf(r.o.w, "Setup takes over its data without copying it, stops %s (and keeps it, with restart policy \"no\") and starts webmail %s from the same volumes.\n", r.adopt.Container, r.version)
	if err := r.askTrustedProxies(); err != nil {
		return err
	}
	if r.adopt.LocalPort() && r.answers.NoCaddy {
		fmt.Fprintln(r.o.w, "It published port 3000, so Caddy answers on http://127.0.0.1:3000 in its place and your proxy keeps working (--no-caddy).")
		if len(r.answers.TrustedProxies) > 0 {
			fmt.Fprintf(r.o.w, "From other machines only %s can reach it (--trusted-proxy).\n", strings.Join(r.answers.TrustedProxies, ", "))
		} else if r.adopt.RemotePort() && r.opts.Yes && !r.opts.Set["--trusted-proxy"] {
			fmt.Fprintln(r.o.w, "It published that port to other machines too, and Caddy doesn't: if your proxy runs on another machine, pass its address with --trusted-proxy.")
		}
	}
	if r.opts.Yes {
		return nil
	}
	if r.ask == nil {
		return UsageError{"found an existing install to take over; pass --yes to go ahead without a terminal"}
	}
	ok, err := Confirm(r.ask, "Take it over?")
	if err != nil {
		return err
	}
	if !ok {
		return fail("existing install", errors.New("not taken over"), "Apart from the `bulwark` command, nothing was changed.")
	}
	return nil
}

// askTrustedProxies asks where the admin's proxy runs when other machines
// reached the old container on port 3000: a proxy there would lose it.
func (r *run) askTrustedProxies() error {
	if r.ask == nil || r.opts.Yes || r.opts.Set["--trusted-proxy"] || len(r.answers.TrustedProxies) > 0 ||
		!r.answers.NoCaddy || !r.adopt.RemotePort() {
		return nil
	}
	fmt.Fprintln(r.o.w, "Other machines can reach Bulwark on port 3000. After the takeover only this machine can, and the proxies you name here.")
	for tries := 0; tries < 5; tries++ {
		v, err := r.ask.Ask("IP address of your proxy if it runs on another machine (empty if it runs on this one)", "")
		if err != nil {
			return err
		}
		list := strings.FieldsFunc(v, func(c rune) bool { return c == ' ' || c == ',' })
		t, err := ParseTrustedProxies(list)
		if err == nil {
			r.answers.TrustedProxies = t
			return nil
		}
		fmt.Fprintln(askOut(r.ask), err)
	}
	return UsageError{"no valid answer; pass --trusted-proxy instead"}
}

func caddyfileOtherError(path string) error {
	return fmt.Errorf("%s serves sites that setup did not write. Bulwark needs this machine's Caddy for itself, also with --no-caddy (then only on port 3000). Move those sites to another proxy or machine, or move the file away if nothing needs it, and run setup again. If another proxy holds ports 80 and 443, --no-caddy keeps it in front of Bulwark", path)
}

// installBinary puts this binary at /usr/local/bin/bulwark.
func (r *run) installBinary(ctx context.Context) error {
	self, err := os.Executable()
	if err != nil {
		return fail("install the bulwark binary", err, rerun)
	}
	self, _ = filepath.EvalSymlinks(self)
	dst := r.p.Binary()
	if same(self, dst) {
		r.o.ok("bulwark %s is in %s", r.env.Version, dst)
		return nil
	}
	b, err := os.ReadFile(self)
	if err != nil {
		return fail("install the bulwark binary", err, rerun)
	}
	changed, err := WriteIfChanged(dst, b, 0o755)
	if err != nil {
		return fail("install the bulwark binary", err, rerun)
	}
	r.binaryChanged = changed
	r.o.ok("installed bulwark %s to %s", r.env.Version, dst)
	return nil
}

func same(a, b string) bool {
	fa, err1 := os.Stat(a)
	fb, err2 := os.Stat(b)
	return err1 == nil && err2 == nil && os.SameFile(fa, fb)
}

// writeLayout writes the directories, install.json, webmail.env,
// setup.json and the update channel.
func (r *run) writeLayout(ctx context.Context) error {
	if err := agent.EnsureDirs(r.p); err != nil {
		return fail("create the host layout", err, rerun)
	}
	var in *layout.Install
	switch {
	case r.prevInstall != nil:
		c := *r.prevInstall
		in = &c
		in.Hostname, in.Proxy = r.answers.Hostname, r.proxyMode()
	case r.adopt != nil:
		in = r.adopt.Install(r.answers.Hostname, r.proxyMode())
	default:
		in = &layout.Install{Schema: 1, Hostname: r.answers.Hostname, Proxy: r.proxyMode(),
			DataLayout: layout.LayoutSingle, EnvFile: "/etc/bulwark/webmail.env"}
	}
	if r.answers.MailProxy && !in.MailProxy {
		in.MailProxy = true
		// A running webmail needs a new container to reach the proxy.
		r.mailProxyAdded = r.prevInstall != nil
	}
	if err := in.Validate(); err != nil {
		return fail("write install.json", err, rerun)
	}
	r.in = in
	b, _ := json.MarshalIndent(in, "", "  ")
	changed, err := WriteIfChanged(r.p.InstallFile(), append(b, '\n'), 0o644)
	if err != nil {
		return fail("write install.json", err, rerun)
	}
	if changed {
		r.settingsChanged = true
	}
	r.o.ok("wrote %s", r.p.InstallFile())

	if err := r.writeEnv(); err != nil {
		return err
	}

	if r.answers.JMAPURL != "" {
		r.rec.JMAPURL = r.answers.JMAPURL
	}
	r.rec.TrustedProxies = r.answers.TrustedProxies
	if r.opts.Set["--email"] {
		r.rec.Email = r.opts.Email
	}
	if r.adopt != nil {
		r.rec.Adopted = &AdoptedRecord{Container: r.adopt.Container, Project: r.adopt.Project, WorkingDir: r.adopt.WorkingDir}
	}
	if err := r.rec.Save(r.setupRecordPath()); err != nil {
		return fail("write setup.json", err, rerun)
	}

	if r.opts.Set["--channel"] {
		s, err := agent.LoadSettings(r.p)
		if err != nil {
			return fail("set the update channel", err, rerun)
		}
		if s.Channel != r.opts.Channel {
			s.Channel = r.opts.Channel
			if err := agent.SaveSettings(r.p, s); err != nil {
				return fail("set the update channel", err, rerun)
			}
			r.settingsChanged = true
		}
		r.o.ok("update channel %s", r.opts.Channel)
	}
	return nil
}

// writeEnv writes webmail.env: imported from an adopted install, or new.
// Existing values and secrets are kept.
func (r *run) writeEnv() error {
	path := filepath.Join(r.p.Root, r.in.EnvFile)
	var vars []EnvVar
	existing, err := os.ReadFile(path)
	fresh := errors.Is(err, os.ErrNotExist)
	if err != nil && !fresh {
		return fail("write webmail.env", err, rerun)
	}
	if !fresh {
		vars = ParseEnvFile(existing)
	} else if r.adopt != nil {
		vars = append(vars, r.adopt.Env...)
	}
	if _, has := EnvValue(vars, "SESSION_SECRET"); fresh && r.adopt == nil && !has {
		vars = SetEnv(vars, "SESSION_SECRET", randomHex(32))
	}
	modeChanged := r.prevInstall != nil && r.prevInstall.Proxy != r.in.Proxy
	if fresh || modeChanged {
		cur, _ := EnvValue(vars, "TRUSTED_PROXY_DEPTH")
		adopted := fresh && r.adopt != nil
		if adopted {
			r.rec.LocalProxyDepth = ProxyDepth(layout.ProxyLocal, cur, true)
		} else if modeChanged && r.prevInstall.Proxy == layout.ProxyLocal {
			if n := proxyCount(cur); n >= 1 {
				r.rec.LocalProxyDepth = strconv.Itoa(n)
			}
		}
		depth := ProxyDepth(r.in.Proxy, cur, adopted)
		if r.in.Proxy == layout.ProxyLocal && !adopted && r.rec.LocalProxyDepth != "" {
			depth = r.rec.LocalProxyDepth
		}
		vars = SetEnv(vars, "TRUSTED_PROXY_DEPTH", depth)
	}
	vars = SetEnv(vars, "BULWARK_UPDATER_DIR", layout.UpdaterDirInContainer)
	if _, has := EnvValue(vars, "JMAP_SERVER_URL"); has && r.opts.Set["--jmap-url"] {
		vars = SetEnv(vars, "JMAP_SERVER_URL", r.opts.JMAPURL)
	}
	content, err := FormatEnvFile(EnvHeader, vars)
	if err != nil {
		return fail("write webmail.env", err, "Fix the variable in the old container's environment and run setup again.")
	}
	changed, err := WriteIfChanged(path, content, 0o600)
	if err != nil {
		return fail("write webmail.env", err, rerun)
	}
	if changed && !fresh {
		r.envChanged = true
		r.o.ok("updated %s", path)
	} else {
		r.o.ok("wrote %s", path)
	}
	return nil
}

// writeCaddyfile writes the main Caddyfile and a first upstream file
// before Caddy is installed, so its first start already serves Bulwark.
func (r *run) writeCaddyfile(ctx context.Context) error {
	path := r.p.Caddyfile()
	old, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return fail("write the Caddyfile", err, rerun)
	}
	cfg, err := r.p.LoadConfig()
	if err != nil {
		return fail("write the Caddyfile", err, rerun)
	}
	content := proxy.MainCaddyfile(r.in, r.p.Real(r.p.CaddyUpstream()), r.rec.Email, cfg.ACMECA, r.trustedProxies())
	switch ClassifyCaddyfile(old) {
	case CaddyfileOther:
		return fail("write the Caddyfile", caddyfileOtherError(path), rerun)
	case CaddyfileStock:
		if string(old) != content {
			bak := BackupName(path, time.Now())
			if err := os.WriteFile(bak, old, 0o644); err != nil {
				return fail("write the Caddyfile", err, rerun)
			}
			r.rec.CaddyfileBackup = bak
			r.rec.Save(r.setupRecordPath())
			r.o.note("replaced Caddy's example Caddyfile; the old one is in %s", bak)
		}
	}
	if _, err := WriteIfChanged(path, []byte(content), 0o644); err != nil {
		return fail("write the Caddyfile", err, rerun)
	}
	if _, err := os.Stat(r.p.CaddyUpstream()); errors.Is(err, os.ErrNotExist) {
		port := layout.PortA
		if cur := r.st.Get().Current; cur != nil {
			port = engine.Port(cur.Slot)
		}
		up := proxy.Upstream(port, r.p.Real(r.p.StaticDir()), nil)
		if _, err := WriteIfChanged(r.p.CaddyUpstream(), []byte(up), 0o644); err != nil {
			return fail("write the Caddyfile", err, rerun)
		}
	}
	r.o.ok("wrote %s", path)
	return nil
}

const (
	dockerKeyring = "/etc/apt/keyrings/docker.asc"
	dockerList    = "/etc/apt/sources.list.d/docker.list"
	caddyKeyring  = "/etc/apt/keyrings/caddy-stable.asc"
	caddyList     = "/etc/apt/sources.list.d/caddy-stable.list"
)

// DockerSource is the apt line for Docker's repository.
func DockerSource(o OS, arch string) string {
	return fmt.Sprintf("deb [arch=%s signed-by=%s] https://download.docker.com/linux/%s %s stable\n", arch, dockerKeyring, o.ID, o.Codename)
}

// CaddySource is the apt line for Caddy's repository.
func CaddySource() string {
	return "deb [signed-by=" + caddyKeyring + "] https://dl.cloudsmith.io/public/caddy/stable/deb/debian any-version main\n"
}

// installPackages adds Docker's and Caddy's apt repositories and installs
// what is missing. An existing working Docker stays as it is.
func (r *run) installPackages(ctx context.Context) error {
	var pkgs []string
	addRepo := func(name, keyURL, keyring, list, line string) error {
		if _, err := os.Stat(keyring); err != nil {
			key, err := download(ctx, keyURL, 64<<10)
			if err != nil {
				return fail("add the "+name+" apt repository", err, "Check that this machine reaches "+keyURL+" and run setup again.")
			}
			if !strings.HasPrefix(strings.TrimSpace(string(key)), "-----BEGIN PGP PUBLIC KEY BLOCK-----") {
				return fail("add the "+name+" apt repository", fmt.Errorf("%s is not a PGP key", keyURL), rerun)
			}
			if _, err := WriteIfChanged(keyring, key, 0o644); err != nil {
				return fail("add the "+name+" apt repository", err, rerun)
			}
		}
		if _, err := WriteIfChanged(list, []byte(line), 0o644); err != nil {
			return fail("add the "+name+" apt repository", err, rerun)
		}
		return nil
	}
	if !r.dockerOK {
		if r.sys.Has("dockerd") {
			// Installed but not running: start it rather than adding a second
			// Docker.
			if err := r.sys.systemctl(ctx, "enable", "--now", "docker"); err != nil {
				return fail("start Docker", err, "Docker is installed but does not start; `journalctl -u docker` says why.")
			}
		} else {
			if err := addRepo("Docker", "https://download.docker.com/linux/"+r.osi.ID+"/gpg", dockerKeyring, dockerList, DockerSource(r.osi, runtime.GOARCH)); err != nil {
				return err
			}
			pkgs = append(pkgs, "docker-ce", "docker-ce-cli", "containerd.io")
		}
	}
	if err := r.daemonJSON(ctx); err != nil {
		return err
	}
	if !r.sys.Has("caddy") {
		if err := addRepo("Caddy", "https://dl.cloudsmith.io/public/caddy/stable/gpg.key", caddyKeyring, caddyList, CaddySource()); err != nil {
			return err
		}
		pkgs = append(pkgs, "caddy")
	}
	for _, p := range []string{"unattended-upgrades", "ca-certificates"} {
		if !r.sys.dpkgInstalled(ctx, p) {
			pkgs = append(pkgs, p)
		}
	}
	if !r.opts.SkipFirewall && !r.sys.Has("ufw") && r.foreignFirewall(ctx) == "" {
		pkgs = append(pkgs, "ufw")
	}
	if len(pkgs) == 0 {
		r.o.ok("Docker, Caddy and unattended-upgrades are installed")
	} else {
		fmt.Fprintf(r.o.w, "      installing %s (takes a minute)\n", strings.Join(pkgs, " "))
		if err := r.sys.apt(ctx, "update"); err != nil {
			return fail("apt-get update", err, rerun)
		}
		if err := r.sys.apt(ctx, append([]string{"install", "--no-install-recommends"}, pkgs...)...); err != nil {
			return fail("install packages", err, rerun)
		}
		for _, p := range pkgs {
			r.rec.Packages = addUnique(r.rec.Packages, p)
		}
		r.rec.Save(r.setupRecordPath())
		r.o.ok("installed %s", strings.Join(pkgs, " "))
	}
	if !r.sys.active(ctx, "docker") {
		if err := r.sys.systemctl(ctx, "enable", "--now", "docker"); err != nil {
			return fail("start Docker", err, "`journalctl -u docker` says why Docker does not start.")
		}
	}
	r.dockerOK = true
	return nil
}

// daemonJSON sets live-restore, so restarting Docker (an update of the
// package) keeps the webmail running.
func (r *run) daemonJSON(ctx context.Context) error {
	const path = "/etc/docker/daemon.json"
	old, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return fail("configure Docker", err, rerun)
	}
	merged, changed, err := MergeDaemonJSON(old)
	if err != nil {
		return fail("configure Docker", err, "Nothing in it was changed.")
	}
	if !changed {
		r.o.ok("Docker keeps containers running while it restarts (live-restore)")
		return nil
	}
	if _, err := WriteIfChanged(path, merged, 0o644); err != nil {
		return fail("configure Docker", err, rerun)
	}
	if r.dockerOK {
		// live-restore is one of the options a reload applies.
		if err := r.sys.systemctl(ctx, "reload", "docker"); err != nil {
			r.o.note("Docker did not reload its configuration (%v); live-restore applies after its next restart", err)
		}
	}
	r.o.ok("set live-restore in %s", path)
	return nil
}

// startCaddy validates the Caddyfile and starts or reloads Caddy.
func (r *run) startCaddy(ctx context.Context) error {
	tmp, err := os.MkdirTemp("", "bulwark-caddy-")
	if err != nil {
		return fail("check the Caddyfile", err, rerun)
	}
	defer os.RemoveAll(tmp)
	if _, err := r.sys.run(ctx, nil, []string{"XDG_DATA_HOME=" + tmp, "XDG_CONFIG_HOME=" + tmp, "HOME=" + tmp},
		"caddy", "validate", "--config", r.p.Caddyfile(), "--adapter", "caddyfile"); err != nil {
		return fail("check the Caddyfile", err, rerun)
	}
	if err := r.sys.systemctl(ctx, "enable", "caddy"); err != nil {
		return fail("start Caddy", err, rerun)
	}
	if r.holdsPort() {
		// The old container still has 127.0.0.1:3000; Caddy takes it over
		// once that one stops.
		r.sys.systemctl(ctx, "stop", "caddy")
		r.o.ok("Caddy is ready and starts once %s stops", r.adopt.Container)
		return nil
	}
	return r.reloadCaddy(ctx)
}

// holdsPort reports whether the container setup takes over publishes the
// port Caddy listens on.
func (r *run) holdsPort() bool {
	return r.adopt != nil && r.prevInstall == nil && r.adopt.PublishedPort == strconv.Itoa(layout.ProxyCheckPort)
}

// reloadCaddy starts Caddy, or reloads it when it runs.
func (r *run) reloadCaddy(ctx context.Context) error {
	if r.sys.active(ctx, "caddy") {
		if err := r.sys.systemctl(ctx, "reload", "caddy"); err != nil {
			if r.switching() {
				// Caddy keeps the old configuration after a failed reload;
				// a restart would drop it too.
				return fail("start Caddy", err, "`journalctl -u caddy` says why Caddy did not take the new configuration.")
			}
			if err := r.sys.systemctl(ctx, "restart", "caddy"); err != nil {
				return fail("start Caddy", err, "`journalctl -u caddy` says why Caddy does not start.")
			}
		}
	} else if err := r.sys.systemctl(ctx, "restart", "caddy"); err != nil {
		return fail("start Caddy", err, "`journalctl -u caddy` says why Caddy does not start.")
	}
	// A port taken meanwhile stops Caddy right after it started.
	time.Sleep(2 * time.Second)
	if !r.sys.active(ctx, "caddy") {
		return fail("start Caddy", errors.New("Caddy stopped right after it started"), "`journalctl -u caddy` says why (often a port another program holds). "+rerun)
	}
	if t := r.trustedProxies(); len(t) > 0 {
		r.o.ok("Caddy answers on port 3000, to this machine and %s only (no certificates)", strings.Join(t, ", "))
	} else if r.in.Proxy == layout.ProxyLocal {
		r.o.ok("Caddy answers on http://127.0.0.1:3000 (no public ports, no certificates)")
	} else {
		r.o.ok("Caddy serves https://%s and gets its certificate", r.in.Hostname)
	}
	return nil
}

func (r *run) foreignFirewall(ctx context.Context) string {
	fwd := r.sys.active(ctx, "firewalld")
	nft := ""
	if r.sys.Has("nft") {
		nft, _ = r.sys.Run(ctx, "nft", "list", "ruleset")
	}
	var dumps []IptablesDump
	for _, c := range []string{"iptables-legacy-save", "ip6tables-legacy-save", "iptables-nft-save", "ip6tables-nft-save"} {
		if r.sys.Has(c) {
			if out, err := r.sys.Run(ctx, c); err == nil {
				dumps = append(dumps, IptablesDump{Cmd: c, Dump: out})
			}
		}
	}
	return ForeignFirewall(fwd, nft, dumps)
}

// firewall opens SSH (and 80, 443 with Caddy) in ufw. It never closes
// the port of the SSH session it runs in.
func (r *run) firewall(ctx context.Context) error {
	local := r.in.Proxy == layout.ProxyLocal
	trusted := r.trustedProxies()
	remote := ""
	if len(trusted) > 0 {
		remote = fmt.Sprintf(". Let TCP %d in from %s only", layout.ProxyCheckPort, strings.Join(trusted, ", "))
	}
	if r.opts.SkipFirewall {
		r.o.skip("firewall (--skip-firewall)%s", remote)
		return nil
	}
	if reason := r.foreignFirewall(ctx); reason != "" && (!r.rec.UFWEnabled || r.rec.FirewallLeft) {
		open := "22"
		if !local {
			open = "22, 80 and 443"
		}
		r.o.note("left the firewall alone: %s. Make sure it lets TCP %s in%s", reason, open, remote)
		return nil
	}
	if !r.sys.Has("ufw") {
		r.o.note("ufw is not installed, the firewall was left alone%s", remote)
		return nil
	}
	var want []string
	if r.opts.SSHOff {
		want = WebPorts(local)
	} else {
		sshdT, _ := r.sys.Run(ctx, "sshd", "-T")
		ssOut, _ := r.sys.Run(ctx, "ss", "-Hltnp")
		want = FirewallPorts(SSHPorts(sshdT, ParseSS(ssOut), os.Getenv("SSH_CONNECTION")), local)
	}
	want = append(want, ProxyRules(trusted)...)
	added, _ := r.sys.Run(ctx, "ufw", "show", "added")
	have := map[string]bool{}
	for _, l := range strings.Split(added, "\n") {
		if rule, ok := strings.CutPrefix(strings.TrimSpace(l), "ufw allow "); ok {
			have[rule] = true
		}
	}
	wantSet, refused := map[string]bool{}, map[string]bool{}
	for _, p := range want {
		wantSet[p] = true
		if have[p] {
			// On a machine image the first boot opened 80 itself, for the
			// DNS check; the rule is setup's all the same.
			if r.opts.Baked != nil {
				r.rec.Firewall = addUnique(r.rec.Firewall, p)
			}
			continue
		}
		if _, err := r.sys.Run(ctx, "ufw", append([]string{"allow"}, strings.Fields(p)...)...); err != nil {
			// ufw takes no rule for an IPv6 proxy with IPV6=no in /etc/default/ufw.
			if strings.HasPrefix(p, "from ") && strings.Contains(err.Error(), "IPv6 support not enabled") {
				r.o.note("ufw has IPv6 switched off, so your proxy can't reach this server from %s. Set IPV6=yes in /etc/default/ufw, run `sudo ufw reload` and this setup again, or name the proxy's IPv4 address with --trusted-proxy", strings.Fields(p)[1])
				refused[p] = true
				continue
			}
			return fail("firewall", err, rerun)
		}
		r.rec.Firewall = addUnique(r.rec.Firewall, p)
	}
	// Switching to --no-caddy closes the web ports setup opened before, and
	// port 3000 closes for a proxy that is no longer trusted.
	var keep []string
	for _, p := range r.rec.Firewall {
		if wantSet[p] {
			keep = append(keep, p)
			continue
		}
		if r.rec.FirewallLeft {
			// The admin's by now, maybe.
			keep = append(keep, p)
			r.o.note("left the firewall rule for %s from an earlier install; `ufw delete allow %s` removes it if you don't need it", p, p)
			continue
		}
		r.sys.Run(ctx, "ufw", append([]string{"delete", "allow"}, strings.Fields(p)...)...)
	}
	r.rec.Firewall = keep
	st, _ := r.sys.Run(ctx, "ufw", "status")
	if !UFWActive(st) {
		for _, args := range [][]string{{"default", "deny", "incoming"}, {"default", "allow", "outgoing"}, {"--force", "enable"}} {
			if _, err := r.sys.Run(ctx, "ufw", args...); err != nil {
				return fail("firewall", err, rerun)
			}
		}
		r.rec.UFWEnabled = true
	}
	if err := r.rec.Save(r.setupRecordPath()); err != nil {
		return fail("firewall", err, rerun)
	}
	want = slices.DeleteFunc(want, func(p string) bool { return refused[p] })
	if len(want) == 0 {
		r.o.ok("firewall lets nothing in")
		return nil
	}
	r.o.ok("firewall lets in TCP %s", strings.Join(want, ", "))
	return nil
}

// installUnits writes the systemd units and enables the agent.
func (r *run) installUnits(ctx context.Context) error {
	for _, n := range units.Names() {
		b, err := units.Content(n)
		if err != nil {
			return fail("install the units", err, rerun)
		}
		changed, err := WriteIfChanged(filepath.Join(r.p.SystemdDir(), n), b, 0o644)
		if err != nil {
			return fail("install the units", err, rerun)
		}
		r.unitsChanged = r.unitsChanged || changed
	}
	if r.unitsChanged {
		if err := r.sys.systemctl(ctx, "daemon-reload"); err != nil {
			return fail("install the units", err, rerun)
		}
	}
	if err := r.sys.systemctl(ctx, "enable", "bulwark-agent.service"); err != nil {
		return fail("install the units", err, rerun)
	}
	r.o.ok("installed the bulwark-agent service")
	return nil
}

// firstWebmail installs the first webmail through the agent's engine
// when nothing runs yet.
func (r *run) firstWebmail(ctx context.Context) error {
	if cur := r.st.Get().Current; cur != nil {
		r.o.ok("webmail %s is installed", cur.Version)
		return nil
	}
	if r.sys.active(ctx, "bulwark-agent") {
		// The agent would install the newest release by itself meanwhile.
		r.sys.systemctl(ctx, "stop", "bulwark-agent")
	}
	cfg, err := r.p.LoadConfig()
	if err != nil {
		return fail("install the webmail", err, rerun)
	}
	// A short watch: setup checks readiness through the proxy itself, and
	// the agent watches the container from here on.
	cfg.Watch = 20 * time.Second
	eng := r.env.NewEngine(r.p, r.in, cfg, r.st)
	pick := &versionsrv.Pick{Candidate: versionsrv.Candidate{Version: r.version}}
	target := (&agent.Agent{Cfg: cfg}).Target(settings.ChannelStable, pick)
	if b := r.opts.Baked; b != nil && b.Version == r.version && b.Repo == target.Image.Repo {
		if _, err := r.sys.Run(ctx, "docker", "image", "inspect", "--format", "{{.Id}}", b.Ref()); err == nil {
			target = bakedTarget(target, b)
		}
	}

	id := runlog.NewID(time.Now(), "setup")
	rl, err := runlog.Open(id, time.Now, r.p.LogDir(), r.p.OutLogsDir())
	if err != nil {
		return fail("install the webmail", err, rerun)
	}
	defer rl.Close()
	rl.Echo = func(s string) { fmt.Fprintf(r.o.w, "      | %s\n", s) }

	if r.adopt != nil {
		// The download happens while the old container still serves; the
		// engine verifies the image before it runs it.
		if _, err := r.sys.Run(ctx, "docker", "pull", "--quiet", target.Tag); err != nil {
			return fail("download the webmail", err, r.adopt.Container+" still runs as before. "+rerun)
		}
		if err := r.stopAdopted(ctx, eng, rl); err != nil {
			return err
		}
		if r.holdsPort() {
			if err := r.reloadCaddy(ctx); err != nil {
				r.restartAdopted(ctx)
				return err
			}
		}
	}
	run := eng.Update(ctx, target, rl)
	r.newContainer = true
	if run.Result != control.ResultOK {
		reason := "failed"
		if run.Reason != nil {
			reason = string(*run.Reason)
			if m := codes.Meaning(*run.Reason); m != "" {
				reason += " (" + m + ")"
			}
		}
		how := "`sudo bulwark logs --run " + id + "` has the whole log. " + rerun
		if r.adopt != nil {
			r.restartAdopted(ctx)
			how = r.adopt.Container + " runs again as before. " + how
		}
		return fail("install the webmail", fmt.Errorf("webmail %s: %s", r.version, reason), how)
	}
	if cfg.AllowUnsigned && !target.Local {
		r.o.ok("webmail %s runs (digest-pinned, not verified: dev.json allows unsigned images)", r.version)
	} else {
		r.o.ok("webmail %s runs (digest-pinned, build provenance verified)", r.version)
	}
	return nil
}

// bakedTarget is t as the image that lies in this machine's image store.
func bakedTarget(t engine.Target, b *layout.Baked) engine.Target {
	t.Image.Digest, t.Image.SignedAt, t.Image.Commit = b.Digest, b.SignedAt, b.Commit
	t.Local = true
	return t
}

// stopAdopted backs up the old container's data, then stops it and keeps
// it from starting again.
func (r *run) stopAdopted(ctx context.Context, eng *engine.Engine, rl *runlog.Log) error {
	a := r.adopt
	if eng.Backups != nil {
		id := runlog.NewID(time.Now(), "adopt")
		if _, err := eng.Backups.Create(ctx, id, a.ImageID, r.adoptedVersion(ctx), "", r.in, time.Now(), rl.Printf); err != nil {
			return fail("back up the existing install", err, a.Container+" still runs as before. "+rerun)
		}
		r.o.ok("backed up %s's data (backup %s)", a.Container, id)
	}
	if _, err := r.sys.Run(ctx, "docker", "update", "--restart", "no", a.ID); err != nil {
		return fail("stop the existing install", err, rerun)
	}
	if _, err := r.sys.Run(ctx, "docker", "stop", "--time", "30", a.ID); err != nil {
		return fail("stop the existing install", err, rerun)
	}
	r.o.ok("stopped %s and set its restart policy to \"no\" (kept, with its compose file)", a.Container)
	return nil
}

func (r *run) restartAdopted(ctx context.Context) {
	a := r.adopt
	if r.holdsPort() {
		// Give the port back.
		r.sys.systemctl(ctx, "stop", "caddy")
	}
	policy := r.adoptRaw.HostConfig.RestartPolicy.Name
	if policy == "" {
		policy = "unless-stopped"
	}
	r.sys.Run(ctx, "docker", "update", "--restart", policy, a.ID)
	if a.Running {
		r.sys.Run(ctx, "docker", "start", a.ID)
	}
}

// startAgent starts the agent, or restarts it when its binary, units or
// settings changed or the webmail does not run, and waits for its
// heartbeat.
func (r *run) startAgent(ctx context.Context) error {
	restart := r.binaryChanged || r.unitsChanged || r.settingsChanged || !r.sys.active(ctx, "bulwark-agent")
	// install.sh replaces the binary before setup runs.
	var hb control.Heartbeat
	if b, err := os.ReadFile(filepath.Join(r.p.OutDir(), "heartbeat.json")); err == nil && json.Unmarshal(b, &hb) == nil && hb.AgentVersion != r.env.Version {
		restart = true
	}
	if cur := r.st.Get().Current; cur != nil && !restart {
		var dk docker.CLI
		if c, err := dk.Inspect(ctx, engine.Container(cur.Slot)); err != nil || !c.Running {
			// The agent puts the container back when it starts.
			restart = true
		}
	}
	since := time.Now().Add(-time.Second)
	if restart {
		r.agentRestart = true
		if err := r.sys.systemctl(ctx, "restart", "bulwark-agent.service"); err != nil {
			return fail("start the agent", err, "`journalctl -u bulwark-agent` says why it does not start. "+rerun)
		}
	} else {
		since = time.Time{}
	}
	deadline := time.Now().Add(90 * time.Second)
	for time.Now().Before(deadline) {
		var hb control.Heartbeat
		if b, err := os.ReadFile(filepath.Join(r.p.OutDir(), "heartbeat.json")); err == nil && json.Unmarshal(b, &hb) == nil && hb.At.After(since) {
			r.o.ok("the Bulwark agent runs and keeps the webmail up to date")
			return nil
		}
		time.Sleep(time.Second)
	}
	return fail("start the agent", errors.New("no heartbeat from the agent within 90 seconds"), "`journalctl -u bulwark-agent` says why. "+rerun)
}

// upgradeWebmail asks the agent for --version, or for this installer's
// version when the webmail is older, on a stable install.
func (r *run) upgradeWebmail(ctx context.Context) error {
	cur := r.st.Get().Current
	if fresh, err := state.Open(r.p.StateFile()); err == nil {
		cur = fresh.Get().Current
	}
	if cur == nil || cur.Version == r.version {
		return nil
	}
	if !r.opts.Set["--version"] && (cur.Channel != settings.ChannelStable || !semver.Less(cur.Version, r.version)) {
		return nil
	}
	fmt.Fprintf(r.o.w, "      updating the webmail from %s to %s\n", cur.Version, r.version)
	var data json.RawMessage
	var err error
	for i := 0; i < 30; i++ {
		data, err = api.Call(ctx, r.p.Socket(), api.Request{Cmd: api.CmdUpdate, Version: r.version, Force: r.opts.Set["--version"]}, nil)
		if !errors.Is(err, api.ErrNoAgent) {
			break
		}
		time.Sleep(time.Second)
	}
	if err != nil {
		return fail("update the webmail", err, "The running version stays. `sudo bulwark logs` has the log.")
	}
	var run control.Run
	json.Unmarshal(data, &run)
	if run.Result != control.ResultOK {
		return fail("update the webmail", fmt.Errorf("update to %s: %s", r.version, run.Result), "The previous version runs. `sudo bulwark logs` has the log.")
	}
	r.newContainer = true
	r.o.ok("updated the webmail to %s", r.version)
	return nil
}

// restartWebmail restarts the running webmail through the agent when
// webmail.env changed, so the change applies now. The agent starts the
// new container next to the old one and switches over, so no request is
// dropped.
func (r *run) restartWebmail(ctx context.Context) error {
	if !(r.envChanged || r.mailProxyAdded) || r.newContainer {
		return nil
	}
	if fresh, err := state.Open(r.p.StateFile()); err != nil || fresh.Get().Current == nil {
		return nil
	}
	r.webmailRestart = true
	if err := r.agentRestartWebmail(ctx); err != nil {
		return fail("restart the webmail", err, "`sudo bulwark logs` has the log.")
	}
	r.o.ok("restarted the webmail with the new settings, without dropping requests")
	return nil
}

func (r *run) agentRestartWebmail(ctx context.Context) error {
	var data json.RawMessage
	var err error
	for i := 0; i < 30; i++ {
		data, err = api.Call(ctx, r.p.Socket(), api.Request{Cmd: api.CmdRestart}, nil)
		if !errors.Is(err, api.ErrNoAgent) && !isBusy(err) {
			break
		}
		time.Sleep(time.Second)
	}
	if err != nil {
		return err
	}
	var run control.Run
	json.Unmarshal(data, &run)
	if run.Result != control.ResultOK {
		reason := run.Result
		if run.Reason != nil {
			reason += " (" + string(*run.Reason) + ")"
		}
		return fmt.Errorf("restart: %s", reason)
	}
	return nil
}

// isBusy reports the agent refusing a request while another run is in
// progress, which ends by itself.
func isBusy(err error) bool {
	var ae *api.Error
	return errors.As(err, &ae) && ae.Code == codes.Busy
}

// waitReady waits until the webmail answers /api/ready through Caddy.
func (r *run) waitReady(ctx context.Context) error {
	url := fmt.Sprintf("http://127.0.0.1:%d/api/ready", layout.ProxyCheckPort)
	hc := &http.Client{Timeout: 5 * time.Second}
	deadline := time.Now().Add(3 * time.Minute)
	for time.Now().Before(deadline) {
		if resp, err := hc.Get(url); err == nil {
			io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
			resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				r.o.ok("the webmail answers through Caddy")
				return nil
			}
		}
		time.Sleep(2 * time.Second)
	}
	return fail("wait for the webmail", errors.New("/api/ready did not answer 200 through Caddy within 3 minutes"),
		"`sudo bulwark status` and `journalctl -u caddy` show what is wrong. "+rerun)
}

// result builds the URLs and the setup link.
func (r *run) result(ctx context.Context) (*Result, error) {
	cur := r.st.Get().Current
	if fresh, err := state.Open(r.p.StateFile()); err == nil && fresh.Get().Current != nil {
		cur = fresh.Get().Current
	}
	res := &Result{Proxy: r.in.Proxy, Hostname: r.in.Hostname, Version: r.version}
	if cur != nil {
		res.Version = cur.Version
	}
	switch {
	case r.in.Hostname != "":
		res.URL = "https://" + r.in.Hostname
	default:
		res.URL = fmt.Sprintf("http://127.0.0.1:%d", layout.ProxyCheckPort)
	}
	if t := r.trustedProxies(); len(t) > 0 {
		r.o.note("point your proxy at port %d of this machine; only %s can reach it. It is plain HTTP, so keep that connection on a private network or a VPN", layout.ProxyCheckPort, strings.Join(t, ", "))
	} else if r.in.Proxy == layout.ProxyLocal {
		r.o.note("point your proxy at http://127.0.0.1:%d", layout.ProxyCheckPort)
		if r.adopt != nil && r.adopt.PublishedPort != "" && r.adopt.PublishedPort != "3000" {
			r.o.note("%s published port %s; your proxy has to use 127.0.0.1:3000 now", r.adopt.Container, r.adopt.PublishedPort)
		}
		if r.adopt != nil && r.adopt.RemotePort() {
			r.o.note("%s published port 3000 to other machines; Caddy answers on 127.0.0.1:3000 only. For a proxy on another machine run `sudo bulwark setup --trusted-proxy ADDRESS`", r.adopt.Container)
		}
	}
	res.AdminURL = res.URL + "/admin"
	if mp := r.st.Get().MailProxy; r.in.MailProxy && mp != nil && mp.Current != nil {
		res.MailProxy = mp.Current.Version
	}
	if r.adopt != nil {
		res.Adopted = r.adopt.Container
		for _, w := range r.watchtower {
			r.o.note("Watchtower (%s) also updates %s; remove it so it leaves Bulwark to the agent: docker rm -f %s", w, r.adopt.Container, w)
		}
	}
	if cur == nil {
		return res, nil
	}
	name := engine.Container(cur.Slot)
	if r.setupState(ctx) != "bootstrap" {
		return res, nil
	}
	if r.rec.JMAPURL != "" && r.adopt == nil {
		if err := r.seedJMAP(ctx, name); err != nil {
			r.o.note("could not fill in the JMAP server in the setup wizard (%v); enter it there", err)
		}
	}
	tok, err := r.setupToken(ctx, name)
	if err != nil {
		r.o.note("could not read the setup token (%v); `docker logs %s` shows the setup link", err, name)
		return res, nil
	}
	res.SetupLink = res.URL + "/setup#token=" + tok
	return res, nil
}

// setupState asks the webmail whether its setup wizard is open.
func (r *run) setupState(ctx context.Context) string {
	hc := &http.Client{Timeout: 5 * time.Second}
	resp, err := hc.Get(fmt.Sprintf("http://127.0.0.1:%d/api/setup/status", layout.ProxyCheckPort))
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	var s struct {
		State string `json:"state"`
	}
	json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&s)
	return s.State
}

// The webmail's admin directories, resolved the way lib/admin/paths.ts
// does.
const (
	stateDirSh  = `d=${ADMIN_STATE_DIR:-}; if [ -z "$d" ] && [ -n "${ADMIN_CONFIG_DIR:-}" ]; then d=$ADMIN_CONFIG_DIR/state; fi; if [ -z "$d" ] && [ -n "${ADMIN_DATA_DIR:-}" ]; then d=$ADMIN_DATA_DIR/state; fi; [ -n "$d" ] || d=/app/data/admin-state; `
	configDirSh = `c=${ADMIN_CONFIG_DIR:-${ADMIN_DATA_DIR:-/app/data/admin}}; `
)

// seedJMAP saves the JMAP URL as the setup wizard's first answer
// (config.json in the admin config directory), so the wizard opens with
// it filled in. It never touches an existing config.json.
func (r *run) seedJMAP(ctx context.Context, container string) error {
	b, _ := json.Marshal(map[string]string{"jmapServerUrl": r.rec.JMAPURL})
	_, err := r.sys.run(ctx, strings.NewReader(string(b)+"\n"), nil, "docker", "exec", "-i", container, "sh", "-c",
		configDirSh+`f=$c/config.json; [ -e "$f" ] && exit 0; umask 077; cat > "$f.bulwark-setup" && mv "$f.bulwark-setup" "$f"`)
	return err
}

// readTokenSh prints the token file in $d, a small regular file.
const readTokenSh = `f="$d/.setup-token"; [ -f "$f" ] && head -c 4096 "$f"`

// setupToken reads the one-time setup token the webmail wrote into its
// admin state directory at start.
func (r *run) setupToken(ctx context.Context, container string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	var last error
	for ctx.Err() == nil {
		out, err := r.sys.Run(ctx, "docker", "exec", container, "sh", "-c", stateDirSh+readTokenSh)
		if err == nil {
			var t struct {
				Token string `json:"token"`
			}
			if json.Unmarshal([]byte(out), &t) == nil && t.Token != "" && isHex(t.Token) {
				return t.Token, nil
			}
			err = errors.New("the token file is not what the webmail writes")
		}
		if last == nil || ctx.Err() == nil {
			last = err
		}
		time.Sleep(time.Second)
	}
	return "", last
}

func isHex(s string) bool {
	for _, c := range s {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return len(s) > 0
}

// Command bulwark is the Bulwark host agent and the admin's CLI.
package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/agent"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/backup"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/cli"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/docker"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/engine"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/plain"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/proxy"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/setup"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/state"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/verify"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/versionsrv"
)

// version is set at build time: -ldflags "-X main.version=1.24.1".
var version = "0.0.0-dev"

func main() {
	// What setup prints holds the output of commands and names from the host.
	setupEnv := setup.Env{Version: version, Stdin: os.Stdin, Stdout: plain.Writer{W: os.Stdout}, Stderr: plain.Writer{W: os.Stderr}, NewEngine: newEngine}
	os.Exit(cli.Main(cli.Env{
		Version:  version,
		Stdout:   os.Stdout,
		Stderr:   os.Stderr,
		RunAgent: runAgent,
		Guard: func(p layout.Paths) (string, error) {
			return agent.Guard(p, time.Now(), systemctl(p))
		},
		Setup:     func(args []string) int { return setup.Main(setupEnv, args) },
		Uninstall: func(args []string) int { return setup.UninstallMain(setupEnv, args) },
		Image:     func(args []string) int { return setup.ImageMain(setupEnv, args) },
		Firstboot: func(args []string) int { return setup.FirstbootMain(setupEnv, args) },
		Issue:     func(args []string) int { return setup.IssueMain(setupEnv, args) },
	}, os.Args[1:]))
}

// newEngine builds the engine the agent runs updates with; setup installs
// the first webmail through it too.
func newEngine(p layout.Paths, in *layout.Install, cfg layout.Config, st *state.Store) *engine.Engine {
	dk := &docker.CLI{Env: []string{"DOCKER_CONFIG=" + p.DockerConfigDir()}}
	local := &http.Client{Timeout: 10 * time.Second}
	return &engine.Engine{
		Paths: p, Install: in, Cfg: cfg, Docker: dk,
		Proxy:    &proxy.Caddy{Paths: p, Reload: cfg.CaddyReload, HTTP: local},
		Probe:    engine.HTTPProber{HTTP: local},
		Clock:    engine.RealClock{},
		Verifier: &verify.Verifier{TUFCache: p.TUFCacheDir()},
		Disk:     engine.RealDisk{},
		State:    st,
		Backups:  &backup.Store{Dir: p.BackupsDir(), Docker: dk},
	}
}

// realHost reports whether the paths are the machine's own; with --root
// the agent never touches systemd.
func realHost(p layout.Paths) bool { return p.Root == "" || p.Root == "/" }

func systemctl(p layout.Paths) func(args ...string) error {
	return func(args ...string) error {
		if !realHost(p) {
			return fmt.Errorf("systemctl %s: not on a real host (--root)", strings.Join(args, " "))
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		out, err := exec.CommandContext(ctx, "systemctl", args...).CombinedOutput()
		if err != nil {
			return fmt.Errorf("systemctl %s: %v: %s", strings.Join(args, " "), err, strings.TrimSpace(string(out)))
		}
		return nil
	}
}

func runAgent(p layout.Paths) error {
	logger := log.New(os.Stderr, "", 0)
	if os.Geteuid() != 0 {
		return fmt.Errorf("the agent runs as root")
	}
	in, err := p.LoadInstall()
	if err != nil {
		return err
	}
	cfg, err := p.LoadConfig()
	if err != nil {
		return err
	}
	if err := agent.EnsureDirs(p); err != nil {
		return err
	}
	st, err := state.Open(p.StateFile())
	if err != nil {
		return err
	}
	eng := newEngine(p, in, cfg, st)
	verifier := eng.Verifier.(*verify.Verifier)
	a := &agent.Agent{
		Paths: p, Install: in, Cfg: cfg, Version: version, Engine: eng, State: st,
		VS:    &versionsrv.Client{Base: cfg.VersionServer, HTTP: versionsrv.NewHTTPClient(), UA: "bulwark-agent/" + version},
		Clock: engine.RealClock{},
		Log:   logger,
	}
	eng.Changed = a.StatusChanged
	if realHost(p) {
		a.Reboot = func(ctx context.Context) error { return systemctl(p)("reboot") }
		a.SelfUpdater = &agent.BinaryUpdater{
			Paths: p, Cfg: cfg, Verifier: verifier, HTTP: agent.DownloadClient(), Arch: runtime.GOARCH,
			From: version, Now: time.Now, Systemctl: systemctl(p),
		}
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	logger.Printf("bulwark agent %s starting (root %s)", version, p.Root)
	if err := a.Prepare(ctx); err != nil {
		return err
	}
	go func() {
		if err := a.Serve(ctx); err != nil {
			logger.Printf("socket: %v", err)
		}
	}()
	return a.Run(ctx)
}

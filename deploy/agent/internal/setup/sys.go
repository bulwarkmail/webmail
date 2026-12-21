package setup

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"time"
)

// sys runs the host's commands with fixed argument vectors; nothing goes
// through a shell.
type sys struct{}

func (sys) run(ctx context.Context, stdin io.Reader, env []string, name string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = append(os.Environ(), env...)
	cmd.Stdin = stdin
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	cmd.WaitDelay = 10 * time.Second
	err := cmd.Run()
	s := out.String()
	if err != nil {
		msg := strings.TrimSpace(s)
		if len(msg) > 3000 {
			msg = "..." + msg[len(msg)-3000:]
		}
		if msg != "" {
			return s, fmt.Errorf("%s %s: %v\n%s", name, strings.Join(args, " "), err, msg)
		}
		return s, fmt.Errorf("%s %s: %v", name, strings.Join(args, " "), err)
	}
	return s, nil
}

// Run runs a command and returns its combined output.
func (s sys) Run(ctx context.Context, name string, args ...string) (string, error) {
	return s.run(ctx, nil, nil, name, args...)
}

// Has reports whether a program is on PATH.
func (sys) Has(name string) bool {
	_, err := exec.LookPath(name)
	return err == nil
}

// systemctl runs systemctl.
func (s sys) systemctl(ctx context.Context, args ...string) error {
	_, err := s.Run(ctx, "systemctl", args...)
	return err
}

// active reports whether a unit is active.
func (s sys) active(ctx context.Context, unit string) bool {
	out, _ := s.Run(ctx, "systemctl", "is-active", unit)
	return strings.TrimSpace(out) == "active"
}

// apt runs apt-get without questions, waiting for the dpkg lock (cloud-init
// and unattended-upgrades hold it on a fresh machine).
func (s sys) apt(ctx context.Context, args ...string) error {
	full := append([]string{"-q", "-y", "-o", "DPkg::Lock::Timeout=600",
		"-o", "Dpkg::Options::=--force-confdef", "-o", "Dpkg::Options::=--force-confold"}, args...)
	_, err := s.run(ctx, nil, []string{"DEBIAN_FRONTEND=noninteractive", "NEEDRESTART_MODE=a"}, "apt-get", full...)
	return err
}

// dpkgInstalled reports whether a package is installed.
func (s sys) dpkgInstalled(ctx context.Context, pkg string) bool {
	out, err := s.Run(ctx, "dpkg-query", "-W", "-f=${Status}", pkg)
	return err == nil && strings.Contains(out, "install ok installed")
}

// download fetches a small file over HTTPS.
func download(ctx context.Context, url string, max int64) ([]byte, error) {
	cctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	req, err := http.NewRequestWithContext(cctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s: HTTP %d", url, resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, max+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > max {
		return nil, fmt.Errorf("%s is larger than %d bytes", url, max)
	}
	return b, nil
}

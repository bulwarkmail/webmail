package setup

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/api"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/runlog"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/state"
)

// MailProxyEnvHeader starts legacy-proxy.env.
const MailProxyEnvHeader = `# Written by bulwark setup: the environment of the mail proxy, read when its
# container starts. Change it and run ` + "`bulwark restart --mail-proxy`" + `.
# VAULT_KEY seals the mail logins the proxy keeps. Without it everyone has to
# sign in again, so keep a copy together with your backups.
`

func randomKey() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.StdEncoding.EncodeToString(b)
}

// WriteMailProxyFiles creates the mail proxy's keys and the token it shares
// with the webmail. What is there already stays.
func WriteMailProxyFiles(p layout.Paths) error {
	var vars []EnvVar
	if b, err := os.ReadFile(p.MailProxyEnv()); err == nil {
		vars = ParseEnvFile(b)
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	missing := false
	for _, k := range []string{"VAULT_KEY", "SESSION_HMAC_KEY"} {
		if v, _ := EnvValue(vars, k); v == "" {
			vars = SetEnv(vars, k, randomKey())
			missing = true
		}
	}
	if missing {
		b, err := FormatEnvFile(MailProxyEnvHeader, vars)
		if err != nil {
			return err
		}
		if _, err := WriteIfChanged(p.MailProxyEnv(), b, 0o600); err != nil {
			return err
		}
	}
	// The containers' users read the token, nobody on the host but root does.
	for _, d := range []struct {
		path string
		mode os.FileMode
	}{{p.MailProxyDir(), 0o700}, {p.MailProxyTokenHostDir(), 0o755}} {
		if err := os.MkdirAll(d.path, d.mode); err != nil {
			return err
		}
		if err := os.Chmod(d.path, d.mode); err != nil {
			return err
		}
	}
	if b, err := os.ReadFile(p.MailProxyToken()); err == nil && len(strings.TrimSpace(string(b))) >= 32 {
		return nil
	} else if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	_, err := WriteIfChanged(p.MailProxyToken(), []byte(randomHex(32)+"\n"), 0o644)
	return err
}

// writeMailProxy writes the mail proxy's files, for an install that has one.
func (r *run) writeMailProxy(ctx context.Context) error {
	if !r.in.MailProxy {
		return nil
	}
	if _, err := os.Stat(r.p.MailProxyEnv()); errors.Is(err, os.ErrNotExist) {
		// New keys next to old data would only hide that the old ones are lost.
		if _, err := r.sys.Run(ctx, "docker", "volume", "inspect", layout.MailProxyVolume); err == nil {
			return fail("write "+r.p.MailProxyEnv(), fmt.Errorf("the file with the mail proxy's keys is missing, but its data is still in the volume %s", layout.MailProxyVolume),
				fmt.Sprintf("Put the file back from a backup and run setup again. If the keys are lost, delete the volume (`docker volume rm %s`): the mail servers have to be entered again and everyone signs in again, no mail is lost.", layout.MailProxyVolume))
		}
	}
	if err := WriteMailProxyFiles(r.p); err != nil {
		return fail("write the mail proxy's files", err, rerun)
	}
	r.o.ok("the mail proxy's keys are in %s", r.p.MailProxyEnv())
	return nil
}

// waitForAgent waits for the agent's current run, such as an update of the
// webmail: stopping the agent now would cut it off.
func (r *run) waitForAgent(ctx context.Context, every time.Duration) error {
	told := false
	for deadline := time.Now().Add(15 * time.Minute); ; time.Sleep(every) {
		data, err := api.Call(ctx, r.p.Socket(), api.Request{Cmd: api.CmdStatus}, nil)
		var s control.Status
		if err != nil || json.Unmarshal(data, &s) != nil || s.State == control.StateIdle {
			return nil
		}
		if time.Now().After(deadline) {
			return fail("install the mail proxy", fmt.Errorf("the agent is still busy (%s)", s.State), "`sudo bulwark status` says when it is done. "+rerun)
		}
		if !told {
			told = true
			r.o.note("waiting for the agent to finish its current run (%s)", s.State)
		}
	}
}

// firstMailProxy installs the mail proxy when the install has none yet.
func (r *run) firstMailProxy(ctx context.Context) error {
	if !r.in.MailProxy {
		return nil
	}
	if r.sys.active(ctx, "bulwark-agent") {
		// The agent keeps state.json in memory; setup must not write next to it.
		if mp := r.st.Get().MailProxy; mp != nil && mp.Current != nil {
			r.o.ok("mail proxy %s is installed", mp.Current.Version)
			return nil
		}
		if err := r.waitForAgent(ctx, 2*time.Second); err != nil {
			return err
		}
		r.agentStopped, r.agentRestart = true, true
		if err := r.sys.systemctl(ctx, "stop", "bulwark-agent"); err != nil {
			return fail("install the mail proxy", err, rerun)
		}
		st, err := state.Open(r.p.StateFile())
		if err != nil {
			return fail("install the mail proxy", err, rerun)
		}
		r.st = st
	}
	if mp := r.st.Get().MailProxy; mp != nil && mp.Current != nil {
		r.o.ok("mail proxy %s is installed", mp.Current.Version)
		return nil
	}
	cfg, err := r.p.LoadConfig()
	if err != nil {
		return fail("install the mail proxy", err, rerun)
	}
	eng := r.env.NewEngine(r.p, r.in, cfg, r.st)
	img, err := eng.NewestProxy(ctx)
	if err != nil {
		how := "Check that this machine reaches ghcr.io and run setup again."
		if codes.Of(err) == codes.UnknownVersion {
			how = "Run setup again when that version is out."
		}
		return fail("install the mail proxy", err, how)
	}
	id := runlog.NewID(time.Now(), "mail-proxy")
	rl, err := runlog.Open(id, time.Now, r.p.LogDir(), r.p.OutLogsDir())
	if err != nil {
		return fail("install the mail proxy", err, rerun)
	}
	defer rl.Close()
	rl.Echo = func(s string) { fmt.Fprintf(r.o.w, "      | %s\n", s) }
	run := eng.UpdateProxy(ctx, img, rl)
	if run.Result != control.ResultOK {
		reason := run.Result
		if run.Reason != nil {
			reason = string(*run.Reason)
			if m := codes.Meaning(*run.Reason); m != "" {
				reason += " (" + m + ")"
			}
		}
		return fail("install the mail proxy", fmt.Errorf("mail proxy %s: %s", img.Version, reason), "`sudo bulwark logs --run "+id+"` has the whole log. "+rerun)
	}
	if cfg.AllowUnsigned {
		r.o.ok("mail proxy %s runs (digest-pinned, not verified: dev.json allows unsigned images)", img.Version)
	} else {
		r.o.ok("mail proxy %s runs (digest-pinned, build provenance verified)", img.Version)
	}
	return nil
}

package setup

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/engine"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/state"
)

// IssueText is the console banner above the login prompt: the address,
// and the setup link while the setup wizard is open. \4 is agetty's
// escape for the machine's IPv4 address. trusted are the proxies on other
// machines that may reach the webmail.
func IssueText(in *layout.Install, trusted []string, version, link string) string {
	var b strings.Builder
	b.WriteString("\n")
	if in.Proxy == layout.ProxyLocal && len(trusted) > 0 {
		fmt.Fprintf(&b, "Bulwark Webmail %s answers your proxy (%s) on http://\\4:%d\n", version, strings.Join(trusted, ", "), layout.ProxyCheckPort)
	} else if in.Proxy == layout.ProxyLocal {
		fmt.Fprintf(&b, "Bulwark Webmail %s answers on http://127.0.0.1:%d on this machine (\\4);\n", version, layout.ProxyCheckPort)
		b.WriteString("point your proxy at it.\n")
	} else {
		fmt.Fprintf(&b, "Bulwark Webmail %s runs at https://%s (this machine: \\4)\n", version, in.Hostname)
	}
	if link != "" {
		fmt.Fprintf(&b, "\nFinish the setup in your browser (the link works for one hour):\n\n  %s\n", link)
	}
	b.WriteString("\n")
	return b.String()
}

// WriteIssue writes the banner, waiting up to wait for the webmail to say
// whether its setup wizard is still open, and has the running login
// prompts show it again.
func WriteIssue(ctx context.Context, p layout.Paths, wait time.Duration) error {
	in, err := p.LoadInstall()
	if err != nil {
		return err
	}
	st, err := state.Open(p.StateFile())
	if err != nil {
		return err
	}
	r := &run{p: p, in: in, st: st}
	rec, err := LoadSetupRecord(r.setupRecordPath())
	if err != nil {
		return err
	}
	version, link := "", ""
	if cur := st.Get().Current; cur != nil {
		version = cur.Version
		deadline := time.Now().Add(wait)
		s := r.setupState(ctx)
		for s == "" && time.Now().Before(deadline) {
			time.Sleep(3 * time.Second)
			s = r.setupState(ctx)
		}
		if s == "bootstrap" {
			if tok, err := r.setupToken(ctx, engine.Container(cur.Slot)); err == nil {
				base := "https://" + in.Hostname
				if in.Proxy == layout.ProxyLocal {
					base = fmt.Sprintf("http://127.0.0.1:%d", layout.ProxyCheckPort)
				}
				link = base + "/setup#token=" + tok
			}
		}
	}
	if err := writeIssueFile(p, IssueText(in, rec.TrustedProxies, version, link)); err != nil {
		return err
	}
	// Login prompts already on screen print the banner again.
	r.sys.Run(ctx, "agetty", "--reload")
	return nil
}

// writeIssueFile writes the banner for root only, whom the login prompts
// run as: whoever has the setup link can finish the setup.
func writeIssueFile(p layout.Paths, text string) error {
	_, err := WriteIfChanged(p.IssueFile(), []byte(text), 0o600)
	return err
}

// IssueMain runs `bulwark issue`.
func IssueMain(env Env, args []string) int {
	if len(args) > 0 {
		fmt.Fprintln(env.Stderr, "Usage: bulwark issue\n\nWrites the webmail's address and setup link above the console's login prompt.")
		return 2
	}
	if err := WriteIssue(context.Background(), layout.Default, 2*time.Minute); err != nil {
		fmt.Fprintf(env.Stderr, "bulwark issue: %v\n", err)
		return 1
	}
	return 0
}

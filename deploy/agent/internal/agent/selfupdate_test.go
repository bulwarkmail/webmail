package agent

import (
	"bytes"
	"testing"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/cli"
)

// The self-update checks the new binary's version through the CLI's own
// JSON output.
func TestReportedVersionReadsTheCLI(t *testing.T) {
	var out bytes.Buffer
	if code := cli.Main(cli.Env{Version: "0.0.0-dryrun.5", Stdout: &out, Stderr: &out}, []string{"version", "--json"}); code != 0 {
		t.Fatalf("bulwark version --json exited %d: %s", code, out.String())
	}
	if got := reportedVersion(out.Bytes()); got != "0.0.0-dryrun.5" {
		t.Fatalf("reportedVersion(%s) = %q", out.String(), got)
	}
	if got := reportedVersion([]byte("not json")); got != "" {
		t.Fatalf("reportedVersion of garbage = %q", got)
	}
}

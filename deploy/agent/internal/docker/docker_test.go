package docker

import (
	"context"
	"slices"
	"testing"
	"time"
)

func TestRunArgsConfineTheContainer(t *testing.T) {
	args := RunArgs(RunSpec{Name: "bulwark-webmail-a", Image: "repo@sha256:aa", HostPort: 3001, StopTimeout: 90 * time.Second})
	for flag, value := range map[string]string{
		"--publish":      "127.0.0.1:3001:3000",
		"--security-opt": "no-new-privileges",
		"--cap-drop":     "ALL",
		"--pids-limit":   "2048",
	} {
		if i := slices.Index(args, flag); i < 0 || args[i+1] != value {
			t.Errorf("no %s %s in %q", flag, value, args)
		}
	}
	if args[len(args)-1] != "repo@sha256:aa" {
		t.Errorf("the image is not the last argument: %q", args)
	}
}

// Only the first part of a long output is kept.
func TestOutputIsBounded(t *testing.T) {
	c := &CLI{Bin: "sh"}
	out := &limited{max: 1000}
	cmd := c.cmd(context.Background(), "-c", "head -c 5000000 /dev/zero")
	cmd.Stdout = out
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
	if n := len(out.String()); n != 1000 {
		t.Fatalf("kept %d bytes, want 1000", n)
	}
}

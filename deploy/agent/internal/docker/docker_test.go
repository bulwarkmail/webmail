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

func TestParseSize(t *testing.T) {
	for out, want := range map[string]Size{
		"12\t/data\n536870915\n":            {12 << 10, 536870915},
		"12\t/data\n":                       {12 << 10, 12 << 10},
		"12\t/data\n100\n":                  {12 << 10, 12 << 10},
		"12\t/data\n36893488147419103232\n": {12 << 10, 1 << 62},
	} {
		if got, err := parseSize(out); err != nil || got != want {
			t.Errorf("%q is %+v, %v; want %+v", out, got, err, want)
		}
	}
	if _, err := parseSize(""); err == nil {
		t.Error("no output is a size")
	}
}

// An export goes to the agent only, not into the container's log as well.
func TestHelperKeepsNoLog(t *testing.T) {
	args := helperArgs("image", "vol", "/data", true, nil, "tar")
	if i := slices.Index(args, "--log-driver"); i < 0 || args[i+1] != "none" {
		t.Errorf("%q", args)
	}
}

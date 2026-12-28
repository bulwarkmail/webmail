package setup

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A command that never stops printing ends instead of filling the memory.
func TestRunBoundsOutput(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	out, err := sys{}.Run(ctx, "cat", "/dev/zero")
	if err == nil || !strings.Contains(err.Error(), "more than 16 MiB") || len(err.Error()) > 200 {
		t.Fatalf("%.300v", err)
	}
	if len(out) > maxOutput {
		t.Fatalf("kept %d bytes", len(out))
	}
	out, err = sys{}.Run(ctx, "head", "-c", "1000000", "/dev/zero")
	if err != nil || len(out) != 1000000 {
		t.Fatalf("an ordinary output: %d bytes, %v", len(out), err)
	}
}

// The token file is read inside the container, where it may be anything.
func TestReadTokenFile(t *testing.T) {
	token := `{"token":"` + strings.Repeat("a", 64) + `","createdAt":"2026-12-21T10:00:00.000Z"}`
	read := func(prepare func(path string)) (string, error) {
		dir := t.TempDir()
		prepare(filepath.Join(dir, ".setup-token"))
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		out, err := exec.CommandContext(ctx, "sh", "-c", `d="$1"; `+readTokenSh, "sh", dir).Output()
		return string(out), err
	}
	if out, err := read(func(p string) { os.WriteFile(p, []byte(token), 0o600) }); err != nil || out != token {
		t.Fatalf("%q %v", out, err)
	}
	if out, err := read(func(p string) { os.WriteFile(p, []byte(strings.Repeat("x", 1<<20)), 0o600) }); err != nil || len(out) != 4096 {
		t.Fatalf("read %d bytes of a large file, %v", len(out), err)
	}
	if out, err := read(func(p string) { os.Symlink("/dev/zero", p) }); err == nil || out != "" {
		t.Fatalf("read %d bytes of a device", len(out))
	}
}

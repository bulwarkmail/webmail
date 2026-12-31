package docker

import (
	"archive/tar"
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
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

// Helpers fetch a digest-pinned image if Docker pruned it while the service
// was stopped, while Create (static file archiving) keeps --pull never.
func TestHelperArgsPullMissingAndCreatePullNever(t *testing.T) {
	args := helperArgs("ghcr.io/bulwarkmail/webmail@sha256:aa", "bulwark-data", "/data", true, []string{"DAC_READ_SEARCH"}, "stat", "-f")
	if i := slices.Index(args, "--pull"); i < 0 || args[i+1] != "missing" {
		t.Fatalf("helperArgs --pull = %q, want missing", args)
	}
	cargs := CreateArgs("bulwark-files", "ghcr.io/bulwarkmail/webmail@sha256:aa")
	if i := slices.Index(cargs, "--pull"); i < 0 || cargs[i+1] != "never" {
		t.Fatalf("CreateArgs --pull = %q, want never", cargs)
	}
}

func TestParseFSInfo(t *testing.T) {
	fs, err := parseFSInfo("abc123 1024 4096\n")
	if err != nil || fs.ID != "abc123" || fs.Free != 4<<20 || fs.BlockSize != 4096 {
		t.Fatalf("got %+v, %v", fs, err)
	}
	// Overflow guard: very large avail*bsize saturates instead of wrapping.
	fs, err = parseFSInfo("id1 18446744073709551615 4096\n")
	if err != nil || fs.Free != ^uint64(0) {
		t.Fatalf("overflow: %+v, %v", fs, err)
	}
	for _, bad := range []string{"", "onlytwo 10", "id bad 4096", "id 10 bad"} {
		if _, err := parseFSInfo(bad); err == nil {
			t.Errorf("parseFSInfo(%q) succeeded", bad)
		}
	}
}

func TestValidRestoreDir(t *testing.T) {
	d := NewRestoreDir()
	if !ValidRestoreDir(d) {
		t.Fatalf("NewRestoreDir() %q rejected", d)
	}
	for _, bad := range []string{"", ".bulwark-restore-", "other", ".bulwark-restore-../x", ".bulwark-restore-a/b", ".bulwark-restore-a b"} {
		if ValidRestoreDir(bad) {
			t.Errorf("ValidRestoreDir(%q) = true, want false", bad)
		}
	}
}

// Restore helpers keep tar in a networkless container with only the volume
// mounted and only the three capabilities restore needs.
func TestHelperArgsForRestore(t *testing.T) {
	args := helperArgs("img@sha256:aa", "bulwark-data", "/data", false, restoreCaps, "sh", "-c", stageScript, "restore", ".bulwark-restore-abc")
	for flag, want := range map[string]string{
		"--network":      "none",
		"--log-driver":   "none",
		"--user":         "0:0",
		"--security-opt": "no-new-privileges",
		"--cap-drop":     "ALL",
		"--label":        LabelHelper + "=1",
		"--volume":       "bulwark-data:/data",
	} {
		if i := slices.Index(args, flag); i < 0 || args[i+1] != want {
			t.Errorf("missing %s %s in %q", flag, want, args)
		}
	}
	var caps, vols []string
	for i := 0; i < len(args)-1; i++ {
		if args[i] == "--cap-add" {
			caps = append(caps, args[i+1])
		}
		if args[i] == "--volume" {
			vols = append(vols, args[i+1])
		}
	}
	if !slices.Equal(caps, []string{"CHOWN", "FOWNER", "DAC_OVERRIDE"}) {
		t.Errorf("caps = %v, want [CHOWN FOWNER DAC_OVERRIDE]", caps)
	}
	if !slices.Equal(vols, []string{"bulwark-data:/data"}) {
		t.Errorf("volumes = %v, want only bulwark-data:/data", vols)
	}
}

func TestRestoreScriptsSafetyInvariants(t *testing.T) {
	// Stage creates a fresh 0700 root directory without -p so pre-existing
	// files or symlinks fail atomically.
	if !containsAll(stageScript, `mkdir -m 0700 -- "$dir"`, `old_meta=$(stat -c '%u:%g %a %Y' /data)`) {
		t.Errorf("stageScript missing fresh 0700 mkdir or old_meta capture")
	}
	if containsAll(stageScript, "mkdir -p") {
		t.Errorf("stageScript must not use mkdir -p for $dir")
	}
	// Follow-up scripts refuse symlinks or non-root directories.
	for name, script := range map[string]string{
		"mtime":   mtimeScript,
		"export":  exportStagedScript,
		"swap":    swapScript,
		"undo":    undoScript,
		"discard": discardScript,
	} {
		if !containsAll(script, `test ! -L "$dir" && test -d "$dir" && [ "$(stat -c '%u' "$dir")" = "0" ]`) {
			t.Errorf("%s script missing symlink/root-owner guard", name)
		}
	}
	// Size script excludes temporary restore directories.
	if !containsAll(sizeScript, ".bulwark-restore-*") {
		t.Errorf("sizeScript does not exclude .bulwark-restore-*")
	}
	// mtimeScript restores both symlink ownership (lchown) and mtimes without following links.
	if !containsAll(mtimeScript, `chown -h`, `touch -h -d`) {
		t.Errorf("mtimeScript missing chown -h or touch -h -d")
	}
	// swapScript refuses when undoScript has started; discardScript protects old.
	if !containsAll(swapScript, `$dir/undoing`) {
		t.Errorf("swapScript missing undoing guard")
	}
	if !containsAll(undoScript, `$dir/undoing`, `rm -rf -- "$dir/new"`) {
		t.Errorf("undoScript missing undoing marker or early new removal")
	}
	if !containsAll(discardScript, `$dir/old`, `$dir/undoing`, `! -f "$dir/saved"`, `$dir/new`) {
		t.Errorf("discardScript missing old-data protection")
	}
}

// runScriptOnDir executes one of the real POSIX shell restore scripts against
// a temporary directory standing in for /data.
func runScriptOnDir(t *testing.T, root, script string, stdin []byte, args ...string) (string, error) {
	t.Helper()
	s := strings.ReplaceAll(script, "/data", root)
	if os.Getuid() != 0 {
		uid := strconv.Itoa(os.Getuid())
		s = strings.ReplaceAll(s, `= "0"`, `= "`+uid+`"`)
		s = strings.ReplaceAll(s, `chown "$old_owner" `, `: `)
		s = strings.ReplaceAll(s, `chown "$owner" `, `: `)
	}
	cmdArgs := append([]string{"-c", s, "restore"}, args...)
	cmd := exec.Command("sh", cmdArgs...)
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func makeTar(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	for name, body := range files {
		if dir := filepath.Dir(name); dir != "." {
			if err := tw.WriteHeader(&tar.Header{Name: dir + "/", Typeflag: tar.TypeDir, Mode: 0o755}); err != nil {
				t.Fatal(err)
			}
		}
		if err := tw.WriteHeader(&tar.Header{Name: name, Mode: 0o600, Size: int64(len(body))}); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func readTree(t *testing.T, root string) map[string]string {
	t.Helper()
	got := map[string]string{}
	err := filepath.Walk(root, func(p string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if p == root {
			return nil
		}
		rel, _ := filepath.Rel(root, p)
		rel = filepath.ToSlash(rel)
		if strings.HasPrefix(rel, RestorePrefix) {
			if info.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if info.IsDir() {
			return nil
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		got[rel] = string(b)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func assertTree(t *testing.T, root string, want map[string]string) {
	t.Helper()
	got := readTree(t, root)
	if len(got) != len(want) {
		t.Fatalf("tree = %v, want %v", got, want)
	}
	for k, v := range want {
		if got[k] != v {
			t.Fatalf("file %s = %q, want %q (all=%v)", k, got[k], v, got)
		}
	}
}

func seedVolume(t *testing.T, live, backup map[string]string) (string, string) {
	t.Helper()
	root := t.TempDir()
	for name, body := range live {
		full := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	dirName := RestorePrefix + "scripttest"
	if out, err := runScriptOnDir(t, root, stageScript, makeTar(t, backup), dirName); err != nil {
		t.Fatalf("stageScript failed: %v\n%s", err, out)
	}
	return root, dirName
}

// TestRestoreScriptsCrashRecovery executes the real shell scripts against
// temporary directories across every partial-swap, partial-undo, and discard
// order, proving neither live data nor backup data can be lost.
func TestRestoreScriptsCrashRecovery(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX shell scripts run on Linux")
	}
	live := map[string]string{
		"a.txt":        "live-a",
		"b.txt":        "live-b",
		".hidden":      "live-hidden",
		"sub/live.txt": "live-sub",
	}
	bak := map[string]string{
		"n1.txt": "bak-1",
		"n2.txt": "bak-2",
		"n3.txt": "bak-3",
		"n4.txt": "bak-4",
	}

	// Exact crash order: partial swap -> undo interrupted right after removing
	// saved -> next start calls swapScript (must refuse!) -> undoScript
	// finishes restoring all live data.
	t.Run("undo-interrupted-after-removing-saved-blocks-swap", func(t *testing.T) {
		root, dirName := seedVolume(t, live, bak)
		rdir := filepath.Join(root, dirName)
		// Simulate partial swap: live moved to old, saved created, 2 of 4 backup files live.
		if err := os.MkdirAll(filepath.Join(rdir, "old"), 0o700); err != nil {
			t.Fatal(err)
		}
		for _, top := range []string{"a.txt", "b.txt", ".hidden", "sub"} {
			if err := os.Rename(filepath.Join(root, top), filepath.Join(rdir, "old", top)); err != nil {
				t.Fatal(err)
			}
		}
		if err := os.WriteFile(filepath.Join(rdir, "saved"), nil, 0o600); err != nil {
			t.Fatal(err)
		}
		for _, f := range []string{"n1.txt", "n2.txt"} {
			if err := os.Rename(filepath.Join(rdir, "new", f), filepath.Join(root, f)); err != nil {
				t.Fatal(err)
			}
		}
		// Run undoScript up to the exact line after removing saved (cut off before moving old back).
		cutMarker := "rm -f -- \"$dir/saved\"\n    sync"
		idx := strings.Index(undoScript, cutMarker)
		if idx < 0 {
			t.Fatal("could not locate saved removal in undoScript")
		}
		partialUndo := undoScript[:idx+len(cutMarker)] + "\n  fi\nfi\n"
		if out, err := runScriptOnDir(t, root, partialUndo, nil, dirName); err != nil {
			t.Fatalf("partial undo failed: %v\n%s", err, out)
		}
		// Next start calls swapScript -> MUST refuse!
		if out, err := runScriptOnDir(t, root, swapScript, nil, dirName); err == nil {
			t.Fatalf("swapScript succeeded on interrupted undo! out=%s", out)
		}
		// discardScript MUST also refuse because old still holds the only live data!
		if out, err := runScriptOnDir(t, root, discardScript, nil, dirName); err == nil {
			t.Fatalf("discardScript succeeded while old data was needed! out=%s", out)
		}
		// undoScript finishes and restores 100% of live data.
		if out, err := runScriptOnDir(t, root, undoScript, nil, dirName); err != nil {
			t.Fatalf("final undoScript failed: %v\n%s", err, out)
		}
		assertTree(t, root, live)
		if _, err := os.Stat(rdir); !os.IsNotExist(err) {
			t.Fatalf("restore dir left behind: %v", err)
		}
	})

	// Cut off swapScript at every phase; test swap retry, undo, and discard protection.
	swapCuts := []struct {
		name           string
		setup          func(t *testing.T, root, rdir string)
		discardAllowed bool
	}{
		{
			name:           "before-old-created",
			setup:          func(t *testing.T, root, rdir string) {},
			discardAllowed: true,
		},
		{
			name: "mid-move-live-to-old-before-saved",
			setup: func(t *testing.T, root, rdir string) {
				os.MkdirAll(filepath.Join(rdir, "old"), 0o700)
				os.Rename(filepath.Join(root, "a.txt"), filepath.Join(rdir, "old", "a.txt"))
				os.Rename(filepath.Join(root, "sub"), filepath.Join(rdir, "old", "sub"))
			},
			discardAllowed: false,
		},
		{
			name: "after-saved-before-moving-new",
			setup: func(t *testing.T, root, rdir string) {
				os.MkdirAll(filepath.Join(rdir, "old"), 0o700)
				for _, top := range []string{"a.txt", "b.txt", ".hidden", "sub"} {
					os.Rename(filepath.Join(root, top), filepath.Join(rdir, "old", top))
				}
				os.WriteFile(filepath.Join(rdir, "saved"), nil, 0o600)
			},
			discardAllowed: false,
		},
		{
			name: "mid-move-new-to-live",
			setup: func(t *testing.T, root, rdir string) {
				os.MkdirAll(filepath.Join(rdir, "old"), 0o700)
				for _, top := range []string{"a.txt", "b.txt", ".hidden", "sub"} {
					os.Rename(filepath.Join(root, top), filepath.Join(rdir, "old", top))
				}
				os.WriteFile(filepath.Join(rdir, "saved"), nil, 0o600)
				os.Rename(filepath.Join(rdir, "new", "n1.txt"), filepath.Join(root, "n1.txt"))
				os.Rename(filepath.Join(rdir, "new", "n2.txt"), filepath.Join(root, "n2.txt"))
			},
			discardAllowed: false,
		},
		{
			name: "after-rmdir-new-committed",
			setup: func(t *testing.T, root, rdir string) {
				if out, err := runScriptOnDir(t, root, swapScript, nil, filepath.Base(rdir)); err != nil {
					t.Fatalf("swap failed: %v\n%s", err, out)
				}
			},
			discardAllowed: true,
		},
	}

	for _, sc := range swapCuts {
		t.Run("swap-cut/"+sc.name, func(t *testing.T) {
			// 1. Follow with swapScript -> always reaches 100% backup, then discard succeeds.
			root, dirName := seedVolume(t, live, bak)
			rdir := filepath.Join(root, dirName)
			sc.setup(t, root, rdir)
			if out, err := runScriptOnDir(t, root, swapScript, nil, dirName); err != nil {
				t.Fatalf("swap retry failed: %v\n%s", err, out)
			}
			assertTree(t, root, bak)
			if out, err := runScriptOnDir(t, root, discardScript, nil, dirName); err != nil {
				t.Fatalf("discard after swap failed: %v\n%s", err, out)
			}
			assertTree(t, root, bak)
			if _, err := os.Stat(rdir); !os.IsNotExist(err) {
				t.Fatalf("restore dir left behind after discard")
			}

			// 2. Follow with undoScript -> always restores 100% live data.
			root, dirName = seedVolume(t, live, bak)
			rdir = filepath.Join(root, dirName)
			sc.setup(t, root, rdir)
			if out, err := runScriptOnDir(t, root, undoScript, nil, dirName); err != nil {
				t.Fatalf("undo failed: %v\n%s", err, out)
			}
			assertTree(t, root, live)
			if _, err := os.Stat(rdir); !os.IsNotExist(err) {
				t.Fatalf("restore dir left behind after undo")
			}

			// 3. Follow with discardScript -> refused whenever old is still needed.
			root, dirName = seedVolume(t, live, bak)
			rdir = filepath.Join(root, dirName)
			sc.setup(t, root, rdir)
			out, err := runScriptOnDir(t, root, discardScript, nil, dirName)
			if sc.discardAllowed {
				if err != nil {
					t.Fatalf("discard should succeed: %v\n%s", err, out)
				}
			} else {
				if err == nil {
					t.Fatalf("discard MUST refuse on %s, but succeeded: %s", sc.name, out)
				}
				// Verify old data is STILL intact and undoScript recovers 100% of live!
				if out2, err2 := runScriptOnDir(t, root, undoScript, nil, dirName); err2 != nil {
					t.Fatalf("undo after refused discard failed: %v\n%s", err2, out2)
				}
				assertTree(t, root, live)
			}
		})
	}

	// Cut off undoScript at every line from a half-swapped state; verify
	// swapScript refuses once undoing exists, discardScript protects old, and
	// undoScript always finishes restoring 100% live data.
	undoCuts := []struct {
		name           string
		setup          func(t *testing.T, root, rdir string)
		swapAllowed    bool
		discardAllowed bool
	}{
		{
			name: "undoing-written-before-rm-new",
			setup: func(t *testing.T, root, rdir string) {
				os.WriteFile(filepath.Join(rdir, "undoing"), nil, 0o600)
			},
			swapAllowed:    false,
			discardAllowed: false,
		},
		{
			name: "new-removed-before-cleaning-live",
			setup: func(t *testing.T, root, rdir string) {
				os.WriteFile(filepath.Join(rdir, "undoing"), nil, 0o600)
				os.RemoveAll(filepath.Join(rdir, "new"))
			},
			swapAllowed:    false,
			discardAllowed: false,
		},
		{
			name: "mid-clean-live-saved-present",
			setup: func(t *testing.T, root, rdir string) {
				os.WriteFile(filepath.Join(rdir, "undoing"), nil, 0o600)
				os.RemoveAll(filepath.Join(rdir, "new"))
				os.Remove(filepath.Join(root, "n1.txt"))
			},
			swapAllowed:    false,
			discardAllowed: false,
		},
		{
			name: "saved-removed-live-empty",
			setup: func(t *testing.T, root, rdir string) {
				os.WriteFile(filepath.Join(rdir, "undoing"), nil, 0o600)
				os.RemoveAll(filepath.Join(rdir, "new"))
				os.Remove(filepath.Join(root, "n1.txt"))
				os.Remove(filepath.Join(root, "n2.txt"))
				os.Remove(filepath.Join(rdir, "saved"))
			},
			swapAllowed:    false,
			discardAllowed: false,
		},
		{
			name: "mid-move-old-back-to-live",
			setup: func(t *testing.T, root, rdir string) {
				os.WriteFile(filepath.Join(rdir, "undoing"), nil, 0o600)
				os.RemoveAll(filepath.Join(rdir, "new"))
				os.Remove(filepath.Join(root, "n1.txt"))
				os.Remove(filepath.Join(root, "n2.txt"))
				os.Remove(filepath.Join(rdir, "saved"))
				os.Rename(filepath.Join(rdir, "old", "a.txt"), filepath.Join(root, "a.txt"))
				os.Rename(filepath.Join(rdir, "old", "sub"), filepath.Join(root, "sub"))
			},
			swapAllowed:    false,
			discardAllowed: false,
		},
		{
			name: "after-rmdir-old-before-rm-dir",
			setup: func(t *testing.T, root, rdir string) {
				os.WriteFile(filepath.Join(rdir, "undoing"), nil, 0o600)
				os.RemoveAll(filepath.Join(rdir, "new"))
				os.Remove(filepath.Join(root, "n1.txt"))
				os.Remove(filepath.Join(root, "n2.txt"))
				os.Remove(filepath.Join(rdir, "saved"))
				for _, top := range []string{"a.txt", "b.txt", ".hidden", "sub"} {
					os.Rename(filepath.Join(rdir, "old", top), filepath.Join(root, top))
				}
				os.Remove(filepath.Join(rdir, "old"))
			},
			swapAllowed:    false,
			discardAllowed: true,
		},
		{
			// Even if undoing existed on a fully swapped dir (saved present, new gone),
			// discardScript must STILL refuse while old exists!
			name: "undoing-on-fully-swapped-blocks-discard",
			setup: func(t *testing.T, root, rdir string) {
				os.Rename(filepath.Join(rdir, "new", "n3.txt"), filepath.Join(root, "n3.txt"))
				os.Rename(filepath.Join(rdir, "new", "n4.txt"), filepath.Join(root, "n4.txt"))
				os.Remove(filepath.Join(rdir, "new"))
				os.WriteFile(filepath.Join(rdir, "undoing"), nil, 0o600)
			},
			swapAllowed:    false,
			discardAllowed: false,
		},
	}

	makeHalfSwapped := func(t *testing.T) (string, string, string) {
		root, dirName := seedVolume(t, live, bak)
		rdir := filepath.Join(root, dirName)
		os.MkdirAll(filepath.Join(rdir, "old"), 0o700)
		for _, top := range []string{"a.txt", "b.txt", ".hidden", "sub"} {
			os.Rename(filepath.Join(root, top), filepath.Join(rdir, "old", top))
		}
		os.WriteFile(filepath.Join(rdir, "saved"), nil, 0o600)
		os.Rename(filepath.Join(rdir, "new", "n1.txt"), filepath.Join(root, "n1.txt"))
		os.Rename(filepath.Join(rdir, "new", "n2.txt"), filepath.Join(root, "n2.txt"))
		return root, dirName, rdir
	}

	for _, uc := range undoCuts {
		t.Run("undo-cut/"+uc.name, func(t *testing.T) {
			// 1. swapScript must refuse.
			root, dirName, rdir := makeHalfSwapped(t)
			uc.setup(t, root, rdir)
			_, err := runScriptOnDir(t, root, swapScript, nil, dirName)
			if !uc.swapAllowed && err == nil {
				t.Fatalf("swapScript succeeded on %s", uc.name)
			}

			// 2. discardScript must refuse while old exists.
			root, dirName, rdir = makeHalfSwapped(t)
			uc.setup(t, root, rdir)
			out, err := runScriptOnDir(t, root, discardScript, nil, dirName)
			if uc.discardAllowed {
				if err != nil {
					t.Fatalf("discard should succeed on %s: %v\n%s", uc.name, err, out)
				}
				assertTree(t, root, live)
			} else if err == nil {
				t.Fatalf("discardScript MUST refuse on %s, but succeeded: %s", uc.name, out)
			}

			// 3. undoScript always finishes restoring 100% live data.
			root, dirName, rdir = makeHalfSwapped(t)
			uc.setup(t, root, rdir)
			if out, err := runScriptOnDir(t, root, undoScript, nil, dirName); err != nil {
				t.Fatalf("undoScript failed on %s: %v\n%s", uc.name, err, out)
			}
			assertTree(t, root, live)
			if _, err := os.Stat(rdir); !os.IsNotExist(err) {
				t.Fatalf("restore dir left behind after undo on %s", uc.name)
			}
		})
	}
}

func containsAll(s string, subs ...string) bool {
	for _, sub := range subs {
		if !slices.Contains([]bool{len(sub) > 0}, true) {
			continue
		}
		found := false
		for i := 0; i+len(sub) <= len(s); i++ {
			if s[i:i+len(sub)] == sub {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	return true
}

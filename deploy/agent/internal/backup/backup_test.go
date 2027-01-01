package backup

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/docker"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
)

// textErrors exports random data and reports a failed write only as text, as
// the docker CLI does.
type textErrors struct{ docker.API }

func (textErrors) VolumeSize(ctx context.Context, image, volume string) (docker.Size, error) {
	return docker.Size{Used: 1 << 20, Files: 1 << 20}, nil
}

func (textErrors) VolumeExport(ctx context.Context, image, volume string, w io.Writer) error {
	tw := tar.NewWriter(w)
	if err := tw.WriteHeader(&tar.Header{Name: "data.bin", Mode: 0o600, Size: 1 << 20}); err != nil {
		return errors.New("docker run: " + err.Error())
	}
	if _, err := io.CopyN(tw, rand.New(rand.NewSource(1)), 1<<20); err != nil {
		return errors.New("docker run: " + err.Error())
	}
	if err := tw.Close(); err != nil {
		return errors.New("docker run: " + err.Error())
	}
	return nil
}

func TestExportSaysTheDiskIsFull(t *testing.T) {
	f, err := os.OpenFile("/dev/full", os.O_WRONLY, 0)
	if err != nil {
		t.Skip(err)
	}
	s := &Store{Dir: t.TempDir(), Docker: textErrors{}}
	if _, _, err := s.exportTo(context.Background(), "image", "vol", f, t.Logf); codes.Of(err) != codes.DiskFull {
		t.Fatalf("got %v (%s)", err, codes.Of(err))
	}
}

// padded exports an archive with more behind its end, as GNU tar does.
type padded struct{ textErrors }

func (padded) VolumeExport(ctx context.Context, image, volume string, w io.Writer) error {
	tw := tar.NewWriter(w)
	if err := tw.WriteHeader(&tar.Header{Name: "a.txt", Mode: 0o600, Size: 5}); err != nil {
		return err
	}
	if _, err := io.WriteString(tw, "hello"); err != nil {
		return err
	}
	if err := tw.Close(); err != nil {
		return err
	}
	_, err := w.Write(make([]byte, 10<<10))
	return err
}

func TestExportReadsWhatFollowsTheArchive(t *testing.T) {
	f, err := os.Create(filepath.Join(t.TempDir(), "0.tar.gz"))
	if err != nil {
		t.Fatal(err)
	}
	s := &Store{Dir: t.TempDir(), Docker: padded{}}
	done := make(chan error, 1)
	go func() {
		_, _, err := s.exportTo(context.Background(), "image", "vol", f, t.Logf)
		done <- err
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the export still waits")
	}
}

// zeros is a volume of one file that never ends, however long it says it is.
type zeros struct {
	docker.API
	size docker.Size
	read int64
}

func (z *zeros) VolumeSize(ctx context.Context, image, volume string) (docker.Size, error) {
	return z.size, nil
}

func (z *zeros) VolumeExport(ctx context.Context, image, volume string, w io.Writer) error {
	for p := make([]byte, 1<<20); ; z.read += int64(len(p)) {
		if _, err := w.Write(p); err != nil {
			return errors.New("docker run: " + err.Error())
		}
	}
}

// Files that are longer than the disk stop a backup before anything is read.
func TestSparseFilesStopTheBackup(t *testing.T) {
	in := &layout.Install{DataLayout: layout.LayoutSingle, Volumes: map[string]string{"/app/data": "vol"}}
	z := &zeros{size: docker.Size{Used: 4096, Files: 1 << 60}}
	s := &Store{Dir: t.TempDir(), Docker: z}
	if _, err := s.Size(context.Background(), "image", in); codes.Of(err) != codes.DiskFull {
		t.Errorf("the disk check says %v", err)
	}
	_, err := s.Create(context.Background(), "20261221T030000Z-backup", "image", "1.0.0", "", in, time.Now(), t.Logf)
	if codes.Of(err) != codes.DiskFull || z.read != 0 {
		t.Errorf("the backup says %v after %d bytes", err, z.read)
	}
}

// A volume that turns out longer than it was measured is read up to the limit.
func TestReadStopsAtTheLimit(t *testing.T) {
	var got int64
	w := &limitWriter{w: writerFunc(func(p []byte) (int, error) { got += int64(len(p)); return len(p), nil }), left: 10 << 20}
	err := (&zeros{}).VolumeExport(context.Background(), "", "", w)
	if err == nil || codes.Of(w.err) != codes.BackupFailed || got != 10<<20 {
		t.Fatalf("read %d bytes: %v", got, w.err)
	}
}

type writerFunc func([]byte) (int, error)

func (f writerFunc) Write(p []byte) (int, error) { return f(p) }

func TestLimit(t *testing.T) {
	const gib = 1 << 30
	for _, c := range []struct {
		size docker.Size
		free uint64
		ok   bool
	}{
		{docker.Size{Used: 1 << 20, Files: 1 << 20}, 0, true},
		{docker.Size{Used: 500 * gib, Files: 500 * gib}, 10 * gib, true}, // large, not sparse
		{docker.Size{Used: 3 * gib, Files: 10 * gib}, 5 * gib, true},     // on a disk that compresses
		{docker.Size{Used: 4096, Files: 100 * gib}, 50 * gib, false},     // sparse
		{docker.Size{Used: 1 << 62, Files: 1 << 62}, 1<<64 - 1, true},    // no overflow
	} {
		if got := c.size.Files <= limit(c.size, c.free); got != c.ok {
			t.Errorf("%+v with %d free: %v", c.size, c.free, got)
		}
	}
}

type tarEntry struct {
	hdr  tar.Header
	body []byte
}

func makeTarGz(t *testing.T, entries []tarEntry) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for _, e := range entries {
		h := e.hdr
		if h.Typeflag == 0 || h.Typeflag == tar.TypeReg {
			h.Typeflag = tar.TypeReg
			h.Size = int64(len(e.body))
		}
		if err := tw.WriteHeader(&h); err != nil {
			t.Fatal(err)
		}
		if len(e.body) > 0 {
			if _, err := tw.Write(e.body); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func writeTestBackup(t *testing.T, dir, id string, in *layout.Install, archives map[string][]byte, withFP bool) {
	t.Helper()
	bdir := filepath.Join(dir, id)
	if err := os.MkdirAll(bdir, 0o700); err != nil {
		t.Fatal(err)
	}
	m := Manifest{
		Schema:  1,
		ID:      id,
		At:      time.Date(2026, 12, 30, 8, 0, 0, 0, time.UTC),
		Version: "1.26.3",
		Layout:  in.DataLayout,
	}
	fps := map[string]Fingerprint{}
	for i, mount := range in.MountOrder() {
		raw := archives[mount]
		file := filepath.Base(strings.Join([]string{string(rune('0' + i)), ".tar.gz"}, ""))
		if err := os.WriteFile(filepath.Join(bdir, file), raw, 0o600); err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(raw)
		m.Volumes = append(m.Volumes, Volume{
			Mount:  mount,
			Volume: in.Volumes[mount],
			File:   file,
			Bytes:  int64(len(raw)),
			SHA256: hex.EncodeToString(sum[:]),
		})
		if withFP {
			fp, err := fileFingerprint(filepath.Join(bdir, file))
			if err != nil {
				t.Fatal(err)
			}
			fps[mount] = fp
		}
	}
	if withFP {
		b, _ := json.Marshal(fps)
		if err := os.WriteFile(filepath.Join(bdir, fingerprintFile), b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	mb, _ := json.Marshal(m)
	if err := os.WriteFile(filepath.Join(bdir, "manifest.json"), mb, 0o600); err != nil {
		t.Fatal(err)
	}
}

type mockRestoreDocker struct {
	docker.API
	fsByVol   map[string]docker.FSInfo
	stageErr  map[string]error
	earlyExit bool // StageVolume stops reading after tar EOF blocks and returns nil
	staged    map[string][]byte
	exportRaw map[string][]byte
	discarded []string
}

func (m *mockRestoreDocker) VolumeFS(ctx context.Context, image, volume string) (docker.FSInfo, error) {
	if fs, ok := m.fsByVol[volume]; ok {
		return fs, nil
	}
	return docker.FSInfo{ID: "fs1", Free: 10 << 30, BlockSize: 4096}, nil
}

func (m *mockRestoreDocker) StageVolume(ctx context.Context, image, volume, dirName string, r io.Reader, mtimes []docker.EntryMtime) error {
	if err := m.stageErr[volume]; err != nil {
		io.Copy(io.Discard, r)
		return err
	}
	if m.earlyExit {
		// Simulate tar exiting 0 as soon as it reads the tar stream's EOF blocks,
		// before reading the gzip trailer.
		var raw bytes.Buffer
		tr := tar.NewReader(io.TeeReader(r, &raw))
		for {
			_, err := tr.Next()
			if err == io.EOF {
				break
			}
			if err != nil {
				return err
			}
			io.Copy(io.Discard, tr)
		}
		if m.staged == nil {
			m.staged = map[string][]byte{}
		}
		m.staged[volume] = raw.Bytes()
		return nil
	}
	b, err := io.ReadAll(r)
	if err != nil {
		return err
	}
	if m.staged == nil {
		m.staged = map[string][]byte{}
	}
	m.staged[volume] = b
	return nil
}

func (m *mockRestoreDocker) ExportStaged(ctx context.Context, image, volume, dirName string, w io.Writer) error {
	if b, ok := m.exportRaw[volume]; ok {
		_, err := w.Write(b)
		return err
	}
	_, err := w.Write(m.staged[volume])
	return err
}

func (m *mockRestoreDocker) DiscardRestore(ctx context.Context, image, volume, dirName string) error {
	m.discarded = append(m.discarded, volume+":"+dirName)
	return nil
}

func TestFormatGB(t *testing.T) {
	for bytes, want := range map[uint64]string{
		0:             "0.0 GB",
		1024:          "0.01 GB",
		15_000_000:    "0.02 GB",
		1_050_000_000: "1.1 GB",
	} {
		if got := FormatGB(bytes); got != want {
			t.Errorf("FormatGB(%d) = %q, want %q", bytes, got, want)
		}
	}
}

func legacyTestInstall() *layout.Install {
	vols := map[string]string{}
	for _, m := range layout.LegacyMounts {
		vols[m] = "vol-" + filepath.Base(m)
	}
	return &layout.Install{DataLayout: layout.LayoutLegacy, Volumes: vols}
}

func TestCheckRestoreDiskSpaceSingleAndSharedFS(t *testing.T) {
	dir := t.TempDir()
	in := legacyTestInstall()
	payload := bytes.Repeat([]byte("a"), 1<<20) // 1 MiB per volume -> 7 MiB total across 7 volumes
	arc := makeTarGz(t, []tarEntry{{hdr: tar.Header{Name: "data.bin", Mode: 0o600, ModTime: time.Unix(1700000000, 0)}, body: payload}})
	arcs := map[string][]byte{}
	for _, m := range in.MountOrder() {
		arcs[m] = arc
	}
	id := "20261230T080000Z-backup"
	writeTestBackup(t, dir, id, in, arcs, true)

	// Shared filesystem with 5 MiB free: each 1 MiB volume fits alone, but all 7 together need >7 MiB + margin.
	shared := map[string]docker.FSInfo{}
	for _, m := range in.MountOrder() {
		shared[in.Volumes[m]] = docker.FSInfo{ID: "fs-shared", Free: 5 << 20, BlockSize: 4096}
	}
	md := &mockRestoreDocker{fsByVol: shared}
	s := &Store{Dir: dir, Docker: md}
	_, err := s.CheckRestore(context.Background(), id, "img", in)
	if codes.Of(err) != codes.DiskFull || !strings.Contains(err.Error(), "GB") {
		t.Fatalf("shared FS: got %v (%s), want disk-full with GB", err, codes.Of(err))
	}

	// Separate filesystems with 5 MiB free each: all 7 fit!
	for _, m := range in.MountOrder() {
		md.fsByVol[in.Volumes[m]] = docker.FSInfo{ID: "fs-" + filepath.Base(m), Free: 5 << 20, BlockSize: 4096}
	}
	if _, err := s.CheckRestore(context.Background(), id, "img", in); err != nil {
		t.Fatalf("separate FS should fit: %v", err)
	}
}

func TestInspectArchiveRejectsUnsafeEntries(t *testing.T) {
	cases := map[string][]tarEntry{
		"dotdot":            {{hdr: tar.Header{Name: "../escape", Mode: 0o600}, body: []byte("x")}},
		"nested dotdot":     {{hdr: tar.Header{Name: "a/../../escape", Mode: 0o600}, body: []byte("x")}},
		"absolute":          {{hdr: tar.Header{Name: "/etc/passwd", Mode: 0o600}, body: []byte("x")}},
		"restore collision": {{hdr: tar.Header{Name: ".bulwark-restore-x/a", Mode: 0o600}, body: []byte("x")}},
		"char device":       {{hdr: tar.Header{Name: "dev", Typeflag: tar.TypeChar, Mode: 0o600}}},
		"block device":      {{hdr: tar.Header{Name: "blk", Typeflag: tar.TypeBlock, Mode: 0o600}}},
		"duplicate reg": {
			{hdr: tar.Header{Name: "dup.txt", Mode: 0o600}, body: []byte("1")},
			{hdr: tar.Header{Name: "./dup.txt", Mode: 0o600}, body: []byte("2")},
		},
		"duplicate symlink then reg": {
			{hdr: tar.Header{Name: "dup", Typeflag: tar.TypeSymlink, Linkname: "/etc/passwd", Mode: 0o777}},
			{hdr: tar.Header{Name: "dup", Mode: 0o600}, body: []byte("pwn")},
		},
		"hard link to missing": {
			{hdr: tar.Header{Name: "hl", Typeflag: tar.TypeLink, Linkname: "missing", Mode: 0o600}},
		},
		"hard link to later file": {
			{hdr: tar.Header{Name: "hl", Typeflag: tar.TypeLink, Linkname: "later", Mode: 0o600}},
			{hdr: tar.Header{Name: "later", Mode: 0o600}, body: []byte("x")},
		},
		"hard link to absolute": {
			{hdr: tar.Header{Name: "hl", Typeflag: tar.TypeLink, Linkname: "/etc/passwd", Mode: 0o600}},
		},
		"hard link dotdot": {
			{hdr: tar.Header{Name: "hl", Typeflag: tar.TypeLink, Linkname: "../outside", Mode: 0o600}},
		},
		"hard link to symlink": {
			{hdr: tar.Header{Name: "a", Mode: 0o600}, body: []byte("x")},
			{hdr: tar.Header{Name: "s", Typeflag: tar.TypeSymlink, Linkname: "a", Mode: 0o777}},
			{hdr: tar.Header{Name: "hl", Typeflag: tar.TypeLink, Linkname: "s", Mode: 0o600}},
		},
		"hard link to directory": {
			{hdr: tar.Header{Name: "d/", Typeflag: tar.TypeDir, Mode: 0o755}},
			{hdr: tar.Header{Name: "hl", Typeflag: tar.TypeLink, Linkname: "d", Mode: 0o600}},
		},
		"below symlink": {
			{hdr: tar.Header{Name: "link", Typeflag: tar.TypeSymlink, Linkname: "sub", Mode: 0o777}},
			{hdr: tar.Header{Name: "link/pwn", Mode: 0o600}, body: []byte("x")},
		},
		"below abs symlink": {
			{hdr: tar.Header{Name: "link", Typeflag: tar.TypeSymlink, Linkname: "/etc", Mode: 0o777}},
			{hdr: tar.Header{Name: "link/pwn", Mode: 0o600}, body: []byte("x")},
		},
		"symlink over ancestor": {
			{hdr: tar.Header{Name: "dir/file", Mode: 0o600}, body: []byte("x")},
			{hdr: tar.Header{Name: "dir", Typeflag: tar.TypeSymlink, Linkname: "other", Mode: 0o777}},
		},
	}
	for name, entries := range cases {
		t.Run(name, func(t *testing.T) {
			raw := makeTarGz(t, entries)
			p := filepath.Join(t.TempDir(), "0.tar.gz")
			if err := os.WriteFile(p, raw, 0o600); err != nil {
				t.Fatal(err)
			}
			if _, err := inspectArchive(p, ""); err == nil {
				t.Fatalf("inspectArchive accepted unsafe case %s", name)
			}
		})
	}

	// Safe hard link to earlier regular file and symlinks (both relative and
	// absolute, with nothing below them) must be accepted.
	safe := makeTarGz(t, []tarEntry{
		{hdr: tar.Header{Name: "a/b", Mode: 0o600, ModTime: time.Unix(1700000000, 0)}, body: []byte("ok")},
		{hdr: tar.Header{Name: "a/hard", Typeflag: tar.TypeLink, Linkname: "./a/b", Mode: 0o600}},
		{hdr: tar.Header{Name: "a/link", Typeflag: tar.TypeSymlink, Linkname: "b", Mode: 0o777}},
		{hdr: tar.Header{Name: "a/abs", Typeflag: tar.TypeSymlink, Linkname: "/etc/hostname", Mode: 0o777}},
		{hdr: tar.Header{Name: "a/rel", Typeflag: tar.TypeSymlink, Linkname: "../../outside", Mode: 0o777}},
	})
	p := filepath.Join(t.TempDir(), "safe.tar.gz")
	os.WriteFile(p, safe, 0o600)
	if _, err := inspectArchive(p, ""); err != nil {
		t.Fatalf("safe hard link / symlinks rejected: %v", err)
	}
}

type exportMockDocker struct {
	mockRestoreDocker
	rawTar []byte
}

func (e *exportMockDocker) VolumeSize(ctx context.Context, image, volume string) (docker.Size, error) {
	return docker.Size{Used: 4096, Files: int64(len(e.rawTar))}, nil
}

func (e *exportMockDocker) VolumeExport(ctx context.Context, image, volume string, w io.Writer) error {
	_, err := w.Write(e.rawTar)
	return err
}

func makeRawTar(t *testing.T, entries []tarEntry) []byte {
	t.Helper()
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	for _, e := range entries {
		h := e.hdr
		if h.Typeflag == 0 || h.Typeflag == tar.TypeReg {
			h.Typeflag = tar.TypeReg
			h.Size = int64(len(e.body))
		}
		if err := tw.WriteHeader(&h); err != nil {
			t.Fatal(err)
		}
		if len(e.body) > 0 {
			if _, err := tw.Write(e.body); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// Create omits pipes and devices with warnings, preserves hard links and
// relative/absolute symlinks, Changed() ignores pre-existing pipes/devices,
// and StageAll verifies hard-link pairs even when readdir order reverses them.
func TestCreateCheckRestoreSpecialEntriesAndHardLinks(t *testing.T) {
	dir := t.TempDir()
	in := &layout.Install{DataLayout: layout.LayoutSingle, Volumes: map[string]string{"/app/data": "bulwark-data"}}
	ts := time.Unix(1700000000, 0)

	liveTar := makeRawTar(t, []tarEntry{
		{hdr: tar.Header{Name: "orig.key", Mode: 0o600, Uid: 100, Gid: 101, ModTime: ts}, body: []byte("vault-secret")},
		{hdr: tar.Header{Name: "hard.key", Typeflag: tar.TypeLink, Linkname: "./orig.key", Mode: 0o600, Uid: 100, Gid: 101, ModTime: ts}},
		{hdr: tar.Header{Name: "abs.lnk", Typeflag: tar.TypeSymlink, Linkname: "/etc/hostname", Mode: 0o777, ModTime: ts}},
		{hdr: tar.Header{Name: "rel.lnk", Typeflag: tar.TypeSymlink, Linkname: "../../outside", Mode: 0o777, ModTime: ts}},
		{hdr: tar.Header{Name: "my.fifo", Typeflag: tar.TypeFifo, Mode: 0o600, ModTime: ts}},
		{hdr: tar.Header{Name: "my.null", Typeflag: tar.TypeChar, Mode: 0o600, ModTime: ts}},
		{hdr: tar.Header{Name: "my.blk", Typeflag: tar.TypeBlock, Mode: 0o600, ModTime: ts}},
	})
	// Simulate ext4 readdir order reversing the hard link pair on ExportStaged:
	// hard.key comes first as TypeReg and orig.key follows as TypeLink -> hard.key.
	reversedUnpacked := makeRawTar(t, []tarEntry{
		{hdr: tar.Header{Name: "hard.key", Mode: 0o600, Uid: 100, Gid: 101, ModTime: ts}, body: []byte("vault-secret")},
		{hdr: tar.Header{Name: "orig.key", Typeflag: tar.TypeLink, Linkname: "./hard.key", Mode: 0o600, Uid: 100, Gid: 101, ModTime: ts}},
		{hdr: tar.Header{Name: "abs.lnk", Typeflag: tar.TypeSymlink, Linkname: "/etc/hostname", Mode: 0o777, ModTime: ts}},
		{hdr: tar.Header{Name: "rel.lnk", Typeflag: tar.TypeSymlink, Linkname: "../../outside", Mode: 0o777, ModTime: ts}},
	})

	md := &exportMockDocker{
		mockRestoreDocker: mockRestoreDocker{exportRaw: map[string][]byte{"bulwark-data": reversedUnpacked}},
		rawTar:            liveTar,
	}
	s := &Store{Dir: dir, Docker: md}
	id := "20261230T080000Z-backup"
	var logLines []string
	if _, err := s.Create(context.Background(), id, "img", "1.27.0", "sha256:aa", in, ts, func(f string, a ...any) {
		logLines = append(logLines, fmt.Sprintf(f, a...))
	}); err != nil {
		t.Fatalf("Create failed: %v", err)
	}
	joined := strings.Join(logLines, "\n")
	for _, want := range []string{"skipped fifo my.fifo", "skipped character device my.null", "skipped block device my.blk"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("missing warning %q in logs:\n%s", want, joined)
		}
	}

	// Changed() on the same volume (still holding fifo/char/block) must report 0 changes.
	changed, err := s.Changed(context.Background(), id, "img", in)
	if err != nil || len(changed) != 0 {
		t.Fatalf("Changed = %v, %v; want empty", changed, err)
	}

	// CheckRestore + StageAll (with reversed hard-link order!) must pass cleanly.
	plan, err := s.CheckRestore(context.Background(), id, "img", in)
	if err != nil {
		t.Fatalf("CheckRestore failed: %v", err)
	}
	if err := s.StageAll(context.Background(), plan, "img", docker.NewRestoreDir(), t.Logf); err != nil {
		t.Fatalf("StageAll failed on reversed hard-link order: %v", err)
	}
}

// An older backup (e.g. made by 1.26.3) that already contains a FIFO in its
// archive and fingerprint.json still restores cleanly, leaving the FIFO out
// with a warning.
func TestOldBackupWithFifoRestoresWithoutFifo(t *testing.T) {
	dir := t.TempDir()
	in := &layout.Install{DataLayout: layout.LayoutSingle, Volumes: map[string]string{"/app/data": "bulwark-data"}}
	ts := time.Unix(1700000000, 0)
	oldArc := makeTarGz(t, []tarEntry{
		{hdr: tar.Header{Name: "admin.json", Mode: 0o600, ModTime: ts}, body: []byte(`{"ok":true}`)},
		{hdr: tar.Header{Name: "old.fifo", Typeflag: tar.TypeFifo, Mode: 0o600, ModTime: ts}},
	})
	id := "20261230T080000Z-backup"
	// Write a 1.26.3-style fingerprint.json that INCLUDES old.fifo.
	writeTestBackup(t, dir, id, in, map[string][]byte{"/app/data": oldArc}, false)
	gz, _ := gzip.NewReader(bytes.NewReader(oldArc))
	tr := tar.NewReader(gz)
	oldFP := Fingerprint{}
	for {
		h, err := tr.Next()
		if err == io.EOF {
			break
		}
		d, _, _ := hashTarEntry(h, tr)
		oldFP[h.Name] = d
	}
	fpRaw, _ := json.Marshal(map[string]Fingerprint{"/app/data": oldFP})
	os.WriteFile(filepath.Join(dir, id, fingerprintFile), fpRaw, 0o600)

	md := &mockRestoreDocker{}
	s := &Store{Dir: dir, Docker: md}
	plan, err := s.CheckRestore(context.Background(), id, "img", in)
	if err != nil {
		t.Fatalf("CheckRestore rejected old backup with fifo: %v", err)
	}
	if len(plan.Warnings) == 0 || !strings.Contains(plan.Warnings[0], "old.fifo") {
		t.Fatalf("expected warning naming old.fifo, got %v", plan.Warnings)
	}
	var stageWarn string
	if err := s.StageAll(context.Background(), plan, "img", docker.NewRestoreDir(), func(f string, a ...any) {
		if strings.Contains(f, "skipped fifo") {
			stageWarn = f
		}
	}); err != nil {
		t.Fatalf("StageAll failed on old backup with fifo: %v", err)
	}
	if stageWarn == "" {
		t.Fatal("StageAll did not warn about skipping fifo")
	}
	// Verify old.fifo was stripped before reaching StageVolume.
	str := tar.NewReader(bytes.NewReader(md.staged["bulwark-data"]))
	for {
		h, err := str.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		if h.Typeflag == tar.TypeFifo || h.Name == "old.fifo" {
			t.Fatalf("fifo leaked into StageVolume stream: %+v", h)
		}
	}
}

// Even when tar sees its EOF zero blocks and exits 0, a truncated gzip trailer
// must fail both CheckRestore and StageAll (also when SHA256 was updated to match).
func TestTruncatedGzipFailsEvenWhenTarComplete(t *testing.T) {
	dir := t.TempDir()
	in := &layout.Install{DataLayout: layout.LayoutSingle, Volumes: map[string]string{"/app/data": "bulwark-data"}}
	full := makeTarGz(t, []tarEntry{{hdr: tar.Header{Name: "settings/a.json", Mode: 0o600, ModTime: time.Unix(1700000000, 0)}, body: []byte("hello")}})
	truncated := full[:len(full)-4] // chop ISIZE from gzip trailer; tar EOF blocks are intact!
	id := "20261230T080000Z-backup"
	writeTestBackup(t, dir, id, in, map[string][]byte{"/app/data": truncated}, false)

	md := &mockRestoreDocker{earlyExit: true}
	s := &Store{Dir: dir, Docker: md}
	if _, err := s.CheckRestore(context.Background(), id, "img", in); err == nil {
		t.Fatal("CheckRestore accepted archive with truncated gzip trailer")
	}
	// Also test StageAll directly when tar exits 0 early without reading the gzip trailer.
	plan := &RestorePlan{
		Manifest: Manifest{ID: id},
		Volumes:  []RestoreVolume{{Volume: Volume{Mount: "/app/data", Volume: "bulwark-data", File: "0.tar.gz"}}},
	}
	if err := s.StageAll(context.Background(), plan, "img", docker.NewRestoreDir(), t.Logf); err == nil {
		t.Fatal("StageAll accepted truncated gzip stream when tar exited 0 early")
	}
	if len(md.discarded) != 1 {
		t.Fatalf("StageAll did not clean up staged dir on gzip failure: %v", md.discarded)
	}
}

func TestCheckRestoreFingerprintComparison(t *testing.T) {
	dir := t.TempDir()
	in := &layout.Install{DataLayout: layout.LayoutSingle, Volumes: map[string]string{"/app/data": "bulwark-data"}}
	arc1 := makeTarGz(t, []tarEntry{{hdr: tar.Header{Name: "a.txt", Mode: 0o600, ModTime: time.Unix(1700000000, 0)}, body: []byte("one")}})
	arc2 := makeTarGz(t, []tarEntry{{hdr: tar.Header{Name: "a.txt", Mode: 0o600, ModTime: time.Unix(1700000000, 0)}, body: []byte("two")}})

	// Valid backup with fingerprint.json passes.
	idOK := "20261230T080000Z-backup"
	writeTestBackup(t, dir, idOK, in, map[string][]byte{"/app/data": arc1}, true)
	s := &Store{Dir: dir, Docker: &mockRestoreDocker{}}
	if _, err := s.CheckRestore(context.Background(), idOK, "img", in); err != nil {
		t.Fatalf("valid backup with fingerprint failed: %v", err)
	}

	// Tampered archive with matching manifest SHA256 but mismatched fingerprint.json fails.
	idBad := "20261230T080100Z-backup"
	writeTestBackup(t, dir, idBad, in, map[string][]byte{"/app/data": arc2}, false)
	fp1, _ := os.ReadFile(filepath.Join(dir, idOK, fingerprintFile))
	os.WriteFile(filepath.Join(dir, idBad, fingerprintFile), fp1, 0o600)
	if _, err := s.CheckRestore(context.Background(), idBad, "img", in); err == nil {
		t.Fatal("CheckRestore accepted archive that disagrees with fingerprint.json")
	}

	// Backup without fingerprint.json still succeeds.
	idNoFP := "20261230T080200Z-backup"
	writeTestBackup(t, dir, idNoFP, in, map[string][]byte{"/app/data": arc1}, false)
	if _, err := s.CheckRestore(context.Background(), idNoFP, "img", in); err != nil {
		t.Fatalf("backup without fingerprint.json should still restore: %v", err)
	}
}

func TestReadFingerprintExcludesRestoreDir(t *testing.T) {
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	for _, e := range []struct {
		name string
		body string
	}{
		{"./settings/user.json", "ok"},
		{"./.bulwark-restore-abc123/old/secret.key", "secret"},
		{".bulwark-restore-xyz/new/admin.json", "secret2"},
	} {
		tw.WriteHeader(&tar.Header{Name: e.name, Mode: 0o600, Size: int64(len(e.body))})
		tw.Write([]byte(e.body))
	}
	tw.Close()
	fp, err := ReadFingerprint(&buf)
	if err != nil {
		t.Fatal(err)
	}
	if len(fp) != 1 || fp["settings/user.json"] == "" {
		t.Fatalf("fingerprint included restore dir entries: %+v", fp)
	}
}

func TestStageAllCleansUpOnDiskFullAndMismatch(t *testing.T) {
	dir := t.TempDir()
	in := legacyTestInstall()
	arc := makeTarGz(t, []tarEntry{{hdr: tar.Header{Name: "f.txt", Mode: 0o600, ModTime: time.Unix(1700000000, 0)}, body: []byte("content")}})
	arcs := map[string][]byte{}
	for _, m := range in.MountOrder() {
		arcs[m] = arc
	}
	id := "20261230T080000Z-backup"
	writeTestBackup(t, dir, id, in, arcs, true)

	// Volume 2 (vol-admin) hits concurrent ENOSPC during unpack -> returns DiskFull and cleans up staged volumes (vol-settings + vol-admin).
	md := &mockRestoreDocker{stageErr: map[string]error{"vol-admin": errors.New("tar: write error: No space left on device")}}
	s := &Store{Dir: dir, Docker: md}
	plan, err := s.CheckRestore(context.Background(), id, "img", in)
	if err != nil {
		t.Fatal(err)
	}
	err = s.StageAll(context.Background(), plan, "img", docker.NewRestoreDir(), t.Logf)
	if codes.Of(err) != codes.DiskFull || !strings.Contains(err.Error(), "GB") {
		t.Fatalf("got %v (%s), want disk-full with GB", err, codes.Of(err))
	}
	if len(md.discarded) != 2 {
		t.Fatalf("expected cleanup on staged volumes, got %v", md.discarded)
	}

	// Unpacked verification mismatch -> fails and cleans up!
	var altered bytes.Buffer
	tw := tar.NewWriter(&altered)
	tw.WriteHeader(&tar.Header{Name: "f.txt", Mode: 0o600, ModTime: time.Unix(1700000000, 0), Size: 3})
	tw.Write([]byte("bad"))
	tw.Close()
	md2 := &mockRestoreDocker{exportRaw: map[string][]byte{"vol-settings": altered.Bytes()}}
	s2 := &Store{Dir: dir, Docker: md2}
	if err := s2.StageAll(context.Background(), plan, "img", docker.NewRestoreDir(), t.Logf); err == nil {
		t.Fatal("StageAll accepted unpacked files that did not match archive fingerprint")
	}
	if len(md2.discarded) != 1 {
		t.Fatalf("expected cleanup after verification mismatch, got %v", md2.discarded)
	}
}

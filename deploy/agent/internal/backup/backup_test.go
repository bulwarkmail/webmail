package backup

import (
	"context"
	"errors"
	"io"
	"math/rand"
	"os"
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
	if _, err := io.CopyN(w, rand.New(rand.NewSource(1)), 1<<20); err != nil {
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
	if _, _, err := s.exportTo(context.Background(), "image", "vol", f); codes.Of(err) != codes.DiskFull {
		t.Fatalf("got %v (%s)", err, codes.Of(err))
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

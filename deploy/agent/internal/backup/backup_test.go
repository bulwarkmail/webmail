package backup

import (
	"context"
	"errors"
	"io"
	"math/rand"
	"os"
	"testing"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/docker"
)

// textErrors exports random data and reports a failed write only as text, as
// the docker CLI does.
type textErrors struct{ docker.API }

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

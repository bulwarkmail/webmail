package setup

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/engine"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
)

// What the image build recorded about the webmail reaches the first install;
// an image.json without the signing time still counts.
func TestBakedTargetKeepsTheSigningTime(t *testing.T) {
	p := layout.Paths{Root: t.TempDir()}
	if err := os.MkdirAll(filepath.Dir(p.ImageFile()), 0o755); err != nil {
		t.Fatal(err)
	}
	digest := "sha256:" + "1111111111111111111111111111111111111111111111111111111111111111"
	for _, signed := range []time.Time{time.Date(2026, 12, 14, 10, 0, 0, 0, time.UTC), {}} {
		b := &layout.Baked{Schema: 1, Version: "1.26.0", Repo: layout.StableImage, Digest: digest, BuiltAt: time.Now().UTC(), SignedAt: signed, Commit: "abc"}
		if err := control.WriteJSON(p.ImageFile(), b, 0o644); err != nil {
			t.Fatal(err)
		}
		got, err := p.LoadBaked()
		if err != nil {
			t.Fatal(err)
		}
		if to := bakedTarget(engine.Target{}, got); !to.Local || to.Image.Digest != digest || !to.Image.SignedAt.Equal(signed) || to.Image.Commit != "abc" {
			t.Errorf("%+v", to)
		}
	}
}

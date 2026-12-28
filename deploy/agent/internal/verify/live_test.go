package verify

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
)

// TestLiveGHCR checks the real release images on GHCR against the real
// Sigstore trust root. It needs the network: BULWARK_LIVE_TESTS=1.
func TestLiveGHCR(t *testing.T) {
	if os.Getenv("BULWARK_LIVE_TESTS") != "1" {
		t.Skip("set BULWARK_LIVE_TESTS=1 to check against ghcr.io")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	v := &Verifier{TUFCache: t.TempDir()}
	const repo = "ghcr.io/bulwarkmail/webmail"
	id := func(version string) Identity {
		return Identity{Repository: "bulwarkmail/webmail", Workflow: ".github/workflows/docker-publish-releases.yml", Refs: StableRefs(version)}
	}

	d124, err := v.ResolveDigest(ctx, repo+":1.24.0")
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("1.24.0 resolves to %s", d124)
	if err := v.VerifyImage(ctx, repo, d124, id("1.24.0")); err != nil {
		t.Fatalf("1.24.0 must verify: %v", err)
	}

	// The tag of one release must not vouch for another release's image.
	if err := v.VerifyImage(ctx, repo, d124, id("1.23.0")); codes.Of(err) != codes.AttestationFailed {
		t.Fatalf("1.24.0's digest verified as 1.23.0: %v", err)
	}
	// Another workflow of the same repository is not a release signer.
	wrongWF := id("1.24.0")
	wrongWF.Workflow = ".github/workflows/docker-publish.yml"
	if err := v.VerifyImage(ctx, repo, d124, wrongWF); codes.Of(err) != codes.AttestationFailed {
		t.Fatalf("wrong workflow accepted: %v", err)
	}
	// A wrong commit.
	wrongCommit := id("1.24.0")
	wrongCommit.Commit = "0000000000000000000000000000000000000000"
	if err := v.VerifyImage(ctx, repo, d124, wrongCommit); codes.Of(err) != codes.AttestationFailed {
		t.Fatalf("wrong commit accepted: %v", err)
	}

	// A digest from another repository: Docker's own image, signed by
	// docker's workflows, or without attestations at all.
	other := os.Getenv("BULWARK_LIVE_OTHER")
	if other == "" {
		other = "ghcr.io/bulwarkmail/webmail-beta:latest"
	}
	od, err := v.ResolveDigest(ctx, other)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("%s resolves to %s", other, od)
	if err := v.VerifyImage(ctx, repo, od, id("1.24.0")); err == nil {
		t.Fatalf("a digest from %s verified as the 1.24.0 release", other)
	} else {
		t.Logf("other digest rejected: %v", err)
	}
	d123, err := v.ResolveDigest(ctx, repo+":1.23.0")
	if err != nil {
		t.Fatal(err)
	}
	if err := v.VerifyImage(ctx, repo, d123, id("1.23.0")); err != nil {
		t.Fatalf("1.23.0 must verify: %v", err)
	}

	// Beta: the branch workflow on main, from the commit the beta image
	// carries in its revision label.
	const beta = "ghcr.io/bulwarkmail/webmail-beta"
	commit := os.Getenv("BULWARK_LIVE_BETA_COMMIT")
	if commit == "" {
		t.Log("BULWARK_LIVE_BETA_COMMIT not set, skipping the beta check")
		return
	}
	bd, err := v.ResolveDigest(ctx, beta+":sha-"+commit[:7])
	if err != nil {
		t.Fatal(err)
	}
	bid := Identity{Repository: "bulwarkmail/webmail", Workflow: ".github/workflows/docker-publish.yml", Refs: []string{"refs/heads/main"}, Commit: commit}
	if err := v.VerifyImage(ctx, beta, bd, bid); err != nil {
		t.Fatalf("beta sha-%s must verify: %v", commit[:7], err)
	}
	bid.Commit = "1111111111111111111111111111111111111111"
	if err := v.VerifyImage(ctx, beta, bd, bid); codes.Of(err) != codes.AttestationFailed {
		t.Fatalf("beta with the wrong commit accepted: %v", err)
	}
}

// TestLiveMailProxy checks the mail proxy's newest release the way the agent
// does: the version comes from the image, the signature has to name its tag.
func TestLiveMailProxy(t *testing.T) {
	if os.Getenv("BULWARK_LIVE_TESTS") != "1" {
		t.Skip("set BULWARK_LIVE_TESTS=1 to check against ghcr.io")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	v := &Verifier{TUFCache: t.TempDir()}
	const repo = "ghcr.io/bulwarkmail/legacy-proxy"
	digest, err := v.ResolveDigest(ctx, repo+":1")
	if err != nil {
		t.Fatal(err)
	}
	version, err := v.ImageVersion(ctx, repo, digest)
	if err != nil {
		t.Fatal(err)
	}
	id := Identity{Repository: "bulwarkmail/legacy-proxy", Workflow: ".github/workflows/docker.yml", Refs: StableRefs(version)}
	if err := v.VerifyImage(ctx, repo, digest, id); err != nil {
		t.Fatalf("%s must verify: %v", version, err)
	}
	id.Refs = StableRefs("1.999.0")
	if err := v.VerifyImage(ctx, repo, digest, id); codes.Of(err) != codes.AttestationFailed {
		t.Fatalf("%s verified as another version: %v", version, err)
	}
}

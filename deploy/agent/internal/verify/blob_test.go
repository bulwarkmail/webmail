package verify

import (
	"encoding/hex"
	"os"
	"testing"
	"time"

	"github.com/sigstore/sigstore-go/pkg/root"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
)

// testdata holds the Sigstore public-good trust root and the attestation
// bundle of bulwark-linux-arm64 from agent-release.yml's dry run 1, started
// by hand on main (commit 3baf7aa0). The binary itself is not needed: the
// bundle is checked against its sha256.
const (
	dryRunDigest = "5d09582d71265a3d398129623abb17e6b949e217f8d7f053db77ee5aaf006e27"
	dryRunCommit = "3baf7aa09190900f3d15501e8a08e373435009bc"
	dryRunSigned = 1797879289 // the transparency log's time in the bundle
)

func offlineVerifier(t *testing.T) *Verifier {
	t.Helper()
	b, err := os.ReadFile("testdata/trusted_root.json")
	if err != nil {
		t.Fatal(err)
	}
	tr, err := root.NewTrustedRootFromJSON(b)
	if err != nil {
		t.Fatal(err)
	}
	return &Verifier{Trust: tr}
}

// TestBlobIdentity checks the identity rules for agent binaries without
// the network: the signer must be agent-release.yml in bulwarkmail/webmail
// on one of the allowed refs, on a GitHub-hosted runner.
func TestBlobIdentity(t *testing.T) {
	v := offlineVerifier(t)
	bundle, err := os.ReadFile("testdata/dryrun-bulwark-linux-arm64.sigstore.json")
	if err != nil {
		t.Fatal(err)
	}
	digest, _ := hex.DecodeString(dryRunDigest)
	main := Identity{Repository: "bulwarkmail/webmail", Workflow: ".github/workflows/agent-release.yml", Refs: []string{"refs/heads/main"}}

	if err := v.VerifyBlob(bundle, digest, main); err != nil {
		t.Fatalf("the dry run's bundle must verify for refs/heads/main: %v", err)
	}
	withCommit := main
	withCommit.Commit = dryRunCommit
	if err := v.VerifyBlob(bundle, digest, withCommit); err != nil {
		t.Fatalf("the dry run's bundle must verify for its commit: %v", err)
	}

	_, prov, err := v.verifyBundle(bundle, digest, main, SLSAProvenanceV1)
	if err != nil || prov.Commit != dryRunCommit || !prov.SignedAt.Equal(time.Unix(dryRunSigned, 0)) {
		t.Fatalf("provenance %+v, %v; want commit %s signed at %s", prov, err, dryRunCommit, time.Unix(dryRunSigned, 0).UTC())
	}

	reject := map[string]Identity{}
	// What a release's self-update asks for: a build on the version's tag.
	reject["release refs"] = Identity{Repository: main.Repository, Workflow: main.Workflow, Refs: StableRefs("0.0.0-dryrun.1")}
	wf := main
	wf.Workflow = ".github/workflows/images.yml"
	reject["other workflow"] = wf
	repo := main
	repo.Repository = "bulwarkmail/webmail-fork"
	reject["other repository"] = repo
	commit := main
	commit.Commit = "0000000000000000000000000000000000000000"
	reject["other commit"] = commit
	for name, id := range reject {
		if err := v.VerifyBlob(bundle, digest, id); codes.Of(err) != codes.AttestationFailed {
			t.Errorf("%s: want attestation-failed, got %v", name, err)
		}
	}

	other := append([]byte(nil), digest...)
	other[0] ^= 1
	if err := v.VerifyBlob(bundle, other, main); codes.Of(err) != codes.AttestationFailed {
		t.Errorf("another binary's digest: want attestation-failed, got %v", err)
	}
	if err := v.VerifyBlob([]byte("[]"), digest, main); codes.Of(err) != codes.AttestationFailed {
		t.Errorf("a bundle that is not an object: want attestation-failed, got %v", err)
	}
}

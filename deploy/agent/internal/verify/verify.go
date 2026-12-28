// Package verify checks GitHub build provenance attestations (Sigstore
// bundles) for webmail images and agent release binaries against the
// public-good Sigstore trust root.
//
// An image is trusted only by digest: the agent resolves the tag once,
// verifies the attestation for that digest and runs the image by digest.
// The attestation must come from GitHub Actions in the source repository,
// from the expected workflow file on the expected ref, built on a
// GitHub-hosted runner, and (for beta) from the expected commit.
package verify

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"

	"github.com/google/go-containerregistry/pkg/name"
	v1 "github.com/google/go-containerregistry/pkg/v1"
	"github.com/google/go-containerregistry/pkg/v1/remote"
	"github.com/sigstore/sigstore-go/pkg/bundle"
	"github.com/sigstore/sigstore-go/pkg/fulcio/certificate"
	"github.com/sigstore/sigstore-go/pkg/root"
	"github.com/sigstore/sigstore-go/pkg/tuf"
	sgverify "github.com/sigstore/sigstore-go/pkg/verify"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
)

const (
	Issuer           = "https://token.actions.githubusercontent.com"
	BundleMediaType  = "application/vnd.dev.sigstore.bundle.v0.3+json"
	SLSAProvenanceV1 = "https://slsa.dev/provenance/v1"

	maxBundle    = 1 << 20
	maxReferrers = 32
)

// Identity is the signer an attestation must name.
type Identity struct {
	Repository string   // "bulwarkmail/webmail"
	Workflow   string   // ".github/workflows/docker-publish-releases.yml"
	Refs       []string // any of these, e.g. refs/tags/1.24.0 and refs/tags/v1.24.0
	Commit     string   // required source commit, or empty
}

// StableRefs are the tag refs a stable release may be built from.
func StableRefs(version string) []string {
	return []string{"refs/tags/" + version, "refs/tags/v" + version}
}

// Provenance is what an image's verified attestation says about its build.
type Provenance struct {
	SignedAt time.Time // the earliest time the transparency log or a timestamp authority vouches for
	Commit   string    // the source commit
}

func (id Identity) policies() ([]sgverify.PolicyOption, error) {
	if id.Repository == "" || id.Workflow == "" || len(id.Refs) == 0 {
		return nil, errors.New("incomplete signer identity")
	}
	var opts []sgverify.PolicyOption
	for _, ref := range id.Refs {
		san := "https://github.com/" + id.Repository + "/" + id.Workflow + "@" + ref
		sanM, err := sgverify.NewSANMatcher(san, "")
		if err != nil {
			return nil, err
		}
		issM, err := sgverify.NewIssuerMatcher(Issuer, "")
		if err != nil {
			return nil, err
		}
		ext := certificate.Extensions{
			SourceRepositoryURI:    "https://github.com/" + id.Repository,
			SourceRepositoryRef:    ref,
			SourceRepositoryDigest: id.Commit,
			BuildSignerURI:         san,
			RunnerEnvironment:      "github-hosted",
		}
		ci, err := sgverify.NewCertificateIdentity(sanM, issM, ext)
		if err != nil {
			return nil, err
		}
		opts = append(opts, sgverify.WithCertificateIdentity(ci))
	}
	return opts, nil
}

// Verifier verifies bundles. The trust root comes from the Sigstore TUF
// repository and is cached in TUFCache.
type Verifier struct {
	TUFCache string
	// Trust overrides the TUF trust root (tests).
	Trust root.TrustedMaterial
	// Remote options for registry access (tests use a local registry).
	Remote []remote.Option

	mu sync.Mutex
}

func (v *Verifier) trust() (root.TrustedMaterial, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.Trust != nil {
		return v.Trust, nil
	}
	opts := tuf.DefaultOptions()
	if v.TUFCache != "" {
		opts = opts.WithCachePath(v.TUFCache)
	}
	tr, err := root.NewLiveTrustedRoot(opts)
	if err != nil {
		return nil, codes.Wrap(codes.AttestationUnavailable, fmt.Errorf("sigstore trust root: %w", err))
	}
	v.Trust = tr
	return tr, nil
}

// verifyBundle checks one bundle against an artifact digest and identity
// and returns the verified in-toto statement's subject names and the
// build's provenance.
func (v *Verifier) verifyBundle(raw []byte, digest []byte, id Identity, wantPredicate string) ([]string, Provenance, error) {
	var prov Provenance
	tm, err := v.trust()
	if err != nil {
		return nil, prov, err
	}
	var b bundle.Bundle
	if err := b.UnmarshalJSON(raw); err != nil {
		return nil, prov, fmt.Errorf("bundle: %w", err)
	}
	sv, err := sgverify.NewVerifier(tm,
		sgverify.WithSignedCertificateTimestamps(1),
		sgverify.WithTransparencyLog(1),
		sgverify.WithObserverTimestamps(1),
	)
	if err != nil {
		return nil, prov, err
	}
	idOpts, err := id.policies()
	if err != nil {
		return nil, prov, err
	}
	res, err := sv.Verify(&b, sgverify.NewPolicy(sgverify.WithArtifactDigest("sha256", digest), idOpts...))
	if err != nil {
		return nil, prov, err
	}
	if wantPredicate == "" {
		return nil, prov, nil
	}
	if res.Statement == nil || res.Statement.GetPredicateType() != wantPredicate {
		return nil, prov, fmt.Errorf("attestation is not %s", wantPredicate)
	}
	var names []string
	for _, s := range res.Statement.GetSubject() {
		if hex.EncodeToString(digest) == s.GetDigest()["sha256"] {
			names = append(names, s.GetName())
		}
	}
	for _, ts := range res.VerifiedTimestamps {
		if prov.SignedAt.IsZero() || ts.Timestamp.Before(prov.SignedAt) {
			prov.SignedAt = ts.Timestamp.UTC()
		}
	}
	if res.Signature != nil && res.Signature.Certificate != nil {
		prov.Commit = res.Signature.Certificate.SourceRepositoryDigest
	}
	return names, prov, nil
}

// ResolveDigest returns the digest the registry serves for ref
// ("ghcr.io/bulwarkmail/webmail:1.24.0"): the manifest list's digest for a
// multi-platform image.
func (v *Verifier) ResolveDigest(ctx context.Context, ref string) (string, error) {
	r, err := name.ParseReference(ref, name.StrictValidation)
	if err != nil {
		return "", codes.Wrap(codes.PullFailed, err)
	}
	desc, err := remote.Head(r, append([]remote.Option{remote.WithContext(ctx)}, v.Remote...)...)
	if err != nil {
		return "", codes.Wrap(codes.PullFailed, fmt.Errorf("resolve %s: %w", ref, err))
	}
	return desc.Digest.String(), nil
}

// ImageVersion is the version label of repo@digest. Anyone who can push the
// image can write it, so it only counts together with ImageProvenance for the
// tag of that version.
func (v *Verifier) ImageVersion(ctx context.Context, repo, digest string) (string, error) {
	ref, err := name.NewDigest(repo+"@"+digest, name.StrictValidation)
	if err != nil {
		return "", codes.Wrap(codes.PullFailed, err)
	}
	img, err := remote.Image(ref, append([]remote.Option{remote.WithContext(ctx)}, v.Remote...)...)
	if err != nil {
		return "", codes.Wrap(codes.PullFailed, fmt.Errorf("read %s: %w", ref, err))
	}
	cfg, err := img.ConfigFile()
	if err != nil {
		return "", codes.Wrap(codes.PullFailed, fmt.Errorf("read %s: %w", ref, err))
	}
	return strings.TrimPrefix(cfg.Config.Labels["org.opencontainers.image.version"], "v"), nil
}

// VerifyImage checks that repo@digest has a build provenance attestation
// pushed next to it that verifies for id. repo has no tag
// ("ghcr.io/bulwarkmail/webmail"); digest is "sha256:<hex>".
func (v *Verifier) VerifyImage(ctx context.Context, repo, digest string, id Identity) error {
	_, err := v.ImageProvenance(ctx, repo, digest, id)
	return err
}

// ImageProvenance is VerifyImage that also says when and from which commit
// the image was built.
func (v *Verifier) ImageProvenance(ctx context.Context, repo, digest string, id Identity) (Provenance, error) {
	var none Provenance
	h, err := v1.NewHash(digest)
	if err != nil || h.Algorithm != "sha256" {
		return none, codes.Wrap(codes.AttestationFailed, fmt.Errorf("digest %q", digest))
	}
	raw, err := hex.DecodeString(h.Hex)
	if err != nil {
		return none, codes.Wrap(codes.AttestationFailed, err)
	}
	dref, err := name.NewDigest(repo+"@"+digest, name.StrictValidation)
	if err != nil {
		return none, codes.Wrap(codes.AttestationFailed, err)
	}
	ropts := append([]remote.Option{remote.WithContext(ctx)}, v.Remote...)
	idx, err := remote.Referrers(dref, ropts...)
	if err != nil {
		return none, codes.Wrap(codes.AttestationUnavailable, fmt.Errorf("list attestations: %w", err))
	}
	im, err := idx.IndexManifest()
	if err != nil {
		return none, codes.Wrap(codes.AttestationUnavailable, err)
	}
	var lastErr error = errors.New("no build provenance attestation found")
	tried := 0
	for _, d := range im.Manifests {
		if d.ArtifactType != BundleMediaType {
			continue
		}
		if tried++; tried > maxReferrers {
			break
		}
		b, err := v.fetchBundle(dref.Context(), d.Digest, ropts)
		if err != nil {
			lastErr = codes.Wrap(codes.AttestationUnavailable, err)
			continue
		}
		names, prov, err := v.verifyBundle(b, raw, id, SLSAProvenanceV1)
		if err != nil {
			lastErr = codes.Wrap(codes.AttestationFailed, err)
			continue
		}
		if !contains(names, repoName(repo)) {
			lastErr = codes.Wrap(codes.AttestationFailed, fmt.Errorf("attestation names %v, not %s", names, repoName(repo)))
			continue
		}
		return prov, nil
	}
	if codes.Of(lastErr) == codes.Internal {
		lastErr = codes.Wrap(codes.AttestationFailed, lastErr)
	}
	return none, lastErr
}

// repoName strips a registry's default port spelling differences; the
// attestation subject is "ghcr.io/owner/name".
func repoName(repo string) string { return strings.TrimSuffix(repo, "/") }

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

func (v *Verifier) fetchBundle(repo name.Repository, d v1.Hash, ropts []remote.Option) ([]byte, error) {
	img, err := remote.Image(repo.Digest(d.String()), ropts...)
	if err != nil {
		return nil, err
	}
	m, err := img.Manifest()
	if err != nil {
		return nil, err
	}
	if len(m.Layers) != 1 || string(m.Layers[0].MediaType) != BundleMediaType || m.Layers[0].Size > maxBundle {
		return nil, errors.New("attestation manifest has an unexpected layout")
	}
	l, err := img.LayerByDigest(m.Layers[0].Digest)
	if err != nil {
		return nil, err
	}
	rc, err := l.Compressed()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	b, err := io.ReadAll(io.LimitReader(rc, maxBundle+1))
	if err != nil {
		return nil, err
	}
	if len(b) > maxBundle {
		return nil, errors.New("attestation bundle too large")
	}
	return b, nil
}

// VerifyBlob checks a release asset's Sigstore bundle (actions/attest
// output, "<asset>.sigstore.json") against the asset's sha256.
func (v *Verifier) VerifyBlob(bundleJSON []byte, sha256sum []byte, id Identity) error {
	if len(bundleJSON) > maxBundle {
		return codes.Wrap(codes.AttestationFailed, errors.New("bundle too large"))
	}
	// Reject bundles that are not JSON objects before handing them on.
	if !json.Valid(bundleJSON) || !bytes.HasPrefix(bytes.TrimSpace(bundleJSON), []byte("{")) {
		return codes.Wrap(codes.AttestationFailed, errors.New("bundle is not JSON"))
	}
	if _, _, err := v.verifyBundle(bundleJSON, sha256sum, id, SLSAProvenanceV1); err != nil {
		if codes.Of(err) == codes.AttestationUnavailable {
			return err
		}
		return codes.Wrap(codes.AttestationFailed, err)
	}
	return nil
}

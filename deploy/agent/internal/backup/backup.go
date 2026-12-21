// Package backup saves and restores the webmail's data volumes in
// /var/lib/bulwark/backups/<id>/. Each volume is a gzipped tar made through
// a short-lived container of the webmail image already on the host, so no
// other image is needed and file owners and modes survive.
package backup

import (
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"syscall"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/docker"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
)

// Keep is how many backups stay after pruning, plus the one a rollback
// needs.
const Keep = 3

// IDRe is the format of run and backup ids.
var IDRe = regexp.MustCompile(`^[0-9]{8}T[0-9]{6}Z-[a-z-]+$`)

// Volume is one volume in a backup.
type Volume struct {
	Mount  string `json:"mount"`
	Volume string `json:"volume"`
	File   string `json:"file"`
	Bytes  int64  `json:"bytes"`
	SHA256 string `json:"sha256"`
}

// Manifest is backups/<id>/manifest.json.
type Manifest struct {
	Schema  int       `json:"schema"`
	ID      string    `json:"id"`
	At      time.Time `json:"at"`
	Version string    `json:"version"`
	Digest  string    `json:"digest"`
	Layout  string    `json:"layout"`
	Volumes []Volume  `json:"volumes"`
}

// Bytes is the backup's size on disk.
func (m Manifest) Bytes() int64 {
	var n int64
	for _, v := range m.Volumes {
		n += v.Bytes
	}
	return n
}

// Store is the backups directory.
type Store struct {
	Dir    string
	Docker docker.API
}

// List returns the complete backups, newest first.
func (s *Store) List() []Manifest {
	ents, _ := os.ReadDir(s.Dir)
	var out []Manifest
	for _, e := range ents {
		if !e.IsDir() || !IDRe.MatchString(e.Name()) {
			continue
		}
		m, err := s.Get(e.Name())
		if err == nil {
			out = append(out, m)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].At.After(out[j].At) })
	return out
}

// Get reads one backup's manifest.
func (s *Store) Get(id string) (Manifest, error) {
	if !IDRe.MatchString(id) {
		return Manifest{}, codes.Wrap(codes.NoBackup, fmt.Errorf("%q is not a backup id", id))
	}
	b, err := os.ReadFile(filepath.Join(s.Dir, id, "manifest.json"))
	if err != nil {
		return Manifest{}, codes.Wrap(codes.NoBackup, fmt.Errorf("backup %s: %w", id, err))
	}
	var m Manifest
	if err := json.Unmarshal(b, &m); err != nil || m.ID != id {
		return Manifest{}, codes.Wrap(codes.NoBackup, fmt.Errorf("backup %s: broken manifest", id))
	}
	return m, nil
}

// Size estimates the bytes a backup of in's volumes needs.
func (s *Store) Size(ctx context.Context, image string, in *layout.Install) (int64, error) {
	var n int64
	for _, m := range in.MountOrder() {
		b, err := s.Docker.VolumeSize(ctx, image, in.Volumes[m])
		if err != nil {
			return 0, err
		}
		n += b
	}
	return n, nil
}

// Create backs up every volume of in through image. version and digest
// describe the running webmail.
func (s *Store) Create(ctx context.Context, id, image, version, digest string, in *layout.Install, now time.Time, logf func(string, ...any)) (Manifest, error) {
	if !IDRe.MatchString(id) {
		return Manifest{}, codes.Wrap(codes.BackupFailed, fmt.Errorf("bad id %q", id))
	}
	dir := filepath.Join(s.Dir, id)
	tmp := filepath.Join(s.Dir, ".partial-"+id)
	os.RemoveAll(tmp)
	if err := os.MkdirAll(tmp, 0o700); err != nil {
		return Manifest{}, codes.Wrap(codes.BackupFailed, err)
	}
	m := Manifest{Schema: 1, ID: id, At: now.UTC(), Version: version, Digest: digest, Layout: in.DataLayout}
	for i, mount := range in.MountOrder() {
		vol := in.Volumes[mount]
		file := strconv.Itoa(i) + ".tar.gz"
		n, sum, err := s.export(ctx, image, vol, filepath.Join(tmp, file))
		if err != nil {
			os.RemoveAll(tmp)
			if codes.Of(err) == codes.DiskFull {
				return Manifest{}, err
			}
			return Manifest{}, codes.Wrap(codes.BackupFailed, fmt.Errorf("volume %s: %w", vol, err))
		}
		logf("backed up %s (%s) into %s, %d bytes", vol, mount, file, n)
		m.Volumes = append(m.Volumes, Volume{Mount: mount, Volume: vol, File: file, Bytes: n, SHA256: sum})
	}
	if err := control.WriteJSON(filepath.Join(tmp, "manifest.json"), m, 0o600); err != nil {
		os.RemoveAll(tmp)
		return Manifest{}, codes.Wrap(codes.BackupFailed, err)
	}
	os.RemoveAll(dir)
	if err := os.Rename(tmp, dir); err != nil {
		os.RemoveAll(tmp)
		return Manifest{}, codes.Wrap(codes.BackupFailed, err)
	}
	return m, nil
}

type countWriter struct {
	w io.Writer
	n int64
}

func (c *countWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n += int64(n)
	return n, err
}

func (s *Store) export(ctx context.Context, image, vol, path string) (int64, string, error) {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return 0, "", err
	}
	h := sha256.New()
	cw := &countWriter{w: io.MultiWriter(f, h)}
	gz := gzip.NewWriter(cw)
	err = s.Docker.VolumeExport(ctx, image, vol, gz)
	if cerr := gz.Close(); err == nil {
		err = cerr
	}
	if serr := f.Sync(); err == nil {
		err = serr
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		if isNoSpace(err) {
			return 0, "", codes.Wrap(codes.DiskFull, err)
		}
		return 0, "", err
	}
	return cw.n, hex.EncodeToString(h.Sum(nil)), nil
}

func isNoSpace(err error) bool { return errors.Is(err, syscall.ENOSPC) }

// Restore writes backup id back into in's volumes through image. The
// webmail must not run while this happens.
func (s *Store) Restore(ctx context.Context, id, image string, in *layout.Install, logf func(string, ...any)) error {
	m, err := s.Get(id)
	if err != nil {
		return err
	}
	if m.Layout != in.DataLayout || len(m.Volumes) != len(in.MountOrder()) {
		return codes.Wrap(codes.NoBackup, fmt.Errorf("backup %s is for another data layout", id))
	}
	// Check every file before touching any volume.
	for _, v := range m.Volumes {
		if in.Volumes[v.Mount] != v.Volume {
			return codes.Wrap(codes.NoBackup, fmt.Errorf("backup %s has volume %s for %s, the install uses %s", id, v.Volume, v.Mount, in.Volumes[v.Mount]))
		}
		if err := checkSum(filepath.Join(s.Dir, id, v.File), v.SHA256); err != nil {
			return codes.Wrap(codes.RestoreFailed, err)
		}
	}
	for _, v := range m.Volumes {
		f, err := os.Open(filepath.Join(s.Dir, id, v.File))
		if err != nil {
			return codes.Wrap(codes.RestoreFailed, err)
		}
		gz, err := gzip.NewReader(f)
		if err != nil {
			f.Close()
			return codes.Wrap(codes.RestoreFailed, err)
		}
		err = s.Docker.VolumeImport(ctx, image, v.Volume, gz)
		f.Close()
		if err != nil {
			return codes.Wrap(codes.RestoreFailed, fmt.Errorf("volume %s: %w", v.Volume, err))
		}
		logf("restored %s (%s) from backup %s", v.Volume, v.Mount, id)
	}
	return nil
}

func checkSum(path, want string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return err
	}
	if hex.EncodeToString(h.Sum(nil)) != want {
		return fmt.Errorf("%s does not match its checksum", filepath.Base(path))
	}
	return nil
}

// Prune deletes all but the newest Keep backups, never one in protect.
func (s *Store) Prune(protect ...string) []string {
	keep := map[string]bool{}
	for _, p := range protect {
		keep[p] = true
	}
	var removed []string
	for i, m := range s.List() {
		if i < Keep || keep[m.ID] {
			continue
		}
		if err := os.RemoveAll(filepath.Join(s.Dir, m.ID)); err == nil {
			removed = append(removed, m.ID)
		}
	}
	// Leftovers of interrupted backups.
	ents, _ := os.ReadDir(s.Dir)
	for _, e := range ents {
		if len(e.Name()) > 9 && e.Name()[:9] == ".partial-" {
			os.RemoveAll(filepath.Join(s.Dir, e.Name()))
		}
	}
	return removed
}

// Summaries converts manifests to status entries.
func Summaries(list []Manifest) []control.Backup {
	out := []control.Backup{}
	for _, m := range list {
		out = append(out, control.Backup{ID: m.ID, At: m.At, Version: m.Version, Bytes: m.Bytes()})
	}
	return out
}

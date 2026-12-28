// Package backup saves and restores the webmail's data volumes in
// /var/lib/bulwark/backups/<id>/. Each volume is a gzipped tar made through
// a short-lived container of the webmail image already on the host, so no
// other image is needed and file owners and modes survive.
package backup

import (
	"archive/tar"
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
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/unix"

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

// Size estimates the bytes a backup of in's volumes needs. It fails when
// their files are far longer than what the volumes hold (see limit).
func (s *Store) Size(ctx context.Context, image string, in *layout.Install) (int64, error) {
	var n int64
	for _, m := range in.MountOrder() {
		size, _, err := s.measure(ctx, image, in.Volumes[m])
		if err != nil {
			return 0, err
		}
		n += size.Used
	}
	return n, nil
}

// limit is how much of a volume a backup reads: twice the space the volume
// takes and all that is free. Only sparse files get longer, and those would
// keep the run busy for as long as they claim to be and fill the disk when
// the backup goes back in.
func limit(size docker.Size, free uint64) int64 {
	const most = 1 << 62
	return int64(min(uint64(size.Used)*2+min(free, most), most))
}

// measure returns a volume's size and limit, or an error when its files are
// longer than that.
func (s *Store) measure(ctx context.Context, image, vol string) (docker.Size, int64, error) {
	size, err := s.Docker.VolumeSize(ctx, image, vol)
	if err != nil {
		return size, 0, err
	}
	var st unix.Statfs_t
	if err := unix.Statfs(s.Dir, &st); err != nil {
		return size, 0, err
	}
	most := limit(size, st.Bavail*uint64(st.Bsize))
	if size.Files > most {
		return size, 0, codes.Wrap(codes.DiskFull, fmt.Errorf("the files in volume %s are %d MiB long but take %d MiB of disk space; "+
			"such sparse files would not fit when the backup is restored. `sudo du -ah --apparent-size` in the volume's folder shows them", vol, size.Files>>20, size.Used>>20))
	}
	return size, most, nil
}

// limitWriter passes on at most left bytes and then fails.
type limitWriter struct {
	w    io.Writer
	left int64
	err  error
}

func (l *limitWriter) Write(p []byte) (int, error) {
	if int64(len(p)) > l.left {
		l.err = codes.Wrap(codes.BackupFailed, errors.New("the volume has far more data than it takes on the disk, or grew while it was read"))
		return 0, l.err
	}
	l.left -= int64(len(p))
	return l.w.Write(p)
}

// read exports the volume into w, up to its limit.
func (s *Store) read(ctx context.Context, image, vol string, w io.Writer) error {
	_, most, err := s.measure(ctx, image, vol)
	if err != nil {
		return err
	}
	lw := &limitWriter{w: w, left: most}
	if err := s.Docker.VolumeExport(ctx, image, vol, lw); lw.err == nil {
		return err
	}
	return lw.err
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
	// The fingerprint is read back from the files just written, so it
	// describes exactly what a restore brings back.
	fp := map[string]Fingerprint{}
	for _, v := range m.Volumes {
		f, err := fileFingerprint(filepath.Join(tmp, v.File))
		if err != nil {
			os.RemoveAll(tmp)
			return Manifest{}, codes.Wrap(codes.BackupFailed, fmt.Errorf("read back %s: %w", v.File, err))
		}
		fp[v.Mount] = f
	}
	if err := control.WriteJSON(filepath.Join(tmp, fingerprintFile), fp, 0o600); err != nil {
		os.RemoveAll(tmp)
		return Manifest{}, writeFailed(err)
	}
	if err := control.WriteJSON(filepath.Join(tmp, "manifest.json"), m, 0o600); err != nil {
		os.RemoveAll(tmp)
		return Manifest{}, writeFailed(err)
	}
	os.RemoveAll(dir)
	if err := os.Rename(tmp, dir); err != nil {
		os.RemoveAll(tmp)
		return Manifest{}, codes.Wrap(codes.BackupFailed, err)
	}
	return m, nil
}

// countWriter counts what it writes and keeps the first write error, which
// docker's own error only repeats as text.
type countWriter struct {
	w   io.Writer
	n   int64
	err error
}

func (c *countWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n += int64(n)
	if c.err == nil {
		c.err = err
	}
	return n, err
}

func (s *Store) export(ctx context.Context, image, vol, path string) (int64, string, error) {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return 0, "", err
	}
	return s.exportTo(ctx, image, vol, f)
}

// exportTo writes the volume into f and closes it.
func (s *Store) exportTo(ctx context.Context, image, vol string, f *os.File) (int64, string, error) {
	h := sha256.New()
	cw := &countWriter{w: io.MultiWriter(f, h)}
	gz := gzip.NewWriter(cw)
	err := s.read(ctx, image, vol, gz)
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
		if isNoSpace(cw.err) {
			err = cw.err
		}
		if isNoSpace(err) {
			return 0, "", codes.Wrap(codes.DiskFull, err)
		}
		return 0, "", err
	}
	return cw.n, hex.EncodeToString(h.Sum(nil)), nil
}

func isNoSpace(err error) bool { return errors.Is(err, syscall.ENOSPC) }

// writeFailed is the error for a file of the backup that could not be written.
func writeFailed(err error) error {
	if isNoSpace(err) {
		return codes.Wrap(codes.DiskFull, err)
	}
	return codes.Wrap(codes.BackupFailed, err)
}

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

// fingerprintFile holds, per mount point, a hash of every entry of the
// volume at backup time.
const fingerprintFile = "fingerprint.json"

// Fingerprint maps each path in a volume to a hash of its type, mode,
// owner, size, modification time, link target and content. Two fingerprints
// are equal exactly when a restore would change nothing.
type Fingerprint map[string]string

// ReadFingerprint hashes every entry of a tar stream.
func ReadFingerprint(r io.Reader) (Fingerprint, error) {
	fp := Fingerprint{}
	tr := tar.NewReader(r)
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return fp, nil
		}
		if err != nil {
			return nil, err
		}
		sum := sha256.New()
		fmt.Fprintf(sum, "%c %o %d %d %d %d %q\n", h.Typeflag, h.Mode, h.Uid, h.Gid, h.Size, h.ModTime.Unix(), h.Linkname)
		if _, err := io.Copy(sum, tr); err != nil {
			return nil, err
		}
		name := strings.TrimPrefix(strings.TrimPrefix(h.Name, "./"), "/")
		name = strings.TrimSuffix(name, "/")
		if name == "" {
			name = "."
		}
		fp[name] = hex.EncodeToString(sum.Sum(nil))
	}
}

func fileFingerprint(path string) (Fingerprint, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return nil, err
	}
	return ReadFingerprint(gz)
}

// diff lists the paths added, removed or changed between a and b, sorted.
func diff(a, b Fingerprint) []string {
	var out []string
	for k, v := range a {
		if b[k] != v {
			out = append(out, k)
		}
	}
	for k := range b {
		if _, ok := a[k]; !ok {
			out = append(out, k)
		}
	}
	sort.Strings(out)
	return out
}

// Changed reads the volumes of in through image and lists every path that
// differs from backup id, as mount point plus path. A volume whose
// fingerprint is missing from the backup counts as changed. The webmail
// may keep running while this reads.
func (s *Store) Changed(ctx context.Context, id, image string, in *layout.Install) ([]string, error) {
	b, err := os.ReadFile(filepath.Join(s.Dir, id, fingerprintFile))
	if err != nil {
		return nil, fmt.Errorf("backup %s has no fingerprint: %w", id, err)
	}
	var saved map[string]Fingerprint
	if err := json.Unmarshal(b, &saved); err != nil {
		return nil, fmt.Errorf("backup %s: broken fingerprint: %w", id, err)
	}
	var out []string
	for _, mount := range in.MountOrder() {
		want, ok := saved[mount]
		if !ok {
			return nil, fmt.Errorf("backup %s has no fingerprint for %s", id, mount)
		}
		pr, pw := io.Pipe()
		done := make(chan error, 1)
		var now Fingerprint
		go func() {
			fp, err := ReadFingerprint(pr)
			// Drain what follows the end-of-archive marker so the export
			// never blocks on a full pipe.
			io.Copy(io.Discard, pr)
			now = fp
			done <- err
		}()
		err := s.read(ctx, image, in.Volumes[mount], pw)
		pw.CloseWithError(err)
		ferr := <-done
		if err != nil {
			return nil, fmt.Errorf("read %s: %w", in.Volumes[mount], err)
		}
		if ferr != nil {
			return nil, fmt.Errorf("read %s: %w", in.Volumes[mount], ferr)
		}
		for _, p := range diff(want, now) {
			if p == "." {
				out = append(out, mount)
			} else {
				out = append(out, mount+"/"+p)
			}
		}
	}
	return out, nil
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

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
	"math"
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
		n, sum, err := s.export(ctx, image, vol, filepath.Join(tmp, file), logf)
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
	// describes exactly what a restore brings back. Also run the restore's
	// own archive inspection over each written file.
	fp := map[string]Fingerprint{}
	for _, v := range m.Volumes {
		p := filepath.Join(tmp, v.File)
		info, err := inspectArchive(p, v.SHA256)
		if err != nil {
			if errors.Is(err, ErrUnreadableArchive) {
				os.RemoveAll(tmp)
				return Manifest{}, codes.Wrap(codes.BackupFailed, fmt.Errorf("read back %s: %w", v.File, err))
			}
			logf("warning: backup %s (%s) did not pass restore check: %v", id, v.File, err)
			f, ferr := fileFingerprint(p)
			if ferr != nil {
				os.RemoveAll(tmp)
				return Manifest{}, codes.Wrap(codes.BackupFailed, fmt.Errorf("read back %s: %w", v.File, ferr))
			}
			fp[v.Mount] = f
			continue
		}
		for _, w := range info.Warnings {
			logf("warning: backup %s (%s): %s", id, v.File, w)
		}
		fp[v.Mount] = info.Fingerprint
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

func (s *Store) export(ctx context.Context, image, vol, path string, logf func(string, ...any)) (int64, string, error) {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return 0, "", err
	}
	return s.exportTo(ctx, image, vol, f, logf)
}

func specialKind(typeflag byte) string {
	switch typeflag {
	case tar.TypeFifo:
		return "fifo"
	case tar.TypeChar:
		return "character device"
	case tar.TypeBlock:
		return "block device"
	default:
		return ""
	}
}

// exportTo writes the volume into f and closes it, omitting pipes and devices
// (which hold no data and cannot be restored safely) with a warning in logf.
func (s *Store) exportTo(ctx context.Context, image, vol string, f *os.File, logf func(string, ...any)) (int64, string, error) {
	h := sha256.New()
	cw := &countWriter{w: io.MultiWriter(f, h)}
	gz := gzip.NewWriter(cw)
	tw := tar.NewWriter(gz)

	pr, pw := io.Pipe()
	filterErr := make(chan error, 1)
	go func() {
		tr := tar.NewReader(pr)
		for {
			hdr, err := tr.Next()
			if err == io.EOF {
				// Some tars pad the archive behind its end.
				io.Copy(io.Discard, pr)
				filterErr <- nil
				return
			}
			if err != nil {
				io.Copy(io.Discard, pr)
				filterErr <- err
				return
			}
			if kind := specialKind(hdr.Typeflag); kind != "" {
				if logf != nil {
					logf("warning: skipped %s %s in volume %s", kind, hdr.Name, vol)
				}
				continue
			}
			outHdr := *hdr
			if len(outHdr.PAXRecords) == 0 && len(outHdr.Xattrs) == 0 {
				outHdr.Format = tar.FormatGNU
			} else {
				outHdr.Format = tar.FormatUnknown
			}
			if err := tw.WriteHeader(&outHdr); err != nil {
				io.Copy(io.Discard, pr)
				filterErr <- err
				return
			}
			if hdr.Size > 0 {
				if _, err := io.Copy(tw, tr); err != nil {
					io.Copy(io.Discard, pr)
					filterErr <- err
					return
				}
			}
		}
	}()

	readErr := s.read(ctx, image, vol, pw)
	pw.CloseWithError(readErr)
	fErr := <-filterErr
	err := readErr
	if err == nil {
		err = fErr
	}
	if cerr := tw.Close(); err == nil {
		err = cerr
	}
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

// ErrUnreadableArchive marks errors where a backup archive cannot be read or
// verified (broken manifest, checksum mismatch, broken gzip/tar stream,
// fingerprint mismatch), as opposed to disk-space or entry-policy errors.
var ErrUnreadableArchive = errors.New("unreadable backup archive")

type unreadableError struct{ err error }

func (e unreadableError) Error() string { return e.err.Error() }
func (e unreadableError) Unwrap() error { return e.err }
func (e unreadableError) Is(target error) bool {
	return target == ErrUnreadableArchive
}

func unreadable(err error) error {
	if err == nil {
		return nil
	}
	return unreadableError{err: err}
}

// RestoreVolume holds a verified backup archive ready to unpack.
type RestoreVolume struct {
	Volume
	UnpackedBytes       uint64
	Fingerprint         Fingerprint
	UnpackedFingerprint Fingerprint
	Mtimes              []docker.EntryMtime
	SkippedFifos        []string
}

// RestorePlan is a validated backup and its per-volume unpack plan.
type RestorePlan struct {
	Manifest Manifest
	Volumes  []RestoreVolume
	Warnings []string
}

// FormatGB formats a byte count in GB rounded up so freeing the stated amount
// is always enough, and never rounds down to 0.0 GB for non-empty requirements.
func FormatGB(bytes uint64) string {
	if bytes == 0 {
		return "0.0 GB"
	}
	gb := float64(bytes) / 1e9
	if gb < 1 {
		v := math.Ceil(gb*100) / 100
		if v < 0.01 {
			v = 0.01
		}
		return fmt.Sprintf("%.2f GB", v)
	}
	return fmt.Sprintf("%.1f GB", math.Ceil(gb*10)/10)
}

// formatFreeGB rounds available free space down so the reported free space is
// always strictly less than the required amount when CheckRestore fails.
func formatFreeGB(bytes uint64) string {
	gb := float64(bytes) / 1e9
	if gb < 1 {
		return fmt.Sprintf("%.2f GB", math.Floor(gb*100)/100)
	}
	return fmt.Sprintf("%.1f GB", math.Floor(gb*10)/10)
}

func spaceMargin(need uint64) uint64 {
	const (
		minMargin = 1 << 20
		maxMargin = 64 << 20
	)
	m := need / 10
	if m < minMargin {
		return minMargin
	}
	if m > maxMargin {
		return maxMargin
	}
	return m
}

func (s *Store) validateManifest(id string, in *layout.Install) (Manifest, error) {
	m, err := s.Get(id)
	if err != nil {
		return Manifest{}, err
	}
	if m.Layout != in.DataLayout || len(m.Volumes) != len(in.MountOrder()) {
		return Manifest{}, codes.Wrap(codes.NoBackup, fmt.Errorf("backup %s is for another data layout", id))
	}
	seen := map[string]bool{}
	for _, v := range m.Volumes {
		if seen[v.Mount] || v.Volume == "" || in.Volumes[v.Mount] != v.Volume {
			return Manifest{}, codes.Wrap(codes.NoBackup, fmt.Errorf("backup %s has volume %s for %s, the install uses %s", id, v.Volume, v.Mount, in.Volumes[v.Mount]))
		}
		if v.File == "" || filepath.Base(v.File) != v.File || v.File == "." || v.File == ".." {
			return Manifest{}, codes.Wrap(codes.RestoreFailed, fmt.Errorf("backup %s has invalid archive file name %q", id, v.File))
		}
		seen[v.Mount] = true
	}
	return m, nil
}

// Validate checks a backup's manifest, layout mapping and archive checksums
// without taking any service offline.
func (s *Store) Validate(id string, in *layout.Install) (Manifest, error) {
	m, err := s.validateManifest(id, in)
	if err != nil {
		return Manifest{}, err
	}
	for _, v := range m.Volumes {
		if err := checkSum(filepath.Join(s.Dir, id, v.File), v.SHA256); err != nil {
			return Manifest{}, codes.Wrap(codes.RestoreFailed, err)
		}
	}
	return m, nil
}

// CheckRestore validates the backup manifest, archive integrity, entry safety,
// optional fingerprint.json and target filesystem free space before any
// service is stopped or any volume is touched.
func (s *Store) CheckRestore(ctx context.Context, id, image string, in *layout.Install) (*RestorePlan, error) {
	m, err := s.validateManifest(id, in)
	if err != nil {
		return nil, err
	}
	// Compare with fingerprint.json when the backup has one.
	var savedFP map[string]Fingerprint
	fpBytes, err := os.ReadFile(filepath.Join(s.Dir, id, fingerprintFile))
	if err == nil {
		if err := json.Unmarshal(fpBytes, &savedFP); err != nil {
			return nil, codes.Wrap(codes.RestoreFailed, unreadable(fmt.Errorf("backup %s: broken fingerprint: %w", id, err)))
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, codes.Wrap(codes.RestoreFailed, unreadable(fmt.Errorf("backup %s: read fingerprint: %w", id, err)))
	}

	plan := &RestorePlan{Manifest: m, Volumes: make([]RestoreVolume, 0, len(m.Volumes))}
	for _, v := range m.Volumes {
		info, err := inspectArchive(filepath.Join(s.Dir, id, v.File), v.SHA256)
		if err != nil {
			return nil, codes.Wrap(codes.RestoreFailed, fmt.Errorf("backup %s (%s): %w", id, v.File, err))
		}
		if savedFP != nil {
			want, ok := savedFP[v.Mount]
			if !ok {
				return nil, codes.Wrap(codes.RestoreFailed, unreadable(fmt.Errorf("backup %s: fingerprint has no entry for %s", id, v.Mount)))
			}
			if d := diff(want, info.Fingerprint); len(d) > 0 {
				return nil, codes.Wrap(codes.RestoreFailed, unreadable(fmt.Errorf("backup %s (%s): archive does not match fingerprint.json (%s)", id, v.File, d[0])))
			}
		}
		plan.Warnings = append(plan.Warnings, info.Warnings...)
		plan.Volumes = append(plan.Volumes, RestoreVolume{
			Volume:              v,
			UnpackedBytes:       info.UnpackedBytes,
			Fingerprint:         info.Fingerprint,
			UnpackedFingerprint: info.UnpackedFingerprint,
			Mtimes:              info.Mtimes,
			SkippedFifos:        info.SkippedFifos,
		})
	}

	// Check free space on each target volume's filesystem, summing volumes that
	// live on the same filesystem so old and new data fit side by side.
	type fsNeed struct {
		free   uint64
		need   uint64
		mounts []string
	}
	byFS := map[string]*fsNeed{}
	var fsOrder []string
	for _, v := range plan.Volumes {
		fs, err := s.Docker.VolumeFS(ctx, image, v.Volume.Volume)
		if err != nil {
			return nil, codes.Wrap(codes.RestoreFailed, fmt.Errorf("check free space on volume %s: %w", v.Volume.Volume, err))
		}
		key := fs.ID
		g, ok := byFS[key]
		if !ok {
			g = &fsNeed{free: fs.Free}
			byFS[key] = g
			fsOrder = append(fsOrder, key)
		}
		if fs.Free < g.free {
			g.free = fs.Free
		}
		g.need += v.UnpackedBytes
		g.mounts = append(g.mounts, v.Mount)
	}
	for _, key := range fsOrder {
		g := byFS[key]
		required := g.need + spaceMargin(g.need)
		if g.free < required {
			short := required - g.free
			return nil, codes.Wrap(codes.DiskFull, fmt.Errorf(
				"not enough free disk space to unpack backup %s safely beside the existing data (%s): need %s free, have %s (free at least %s more)",
				id, strings.Join(g.mounts, ", "), FormatGB(required), formatFreeGB(g.free), FormatGB(short)))
		}
	}
	return plan, nil
}

type archiveInfo struct {
	UnpackedBytes       uint64
	Fingerprint         Fingerprint
	UnpackedFingerprint Fingerprint
	Mtimes              []docker.EntryMtime
	SkippedFifos        []string
	Warnings            []string
}

func cleanTarPath(raw string) (string, []string, error) {
	if strings.ContainsRune(raw, '\x00') {
		return "", nil, fmt.Errorf("path %q contains a NUL byte", raw)
	}
	if strings.HasPrefix(raw, "/") {
		return "", nil, fmt.Errorf("path %q is absolute", raw)
	}
	parts := strings.Split(raw, "/")
	cleanParts := make([]string, 0, len(parts))
	for _, p := range parts {
		if p == "" || p == "." {
			continue
		}
		if p == ".." {
			return "", nil, fmt.Errorf("path %q contains '..'", raw)
		}
		cleanParts = append(cleanParts, p)
	}
	if len(cleanParts) == 0 {
		return ".", nil, nil
	}
	return strings.Join(cleanParts, "/"), cleanParts, nil
}

func hashTarEntry(hdr *tar.Header, r io.Reader) (string, int64, error) {
	sum := sha256.New()
	fmt.Fprintf(sum, "%c %o %d %d %d %d %q\n", hdr.Typeflag, hdr.Mode, hdr.Uid, hdr.Gid, hdr.Size, hdr.ModTime.Unix(), hdr.Linkname)
	n, err := io.Copy(sum, r)
	if err != nil {
		return "", n, err
	}
	return hex.EncodeToString(sum.Sum(nil)), n, nil
}

func hashRegEntry(hdr *tar.Header, r io.Reader) (string, int64, error) {
	sum := sha256.New()
	fmt.Fprintf(sum, "%c %o %d %d %d %d %q\n", tar.TypeReg, hdr.Mode, hdr.Uid, hdr.Gid, hdr.Size, hdr.ModTime.Unix(), "")
	n, err := io.Copy(sum, r)
	if err != nil {
		return "", n, err
	}
	return hex.EncodeToString(sum.Sum(nil)), n, nil
}

func inspectArchive(archivePath, wantSHA256 string) (archiveInfo, error) {
	f, err := os.Open(archivePath)
	if err != nil {
		return archiveInfo{}, unreadable(err)
	}
	defer f.Close()

	h := sha256.New()
	tee := io.TeeReader(f, h)
	gz, err := gzip.NewReader(tee)
	if err != nil {
		io.Copy(io.Discard, tee)
		if wantSHA256 != "" && hex.EncodeToString(h.Sum(nil)) != wantSHA256 {
			return archiveInfo{}, unreadable(fmt.Errorf("%s does not match its checksum", filepath.Base(archivePath)))
		}
		return archiveInfo{}, unreadable(fmt.Errorf("gzip header: %w", err))
	}

	fp := Fingerprint{}
	unpackedFP := Fingerprint{}
	seen := map[string]bool{}
	regFiles := map[string]bool{}
	regSums := map[string]string{}
	symlinks := map[string]bool{}
	ancestors := map[string]bool{}
	var unpacked uint64
	var mtimes []docker.EntryMtime
	var skippedFifos []string
	var warnings []string

	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			gz.Close()
			return archiveInfo{}, unreadable(fmt.Errorf("tar stream: %w", err))
		}
		rel, linkTarget, skipFifo, err := validateTarEntry(hdr, seen, regFiles, symlinks, ancestors)
		if err != nil {
			gz.Close()
			return archiveInfo{}, err
		}
		if skipFifo {
			// Keep old fingerprint.json compatible, but omit from UnpackedFingerprint
			// and strip the fifo when unpacking so old backups still restore cleanly.
			digest, _, err := hashTarEntry(hdr, tr)
			if err != nil {
				gz.Close()
				return archiveInfo{}, unreadable(fmt.Errorf("read %s: %w", hdr.Name, err))
			}
			fp[rel] = digest
			skippedFifos = append(skippedFifos, rel)
			warnings = append(warnings, fmt.Sprintf("skipped fifo %s from archive", rel))
			continue
		}

		var digest string
		var n int64
		if hdr.Typeflag == tar.TypeReg || hdr.Typeflag == tar.TypeRegA {
			// Hash both the legacy format (for fingerprint.json) and the
			// canonical regular-file format (for order-independent hard-link
			// comparison against the unpacked directory).
			rawSum := sha256.New()
			fmt.Fprintf(rawSum, "%c %o %d %d %d %d %q\n", hdr.Typeflag, hdr.Mode, hdr.Uid, hdr.Gid, hdr.Size, hdr.ModTime.Unix(), hdr.Linkname)
			regSum := sha256.New()
			fmt.Fprintf(regSum, "%c %o %d %d %d %d %q\n", tar.TypeReg, hdr.Mode, hdr.Uid, hdr.Gid, hdr.Size, hdr.ModTime.Unix(), "")
			n, err = io.Copy(io.MultiWriter(rawSum, regSum), tr)
			if err != nil {
				gz.Close()
				return archiveInfo{}, unreadable(fmt.Errorf("read %s: %w", hdr.Name, err))
			}
			digest = hex.EncodeToString(rawSum.Sum(nil))
			regDigest := hex.EncodeToString(regSum.Sum(nil))
			fp[rel] = digest
			unpackedFP[rel] = regDigest
			regSums[rel] = regDigest
		} else if hdr.Typeflag == tar.TypeLink {
			digest, n, err = hashTarEntry(hdr, tr)
			if err != nil {
				gz.Close()
				return archiveInfo{}, unreadable(fmt.Errorf("read %s: %w", hdr.Name, err))
			}
			fp[rel] = digest
			unpackedFP[rel] = regSums[linkTarget]
			regSums[rel] = regSums[linkTarget]
		} else {
			digest, n, err = hashTarEntry(hdr, tr)
			if err != nil {
				gz.Close()
				return archiveInfo{}, unreadable(fmt.Errorf("read %s: %w", hdr.Name, err))
			}
			fp[rel] = digest
			unpackedFP[rel] = digest
		}

		// Estimate allocated disk blocks (4 KiB granularity) + per-entry metadata.
		unpacked += 4096
		if n > 0 {
			unpacked += uint64((n + 4095) &^ 4095)
		}
		if hdr.Typeflag == tar.TypeSymlink {
			mtimes = append(mtimes, docker.EntryMtime{
				Path:  rel,
				Unix:  hdr.ModTime.Unix(),
				Owner: fmt.Sprintf("%d:%d", hdr.Uid, hdr.Gid),
			})
		} else if hdr.Typeflag == tar.TypeDir && hdr.ModTime.Unix() > 0 {
			mtimes = append(mtimes, docker.EntryMtime{Path: rel, Unix: hdr.ModTime.Unix()})
		}
	}

	// Drain any trailing bytes inside the gzip stream and verify CRC32/ISIZE,
	// even though tar already saw its end-of-archive zero blocks.
	if _, err := io.Copy(io.Discard, gz); err != nil {
		gz.Close()
		return archiveInfo{}, unreadable(fmt.Errorf("gzip stream ended early: %w", err))
	}
	if err := gz.Close(); err != nil {
		return archiveInfo{}, unreadable(fmt.Errorf("gzip trailer: %w", err))
	}
	if _, err := io.Copy(io.Discard, tee); err != nil {
		return archiveInfo{}, unreadable(err)
	}
	if wantSHA256 != "" && hex.EncodeToString(h.Sum(nil)) != wantSHA256 {
		return archiveInfo{}, unreadable(fmt.Errorf("%s does not match its checksum", filepath.Base(archivePath)))
	}

	// Sort mtime targets deepest-first so restoring children never bumps parent
	// directory mtimes; "." goes last.
	sort.Slice(mtimes, func(i, j int) bool {
		if mtimes[i].Path == "." {
			return false
		}
		if mtimes[j].Path == "." {
			return true
		}
		di := strings.Count(mtimes[i].Path, "/")
		dj := strings.Count(mtimes[j].Path, "/")
		if di != dj {
			return di > dj
		}
		return mtimes[i].Path > mtimes[j].Path
	})

	return archiveInfo{
		UnpackedBytes:       unpacked,
		Fingerprint:         fp,
		UnpackedFingerprint: unpackedFP,
		Mtimes:              mtimes,
		SkippedFifos:        skippedFifos,
		Warnings:            warnings,
	}, nil
}

// validateTarEntry enforces entry safety before tar ever runs in a container:
// no "..", no absolute paths, no duplicate names, no entries below a symlink,
// hard links only to earlier ordinary files inside the same archive (with no
// symlink along the target path), no device nodes, and no collision with
// temporary restore directories. FIFOs from older backups are flagged to be
// skipped with a warning rather than unpacked.
func validateTarEntry(hdr *tar.Header, seen, regFiles, symlinks, ancestors map[string]bool) (rel, linkTarget string, skipFifo bool, err error) {
	rel, cleanParts, perr := cleanTarPath(hdr.Name)
	if perr != nil {
		return "", "", false, fmt.Errorf("archive entry %q: %w", hdr.Name, perr)
	}
	if len(cleanParts) > 0 && strings.HasPrefix(cleanParts[0], docker.RestorePrefix) {
		return "", "", false, fmt.Errorf("archive entry %q collides with restore staging name", hdr.Name)
	}
	if seen[rel] {
		return "", "", false, fmt.Errorf("archive contains duplicate entry %q", hdr.Name)
	}
	seen[rel] = true

	// Refuse any entry whose ancestor is a symlink.
	for i := 1; i < len(cleanParts); i++ {
		anc := strings.Join(cleanParts[:i], "/")
		if symlinks[anc] {
			return "", "", false, fmt.Errorf("archive entry %q lies below symlink %q", hdr.Name, anc)
		}
		ancestors[anc] = true
	}

	switch hdr.Typeflag {
	case tar.TypeReg, tar.TypeRegA:
		if rel == "." || ancestors[rel] {
			return "", "", false, fmt.Errorf("archive entry %q conflicts with an earlier entry below it", hdr.Name)
		}
		regFiles[rel] = true
	case tar.TypeDir:
	case tar.TypeSymlink:
		if rel == "." {
			return "", "", false, fmt.Errorf("archive root cannot be a symlink")
		}
		if strings.ContainsRune(hdr.Linkname, '\x00') || hdr.Linkname == "" {
			return "", "", false, fmt.Errorf("symlink %q has an invalid target", hdr.Name)
		}
		if ancestors[rel] {
			return "", "", false, fmt.Errorf("symlink %q conflicts with an earlier entry below it", hdr.Name)
		}
		symlinks[rel] = true
	case tar.TypeLink:
		if rel == "." {
			return "", "", false, fmt.Errorf("archive root cannot be a hard link")
		}
		if ancestors[rel] {
			return "", "", false, fmt.Errorf("hard link %q conflicts with an earlier entry below it", hdr.Name)
		}
		target, targetParts, terr := cleanTarPath(hdr.Linkname)
		if terr != nil || target == "." || len(targetParts) == 0 {
			return "", "", false, fmt.Errorf("hard link %q has invalid target %q", hdr.Name, hdr.Linkname)
		}
		if strings.HasPrefix(targetParts[0], docker.RestorePrefix) {
			return "", "", false, fmt.Errorf("hard link %q target %q collides with restore staging name", hdr.Name, hdr.Linkname)
		}
		for i := 1; i <= len(targetParts); i++ {
			if symlinks[strings.Join(targetParts[:i], "/")] {
				return "", "", false, fmt.Errorf("hard link %q target %q crosses a symlink", hdr.Name, hdr.Linkname)
			}
		}
		if !regFiles[target] {
			return "", "", false, fmt.Errorf("hard link %q target %q is not an earlier regular file in the archive", hdr.Name, hdr.Linkname)
		}
		regFiles[rel] = true
		linkTarget = target
	case tar.TypeFifo:
		return rel, "", true, nil
	case tar.TypeChar, tar.TypeBlock:
		return "", "", false, fmt.Errorf("archive entry %q is a special device, which is not allowed", hdr.Name)
	default:
		return "", "", false, fmt.Errorf("archive entry %q has unsupported type %q", hdr.Name, hdr.Typeflag)
	}
	return rel, linkTarget, false, nil
}

// StageAll unpacks and verifies every volume of plan into dirName beside the
// live data without modifying any live file. On any failure it removes dirName
// from every volume so no unpacked data is left behind.
func (s *Store) StageAll(ctx context.Context, plan *RestorePlan, image, dirName string, logf func(string, ...any)) error {
	var staged []Volume
	cleanup := func() {
		cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
		defer cancel()
		for _, v := range staged {
			if err := s.Docker.DiscardRestore(cctx, image, v.Volume, dirName); err != nil {
				logf("remove staged restore on %s: %v", v.Volume, err)
			}
		}
	}
	for _, rv := range plan.Volumes {
		staged = append(staged, rv.Volume)
		if err := s.stageOne(ctx, plan.Manifest.ID, rv, image, dirName, logf); err != nil {
			cleanup()
			if looksLikeNoSpace(err) {
				need := rv.UnpackedBytes + spaceMargin(rv.UnpackedBytes)
				return codes.Wrap(codes.DiskFull, fmt.Errorf("volume %s ran out of disk space while unpacking (need %s free): %w", rv.Volume.Volume, FormatGB(need), err))
			}
			return codes.Wrap(codes.RestoreFailed, fmt.Errorf("volume %s: %w", rv.Volume.Volume, err))
		}
		logf("unpacked and verified %s (%s) from backup %s", rv.Volume.Volume, rv.Mount, plan.Manifest.ID)
	}
	return nil
}

// trackReader records the first non-EOF read error so a closed pipe writer
// can never mask a gzip decompression or truncation error.
type trackReader struct {
	r   io.Reader
	err error
}

func (t *trackReader) Read(p []byte) (int, error) {
	n, err := t.r.Read(p)
	if err != nil && err != io.EOF && t.err == nil {
		t.err = err
	}
	return n, err
}

func (s *Store) stageOne(ctx context.Context, id string, rv RestoreVolume, image, dirName string, logf func(string, ...any)) error {
	f, err := os.Open(filepath.Join(s.Dir, id, rv.File))
	if err != nil {
		return err
	}
	defer f.Close()

	gz, err := gzip.NewReader(f)
	if err != nil {
		return fmt.Errorf("gzip header: %w", err)
	}

	// Stream through a pipe so we always drain gz to EOF and check gz.Close(),
	// failing on a truncated/corrupt gzip stream even if tar exited 0 early.
	// When an older backup contains FIFOs, strip them out of the stream with
	// a warning so tar never creates special files.
	tr := &trackReader{r: gz}
	pr, pw := io.Pipe()
	pipeErr := make(chan error, 1)
	go func() {
		var copyErr error
		if len(rv.SkippedFifos) > 0 {
			tarIn := tar.NewReader(tr)
			tarOut := tar.NewWriter(pw)
			for {
				hdr, err := tarIn.Next()
				if err == io.EOF {
					break
				}
				if err != nil {
					copyErr = err
					break
				}
				if hdr.Typeflag == tar.TypeFifo {
					if logf != nil {
						logf("warning: skipped fifo %s while unpacking backup %s", hdr.Name, id)
					}
					continue
				}
				outHdr := *hdr
				if len(outHdr.PAXRecords) == 0 && len(outHdr.Xattrs) == 0 {
					outHdr.Format = tar.FormatGNU
				} else {
					outHdr.Format = tar.FormatUnknown
				}
				if err := tarOut.WriteHeader(&outHdr); err != nil {
					copyErr = err
					break
				}
				if hdr.Size > 0 {
					if _, err := io.Copy(tarOut, tarIn); err != nil {
						copyErr = err
						break
					}
				}
			}
			if cerr := tarOut.Close(); copyErr == nil {
				copyErr = cerr
			}
		} else {
			_, copyErr = io.Copy(pw, tr)
		}
		if tr.err != nil {
			gz.Close()
			pw.CloseWithError(tr.err)
			pipeErr <- fmt.Errorf("gzip stream ended early: %w", tr.err)
			return
		}
		if copyErr != nil && !errors.Is(copyErr, io.ErrClosedPipe) {
			gz.Close()
			pw.CloseWithError(copyErr)
			pipeErr <- copyErr
			return
		}
		// Even if tar closed stdin after its EOF blocks, drain and validate
		// the rest of the gzip stream and its CRC32/ISIZE trailer.
		_, drainErr := io.Copy(io.Discard, tr)
		closeErr := gz.Close()
		if tr.err != nil {
			pw.CloseWithError(tr.err)
			pipeErr <- fmt.Errorf("gzip stream ended early: %w", tr.err)
			return
		}
		if drainErr != nil {
			pw.CloseWithError(drainErr)
			pipeErr <- fmt.Errorf("gzip stream ended early: %w", drainErr)
			return
		}
		if closeErr != nil {
			pw.CloseWithError(closeErr)
			pipeErr <- fmt.Errorf("gzip trailer: %w", closeErr)
			return
		}
		pw.Close()
		pipeErr <- nil
	}()

	stageErr := s.Docker.StageVolume(ctx, image, rv.Volume.Volume, dirName, pr, rv.Mtimes)
	pr.Close()
	gErr := <-pipeErr
	if stageErr != nil && looksLikeNoSpace(stageErr) {
		return stageErr
	}
	if gErr != nil {
		return gErr
	}
	if stageErr != nil {
		return stageErr
	}

	// Verify the unpacked files on disk match the archive fingerprint,
	// treating hard-link pairs order-independently so ext4 readdir order
	// cannot cause a false mismatch.
	vpr, vpw := io.Pipe()
	fpDone := make(chan error, 1)
	var got Fingerprint
	go func() {
		var err error
		got, err = readUnpackedFingerprint(vpr)
		io.Copy(io.Discard, vpr)
		fpDone <- err
	}()
	expErr := s.Docker.ExportStaged(ctx, image, rv.Volume.Volume, dirName, vpw)
	vpw.CloseWithError(expErr)
	fpErr := <-fpDone
	if expErr != nil {
		return fmt.Errorf("verify unpacked files: %w", expErr)
	}
	if fpErr != nil {
		return fmt.Errorf("verify unpacked files: %w", fpErr)
	}
	want := rv.UnpackedFingerprint
	if want == nil {
		want = rv.Fingerprint
	}
	if _, hasDot := want["."]; !hasDot {
		delete(got, ".")
	}
	if d := diff(want, got); len(d) > 0 {
		return fmt.Errorf("unpacked files do not match backup (%s)", d[0])
	}
	return nil
}

// SwapAll swaps every volume from live -> old and new -> live.
func (s *Store) SwapAll(ctx context.Context, m Manifest, image, dirName string, logf func(string, ...any)) error {
	for _, v := range m.Volumes {
		if err := s.Docker.SwapVolume(ctx, image, v.Volume, dirName); err != nil {
			return codes.Wrap(codes.RestoreFailed, fmt.Errorf("swap volume %s: %w", v.Volume, err))
		}
		logf("swapped %s (%s) from backup %s", v.Volume, v.Mount, m.ID)
	}
	return nil
}

// UndoAll reverses any completed or partial swaps across all volumes of in,
// putting the original live data back and removing dirName.
func (s *Store) UndoAll(ctx context.Context, in *layout.Install, image, dirName string, logf func(string, ...any)) error {
	var firstErr error
	for _, mount := range in.MountOrder() {
		vol := in.Volumes[mount]
		if err := s.Docker.UndoVolume(ctx, image, vol, dirName); err != nil {
			logf("undo restore on %s: %v", vol, err)
			if firstErr == nil {
				firstErr = fmt.Errorf("volume %s: %w", vol, err)
			}
		}
	}
	if firstErr != nil {
		return codes.Wrap(codes.RestoreFailed, firstErr)
	}
	return nil
}

// DiscardAll removes dirName from every volume of in (cleaning up unpacked
// staging dirs after failure or saved old data after commit).
func (s *Store) DiscardAll(ctx context.Context, in *layout.Install, image, dirName string, logf func(string, ...any)) error {
	var firstErr error
	for _, mount := range in.MountOrder() {
		vol := in.Volumes[mount]
		if err := s.Docker.DiscardRestore(ctx, image, vol, dirName); err != nil {
			logf("remove restore directory on %s: %v", vol, err)
			if firstErr == nil {
				firstErr = fmt.Errorf("volume %s: %w", vol, err)
			}
		}
	}
	return firstErr
}

func looksLikeNoSpace(err error) bool {
	if isNoSpace(err) || codes.Of(err) == codes.DiskFull {
		return true
	}
	return err != nil && strings.Contains(strings.ToLower(err.Error()), "no space left on device")
}

// Restore runs the full safe restore (check, stage, swap, discard) in one call.
// Engine paths call CheckRestore, StageAll, SwapAll and DiscardAll separately
// so state.json records each phase on disk before the next starts.
func (s *Store) Restore(ctx context.Context, id, image string, in *layout.Install, logf func(string, ...any)) error {
	plan, err := s.CheckRestore(ctx, id, image, in)
	if err != nil {
		return err
	}
	dirName := docker.NewRestoreDir()
	if err := s.StageAll(ctx, plan, image, dirName, logf); err != nil {
		return err
	}
	if err := s.SwapAll(ctx, plan.Manifest, image, dirName, logf); err != nil {
		_ = s.UndoAll(ctx, in, image, dirName, logf)
		return err
	}
	_ = s.DiscardAll(ctx, in, image, dirName, logf)
	return nil
}

// fingerprintFile holds, per mount point, a hash of every entry of the
// volume at backup time.
const fingerprintFile = "fingerprint.json"

// Fingerprint maps each path in a volume to a hash of its type, mode,
// owner, size, modification time, link target and content. Two fingerprints
// are equal exactly when a restore would change nothing.
type Fingerprint map[string]string

// ReadFingerprint hashes every entry of a tar stream, omitting temporary
// restore directories and special pipes/devices (which backups also leave out,
// so dataChanged does not treat pre-existing pipes or devices as changes).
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
		if specialKind(h.Typeflag) != "" {
			continue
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
		// Never count temporary restore staging directories in fingerprints.
		if name == docker.RestorePrefix || strings.HasPrefix(name, docker.RestorePrefix) {
			continue
		}
		fp[name] = hex.EncodeToString(sum.Sum(nil))
	}
}

// readUnpackedFingerprint hashes every entry of an unpacked staging directory's
// tar stream, treating hard-link targets and links identically as regular files
// with the same content and metadata regardless of directory traversal order.
func readUnpackedFingerprint(r io.Reader) (Fingerprint, error) {
	fp := Fingerprint{}
	regSums := map[string]string{}
	tr := tar.NewReader(r)
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return fp, nil
		}
		if err != nil {
			return nil, err
		}
		if specialKind(h.Typeflag) != "" {
			continue
		}
		name := strings.TrimPrefix(strings.TrimPrefix(h.Name, "./"), "/")
		name = strings.TrimSuffix(name, "/")
		if name == "" {
			name = "."
		}
		if name == docker.RestorePrefix || strings.HasPrefix(name, docker.RestorePrefix) {
			if _, err := io.Copy(io.Discard, tr); err != nil {
				return nil, err
			}
			continue
		}
		if h.Typeflag == tar.TypeReg || h.Typeflag == tar.TypeRegA {
			digest, _, err := hashRegEntry(h, tr)
			if err != nil {
				return nil, err
			}
			fp[name] = digest
			regSums[name] = digest
		} else if h.Typeflag == tar.TypeLink {
			target, _, terr := cleanTarPath(h.Linkname)
			if _, err := io.Copy(io.Discard, tr); err != nil {
				return nil, err
			}
			if terr == nil {
				if digest, ok := regSums[target]; ok {
					fp[name] = digest
					regSums[name] = digest
					continue
				}
			}
			sum := sha256.New()
			fmt.Fprintf(sum, "%c %o %d %d %d %d %q\n", h.Typeflag, h.Mode, h.Uid, h.Gid, h.Size, h.ModTime.Unix(), h.Linkname)
			fp[name] = hex.EncodeToString(sum.Sum(nil))
		} else {
			digest, _, err := hashTarEntry(h, tr)
			if err != nil {
				return nil, err
			}
			fp[name] = digest
		}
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

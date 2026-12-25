package setup

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// The seal step makes a built machine image safe to hand out: nothing in
// it identifies the build machine or lets anyone in. sealFiles does the
// part that is plain file work (testable on a directory tree), Seal adds
// the commands and then checks the result with CheckSealed.

// Mask is how systemd masks a unit: a symlink to /dev/null.
const devNull = "/dev/null"

// sshUnits stay masked in the image until the first boot finds a key or a
// password. cloud-init's network stage wants sshd.service, so disabling
// alone would still start it.
var sshUnits = []string{"ssh.service", "ssh.socket", "sshd.service"}

// DHCPFallback is the network configuration a machine without cloud-init
// starts with: DHCP on every Ethernet interface. cloud-init's own
// configuration (10-netplan-*) and a static one from the console
// (10-bulwark.network) sort first and win.
const DHCPFallback = `# Written by bulwark image seal: DHCP on every Ethernet interface, for
# machines that start without cloud-init. cloud-init's configuration and
# the first boot's static configuration (10-bulwark.network) come first.
[Match]
Type=ether
Name=en* eth*

[Network]
DHCP=yes
LinkLocalAddressing=ipv6

[DHCP]
UseMTU=true
`

// sealFiles does the file work of the seal below root.
func sealFiles(root string) error {
	j := func(p string) string { return filepath.Join(root, p) }
	var errs []error
	keep := func(err error) {
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			errs = append(errs, err)
		}
	}
	// SSH host keys: the first boot makes new ones.
	if m, err := filepath.Glob(j("etc/ssh/ssh_host_*")); err == nil {
		for _, f := range m {
			keep(os.Remove(f))
		}
	}
	// An empty machine-id makes systemd create one and treat the boot as
	// the first.
	keep(os.WriteFile(j("etc/machine-id"), nil, 0o444))
	keep(os.Remove(j("var/lib/dbus/machine-id")))
	keep(os.Remove(j("var/lib/systemd/random-seed")))
	keep(os.Remove(j("var/lib/systemd/credential.secret")))
	// Docker's engine id names the host.
	keep(os.Remove(j("var/lib/docker/engine-id")))
	// Lock every password, keep the hashes out.
	keep(lockShadow(j("etc/shadow")))
	keep(os.Remove(j("etc/sudoers.d/90-cloud-init-users")))
	// SSH off: no unit enables it, masks stop other units from pulling it in.
	sysd := j("etc/systemd/system")
	filepath.WalkDir(sysd, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		for _, u := range sshUnits {
			if d.Name() == u {
				keep(os.Remove(p))
			}
		}
		return nil
	})
	for _, u := range sshUnits {
		keep(os.MkdirAll(sysd, 0o755))
		keep(os.Symlink(devNull, filepath.Join(sysd, u)))
	}
	// cloud-init runs again on the first boot, with the VM's own data.
	for _, p := range []string{"var/lib/cloud/instance", "var/lib/cloud/instances", "var/lib/cloud/data", "var/lib/cloud/sem", "var/lib/cloud/seed", "run/cloud-init"} {
		keep(os.RemoveAll(j(p)))
	}
	keep(os.Remove(j("etc/netplan/50-cloud-init.yaml")))
	keep(os.MkdirAll(j("etc/systemd/network"), 0o755))
	keep(os.WriteFile(j("etc/systemd/network/80-bulwark-dhcp.network"), []byte(DHCPFallback), 0o644))
	keep(os.WriteFile(j("etc/hostname"), []byte("bulwark\n"), 0o644))
	// Home directories of build users and root's traces.
	for _, p := range []string{"root/.ssh", "root/.bash_history", "root/.lesshst", "root/.cache", "root/.wget-hsts"} {
		keep(os.RemoveAll(j(p)))
	}
	// apt lists and caches, logs, temporary files.
	keep(emptyDir(j("var/lib/apt/lists"), "lock", "partial", "auxfiles"))
	keep(emptyDir(j("var/cache/apt/archives"), "lock", "partial"))
	for _, p := range []string{"var/cache/apt/pkgcache.bin", "var/cache/apt/srcpkgcache.bin"} {
		keep(os.Remove(j(p)))
	}
	keep(clearLogs(j("var/log")))
	keep(emptyDir(j("tmp")))
	keep(emptyDir(j("var/tmp")))
	// The firewall is on from the first boot: nothing comes in until setup
	// opens 80 and 443 (and 22 once sshd is on).
	keep(setConfValue(j("etc/ufw/ufw.conf"), "ENABLED", "yes"))
	keep(setConfValue(j("etc/default/ufw"), "DEFAULT_INPUT_POLICY", `"DROP"`))
	// Nothing of an install: the first boot writes these.
	for _, n := range []string{"install.json", "setup.json", "dev.json", "firstboot.json", "webmail.env", "settings.json"} {
		keep(os.Remove(j("etc/bulwark/" + n)))
	}
	for _, n := range []string{"state.json", "firstboot.json", "firstboot.done", "history.json", "self-update.json"} {
		keep(os.Remove(j("var/lib/bulwark/" + n)))
	}
	return errors.Join(errs...)
}

// lockShadow prefixes every usable password hash with "!" and replaces
// empty passwords with "!*".
func lockShadow(path string) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	lines := strings.Split(string(b), "\n")
	for i, l := range lines {
		f := strings.Split(l, ":")
		if len(f) < 2 {
			continue
		}
		switch {
		case f[1] == "":
			f[1] = "!*"
		case !strings.HasPrefix(f[1], "!") && !strings.HasPrefix(f[1], "*"):
			f[1] = "!" + f[1]
		default:
			continue
		}
		lines[i] = strings.Join(f, ":")
	}
	fi, err := os.Stat(path)
	if err != nil {
		return err
	}
	return os.WriteFile(path, []byte(strings.Join(lines, "\n")), fi.Mode().Perm())
}

// emptyDir removes what dir holds except the names in keep.
func emptyDir(dir string, keep ...string) error {
	ents, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	var errs []error
	for _, e := range ents {
		skip := false
		for _, k := range keep {
			skip = skip || e.Name() == k
		}
		if !skip {
			if err := os.RemoveAll(filepath.Join(dir, e.Name())); err != nil {
				errs = append(errs, err)
			}
		}
	}
	return errors.Join(errs...)
}

// clearLogs empties the log files below dir (the files stay, with their
// owners, for the programs that write them), removes rotated ones and the
// journal.
func clearLogs(dir string) error {
	var errs []error
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if d.Name() == "journal" {
				errs = append(errs, emptyDir(p))
				return filepath.SkipDir
			}
			return nil
		}
		if !d.Type().IsRegular() {
			return nil
		}
		n := d.Name()
		if strings.HasSuffix(n, ".gz") || strings.HasSuffix(n, ".old") || rotated(n) {
			errs = append(errs, os.Remove(p))
			return nil
		}
		errs = append(errs, os.Truncate(p, 0))
		return nil
	})
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		errs = append(errs, err)
	}
	return errors.Join(errs...)
}

// rotated matches syslog.1, dpkg.log.2 and the like.
func rotated(n string) bool {
	i := strings.LastIndex(n, ".")
	if i < 0 {
		return false
	}
	_, err := strconv.Atoi(n[i+1:])
	return err == nil
}

// setConfValue sets KEY=value in a shell-style config file, adding the
// line when it is missing.
func setConfValue(path, key, value string) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	lines := strings.Split(strings.TrimRight(string(b), "\n"), "\n")
	found := false
	for i, l := range lines {
		if strings.HasPrefix(strings.TrimSpace(l), key+"=") {
			lines[i] = key + "=" + value
			found = true
		}
	}
	if !found {
		lines = append(lines, key+"="+value)
	}
	return os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o644)
}

// CheckSealed lists what makes the tree below root unfit to hand out. An
// empty list means sealed.
func CheckSealed(root string) []string {
	j := func(p string) string { return filepath.Join(root, p) }
	var bad []string
	add := func(format string, a ...any) { bad = append(bad, fmt.Sprintf(format, a...)) }
	exists := func(p string) bool { _, err := os.Lstat(j(p)); return err == nil }

	if m, _ := filepath.Glob(j("etc/ssh/ssh_host_*")); len(m) > 0 {
		add("SSH host keys are present (%d files)", len(m))
	}
	if b, err := os.ReadFile(j("etc/machine-id")); err != nil || len(strings.TrimSpace(string(b))) > 0 {
		add("/etc/machine-id is not empty")
	}
	for _, p := range []string{"var/lib/dbus/machine-id", "var/lib/systemd/random-seed", "var/lib/docker/engine-id", "etc/sudoers.d/90-cloud-init-users", "etc/netplan/50-cloud-init.yaml", "var/lib/cloud/instance", "var/lib/cloud/instances", "root/.ssh", "root/.bash_history"} {
		if exists(p) {
			add("/%s is present", p)
		}
	}
	for _, n := range []string{"install.json", "setup.json", "dev.json", "firstboot.json", "webmail.env"} {
		if exists("etc/bulwark/" + n) {
			add("/etc/bulwark/%s is present", n)
		}
	}
	if !exists("etc/bulwark/image.json") {
		add("/etc/bulwark/image.json is missing (the baked webmail)")
	}
	if b, err := os.ReadFile(j("etc/shadow")); err == nil {
		for _, l := range strings.Split(string(b), "\n") {
			f := strings.Split(l, ":")
			if len(f) >= 2 && f[0] != "" && (f[1] == "" || (!strings.HasPrefix(f[1], "!") && !strings.HasPrefix(f[1], "*"))) {
				add("%s has a usable password", f[0])
			}
		}
	} else {
		add("/etc/shadow can't be read: %v", err)
	}
	for _, u := range loginUsers(j("etc/passwd")) {
		add("user %s (uid %d) is left from the build", u.name, u.uid)
	}
	for _, u := range sshUnits {
		if t, err := os.Readlink(filepath.Join(j("etc/systemd/system"), u)); err != nil || t != devNull {
			add("%s is not masked", u)
		}
	}
	filepath.WalkDir(j("etc/systemd/system"), func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && strings.HasSuffix(filepath.Dir(p), ".wants") {
			for _, u := range sshUnits {
				if d.Name() == u {
					add("%s is enabled (%s)", u, p)
				}
			}
		}
		return nil
	})
	if !exists("etc/systemd/system/multi-user.target.wants/bulwark-firstboot.service") {
		add("bulwark-firstboot.service is not enabled")
	}
	if !exists("etc/systemd/network/80-bulwark-dhcp.network") {
		add("the DHCP fallback network file is missing")
	}
	if ents, err := os.ReadDir(j("var/lib/apt/lists")); err == nil {
		for _, e := range ents {
			if e.Name() != "lock" && e.Name() != "partial" && e.Name() != "auxfiles" {
				add("apt lists are left")
				break
			}
		}
	}
	if ents, err := os.ReadDir(j("var/log/journal")); err == nil && len(ents) > 0 {
		add("the journal is left")
	}
	filepath.WalkDir(j("var/log"), func(p string, d fs.DirEntry, err error) error {
		if err == nil && d.Type().IsRegular() {
			if fi, err := d.Info(); err == nil && fi.Size() > 0 {
				add("log %s is not empty", strings.TrimPrefix(p, root))
			}
		}
		return nil
	})
	if m, _ := filepath.Glob(j("boot/vmlinuz-*-cloud-amd64")); len(m) > 0 {
		add("the cloud kernel is left (%s); it has no e1000 for VirtualBox and VMware", filepath.Base(m[0]))
	}
	if v, _ := confValue(j("etc/ufw/ufw.conf"), "ENABLED"); v != "yes" {
		add("ufw is not enabled for the first boot")
	}
	return bad
}

type passwdUser struct {
	name string
	uid  int
	home string
}

// loginUsers lists the regular accounts (uid 1000 to 59999).
func loginUsers(passwd string) []passwdUser {
	f, err := os.Open(passwd)
	if err != nil {
		return nil
	}
	defer f.Close()
	var out []passwdUser
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		p := strings.Split(sc.Text(), ":")
		if len(p) < 7 {
			continue
		}
		uid, err := strconv.Atoi(p[2])
		if err == nil && uid >= 1000 && uid < 60000 {
			out = append(out, passwdUser{name: p[0], uid: uid, home: p[5]})
		}
	}
	return out
}

func confValue(path, key string) (string, bool) {
	b, err := os.ReadFile(path)
	if err != nil {
		return "", false
	}
	for _, l := range strings.Split(string(b), "\n") {
		if v, ok := strings.CutPrefix(strings.TrimSpace(l), key+"="); ok {
			return strings.Trim(v, `"`), true
		}
	}
	return "", false
}

// Seal runs on the build machine as the last step of the image build: it
// removes the build users, cleans cloud-init, apt and the logs, locks every
// account, masks SSH, then checks the result and trims the free space.
func Seal(ctx context.Context, s sys, w func(string, ...any)) error {
	for _, u := range loginUsers("/etc/passwd") {
		// The build's SSH session may still run as this user.
		if _, err := s.Run(ctx, "userdel", "--force", "--remove", u.name); err != nil {
			// userdel exits 12 when it could not remove the mail spool or home
			// of a logged-in user; the account itself is gone.
			if _, still := lookupUser(u.name); still {
				return fmt.Errorf("remove the build user %s: %w", u.name, err)
			}
		}
		os.RemoveAll(u.home)
		w("removed the build user %s", u.name)
	}
	if s.Has("cloud-init") {
		if _, err := s.Run(ctx, "cloud-init", "clean", "--logs", "--seed", "--configs", "all"); err != nil {
			return err
		}
		w("cleaned cloud-init's state")
	}
	s.Run(ctx, "apt-get", "clean")
	// journald writes to /run until the next boot, so /var/log/journal
	// stays empty after the clean-up below; on a slow (emulated) build it
	// otherwise starts a new file before the check.
	s.Run(ctx, "journalctl", "--rotate")
	s.Run(ctx, "journalctl", "--vacuum-time=1s")
	s.Run(ctx, "journalctl", "--relinquish-var")
	for _, u := range sshUnits {
		s.Run(ctx, "systemctl", "disable", u)
	}
	if err := sealFiles("/"); err != nil {
		return err
	}
	s.systemctl(ctx, "daemon-reload")
	if bad := CheckSealed("/"); len(bad) > 0 {
		return fmt.Errorf("the image is not sealed:\n  %s", strings.Join(bad, "\n  "))
	}
	w("sealed: no host keys, no machine-id, no passwords, SSH masked, cloud-init clean")
	// Discarded blocks drop out of the image; where discard does not reach
	// the disk, zeros compress away.
	if _, err := s.Run(ctx, "fstrim", "--all", "--verbose"); err != nil {
		w("fstrim: %v; filling the free space with zeros instead", err)
		s.Run(ctx, "sh", "-c", "dd if=/dev/zero of=/var/tmp/zero bs=4M status=none; rm -f /var/tmp/zero")
	}
	s.Run(ctx, "sync")
	return nil
}

func lookupUser(name string) (passwdUser, bool) {
	for _, u := range loginUsers("/etc/passwd") {
		if u.name == name {
			return u, true
		}
	}
	return passwdUser{}, false
}

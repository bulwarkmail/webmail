package setup

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/engine"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/settings"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/versionsrv"
)

// The first boot of a machine made from the Bulwark machine image
// (bulwark-firstboot.service) runs these steps in order. Each one is
// recorded when it finishes, so a reboot or a crash continues with the
// first one not done.
const (
	stepSystem  = "system"  // host keys, machine-id, disk, SSH when cloud-init set a login
	stepAnswers = "answers" // firstboot.json, cloud-init, the console
	stepUpdates = "updates" // OS security updates, a newer webmail
	stepSetup   = "setup"   // bulwark setup with the answers
)

var firstbootSteps = []string{stepSystem, stepAnswers, stepUpdates, stepSetup}

// Prompter is the console the first boot asks on.
type Prompter interface {
	io.Writer
	AskTimeout(ctx context.Context, question, def string, d time.Duration) (string, error)
	AskSecret(ctx context.Context, question string) (string, error)
	// Private shows text on the console; the journal gets instead.
	Private(text, instead string)
}

// firstboot is one run of `bulwark firstboot`.
type firstboot struct {
	env Env
	p   layout.Paths
	sys sys
	con Prompter
	// hasConsole: someone can answer on con.
	hasConsole bool
	st         *layout.FirstbootState
	answers    FirstbootAnswers
	baked      *layout.Baked
	sleep      func(context.Context, time.Duration) error
	// changed is configChanged's; readAnswers makes it when it is nil.
	changed func() bool

	// The steps, replaceable in tests.
	run map[string]func(context.Context) error
}

// FirstbootMain runs `bulwark firstboot`.
func FirstbootMain(env Env, args []string) int {
	if len(args) > 0 {
		fmt.Fprintln(env.Stderr, "Usage: bulwark firstboot\n\nThe first start of a Bulwark machine image; bulwark-firstboot.service runs it.")
		if args[0] == "-h" || args[0] == "--help" {
			return 0
		}
		return 2
	}
	if os.Geteuid() != 0 {
		fmt.Fprintln(env.Stderr, "bulwark firstboot: run as root")
		return 1
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	p := layout.Default
	con := OpenConsoles(ActiveConsoles(), env.Stdout)
	defer con.Close()
	changed := configChanged(p)
	con.Interrupt = changed
	st, err := p.LoadFirstbootState()
	if err != nil {
		fmt.Fprintf(con, "bulwark firstboot: %v; starting over\n", err)
	}
	baked, err := p.LoadBaked()
	if err != nil {
		fmt.Fprintf(con, "bulwark firstboot: %v\n", err)
	}
	// The boot waits for this unit, so systemd would print its "job is
	// running" spinner over the questions. SIGRTMIN+21 turns its status
	// output off.
	exec.Command("kill", "-s", "RTMIN+21", "1").Run()
	fb := &firstboot{env: env, p: p, con: con, hasConsole: con.Usable(), st: st, baked: baked, sleep: engine.RealClock{}.Sleep, changed: changed}
	if len(st.Answers) > 0 {
		json.Unmarshal(st.Answers, &fb.answers)
	}
	fb.run = map[string]func(context.Context) error{
		stepSystem: fb.system, stepAnswers: fb.getAnswers, stepUpdates: fb.updates, stepSetup: fb.setup,
	}
	if err := fb.Run(ctx); err != nil {
		fmt.Fprintf(con, "bulwark firstboot: %v\n", err)
		return 1
	}
	return 0
}

// configChanged reports, each time it is called, whether firstboot.json
// appeared or changed since the call before: an admin who logged in over
// SSH can answer that way while the console waits.
func configChanged(p layout.Paths) func() bool {
	stamp := func() string {
		fi, err := os.Stat(p.FirstbootFile())
		if err != nil {
			return ""
		}
		return fmt.Sprint(fi.ModTime().UnixNano(), fi.Size())
	}
	last := stamp()
	return func() bool {
		before := last
		last = stamp()
		return last != before
	}
}

func (fb *firstboot) printf(format string, a ...any) { fmt.Fprintf(fb.con, format, a...) }

func (fb *firstboot) save() error {
	b, _ := json.Marshal(fb.answers)
	fb.st.Answers = b
	return control.WriteJSON(fb.p.FirstbootStateFile(), fb.st, 0o600)
}

// Run runs the steps not done yet. A failed step is retried after the
// admin pressed Enter or a minute passed; it never gives up, since nothing
// may be served before it is through.
func (fb *firstboot) Run(ctx context.Context) error {
	if err := os.MkdirAll(filepath.Dir(fb.p.FirstbootStateFile()), 0o755); err != nil {
		return err
	}
	fb.printf("\nBulwark Webmail %s: first start of this machine\n\n", fb.env.Version)
	for _, name := range firstbootSteps {
		if _, done := fb.st.Done[name]; done {
			continue
		}
		for {
			err := fb.run[name](ctx)
			if err == nil {
				break
			}
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if errors.Is(err, errAgain) {
				continue
			}
			if err := fb.failed(ctx, name, err); err != nil {
				return err
			}
		}
		fb.st.Done[name] = time.Now().UTC()
		if err := fb.save(); err != nil {
			return err
		}
	}
	return fb.finish(ctx)
}

// errAgain repeats a step right away (new answers arrived).
var errAgain = errors.New("again")

// failed shows a failed step and waits before the retry. For setup's
// preflight it offers to change the answers or skip the DNS check.
func (fb *firstboot) failed(ctx context.Context, step string, err error) error {
	var se *StepError
	if errors.As(err, &se) {
		lines := strings.Split(se.Err.Error(), "\n")
		for _, l := range lines {
			fb.printf("FAIL  %s: %s\n", se.Step, l)
		}
	} else {
		fb.printf("FAIL  %s: %v\n", step, err)
	}
	if !fb.hasConsole {
		fb.printf("Trying again in a minute.\n")
		return fb.sleep(ctx, time.Minute)
	}
	if se == nil || se.Step != "preflight" {
		_, err := fb.con.AskTimeout(ctx, "Press Enter to try again (or wait a minute)", "", time.Minute)
		return ignoreInterrupt(err)
	}
	dns := strings.Contains(se.Err.Error(), "--skip-dns-check")
	q := "Type r to check again, e to change the answers"
	if dns {
		q += ", s to skip the DNS check"
	}
	v, err := fb.con.AskTimeout(ctx, q, "r", time.Minute)
	if err != nil {
		return ignoreInterrupt(err)
	}
	switch strings.ToLower(v) {
	case "e":
		m := Missing{Hostname: fb.answers.Proxy == layout.ProxyCaddy, JMAPURL: true}
		if err := fb.askAnswers(ctx, m); err != nil {
			return ignoreInterrupt(err)
		}
		return fb.save()
	case "s":
		if dns {
			fb.answers.SkipDNS = true
			return fb.save()
		}
	}
	return nil
}

func ignoreInterrupt(err error) error {
	if errors.Is(err, ErrInterrupted) {
		return nil
	}
	return err
}

// system: host keys, machine-id, the root disk, and sshd when cloud-init
// set a password or key.
func (fb *firstboot) system(ctx context.Context) error {
	if b, _ := os.ReadFile("/etc/machine-id"); len(strings.TrimSpace(string(b))) == 0 {
		if _, err := fb.sys.Run(ctx, "systemd-machine-id-setup"); err != nil {
			return err
		}
	}
	if m, _ := filepath.Glob("/etc/ssh/ssh_host_*_key"); len(m) == 0 {
		if _, err := fb.sys.Run(ctx, "ssh-keygen", "-A"); err != nil {
			return err
		}
		fb.printf("ok    new SSH host keys\n")
	}
	if msg, err := growRoot(ctx, fb.sys); err != nil {
		fb.printf("note  the root disk was not grown: %v\n", err)
	} else if msg != "" {
		fb.printf("ok    %s\n", msg)
	}
	if SSHAccess("/") && !sshOn(ctx, fb.sys) {
		if err := enableSSH(ctx, fb.sys); err != nil {
			return err
		}
		fb.printf("ok    SSH is on: cloud-init set a login\n")
	}
	return nil
}

// growRoot grows the root partition and its file system to the disk.
func growRoot(ctx context.Context, s sys) (string, error) {
	src, err := s.Run(ctx, "findmnt", "--noheadings", "--output", "SOURCE", "--target", "/")
	if err != nil {
		return "", err
	}
	part := strings.TrimSpace(src)
	name := filepath.Base(part)
	num, err := os.ReadFile("/sys/class/block/" + name + "/partition")
	if err != nil {
		return "", fmt.Errorf("%s is not a partition", part)
	}
	disk, err := filepath.EvalSymlinks("/sys/class/block/" + name + "/..")
	if err != nil {
		return "", err
	}
	out, err := s.Run(ctx, "growpart", "/dev/"+filepath.Base(disk), strings.TrimSpace(string(num)))
	if err != nil && !strings.Contains(out, "NOCHANGE") {
		return "", err
	}
	if _, err := s.Run(ctx, "resize2fs", part); err != nil {
		return "", err
	}
	if strings.Contains(out, "CHANGED") {
		return "grew the root disk to the full size", nil
	}
	return "", nil
}

func sshOn(ctx context.Context, s sys) bool {
	out, _ := s.Run(ctx, "systemctl", "is-enabled", "ssh.service")
	return strings.TrimSpace(out) == "enabled"
}

// enableSSH unmasks and starts sshd. setup opens its port afterwards.
func enableSSH(ctx context.Context, s sys) error {
	if _, err := s.Run(ctx, "systemctl", "unmask", "ssh.service", "ssh.socket", "sshd.service"); err != nil {
		return err
	}
	_, err := s.Run(ctx, "systemctl", "enable", "--now", "ssh.service")
	return err
}

// getAnswers takes firstboot.json and cloud-init's answers and asks the
// console for the rest.
func (fb *firstboot) getAnswers(ctx context.Context) error {
	err := fb.readAnswers(ctx)
	if errors.Is(err, ErrInterrupted) {
		fb.printf("\n%s changed; reading it.\n", fb.p.FirstbootFile())
		return errAgain
	}
	return err
}

func (fb *firstboot) readAnswers(ctx context.Context) error {
	if fb.changed == nil {
		fb.changed = configChanged(fb.p)
	}
	fb.changed() // only what changes after this read is news
	var cfg *FirstbootConfig
	if b, err := layout.ReadRootFile(fb.p.FirstbootFile(), 64<<10); err == nil {
		c, err := ParseFirstbootConfig(b)
		if err != nil {
			fb.printf("FAIL  %v\n", err)
			fb.printf("      Fix %s (the first boot reads it again) or answer here.\n", fb.p.FirstbootFile())
		} else {
			cfg = &c
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		fb.printf("FAIL  %s: %v\n", fb.p.FirstbootFile(), err)
	}
	ci := ReadCloudInit("/")
	a, m := MergeAnswers(cfg, ci)
	fb.answers = a
	if !m.Any() {
		fb.printf("ok    answers from %s\n", a.Source)
		return nil
	}
	if !fb.hasConsole {
		fb.printf("Waiting for %s (no console to ask on).\n", fb.p.FirstbootFile())
		for !fb.changed() {
			if err := fb.sleep(ctx, 5*time.Second); err != nil {
				return err
			}
		}
		return errAgain
	}
	fb.printf("This machine needs a few answers before it serves the webmail.\n")
	fb.printf("cloud-init can give them instead: https://bulwarkmail.org/docs\n\n")
	if err := fb.askAnswers(ctx, m); err != nil {
		return err
	}
	if !ci.Active && fb.answers.Hostname != "" {
		setHostname(ctx, fb.sys, fb.answers.Hostname)
	}
	if !sshOn(ctx, fb.sys) {
		return fb.askSSH(ctx)
	}
	return nil
}

func (fb *firstboot) askAnswers(ctx context.Context, m Missing) error {
	d := dialog{
		con:      fb.con,
		ifaces:   etherInterfaces,
		applyNet: func(n *StaticNet) error { return applyStaticNet(ctx, fb.sys, n) },
		checkJMAP: func(u string) error {
			return CheckJMAP(ctx, &http.Client{Timeout: 20 * time.Second}, u)
		},
	}
	return d.ask(ctx, &fb.answers, m)
}

// dialog is the console's questions, testable with a scripted Prompter.
type dialog struct {
	con       Prompter
	ifaces    func() []string
	applyNet  func(*StaticNet) error
	checkJMAP func(url string) error
	// tries bounds every question (0: no bound); tests set it.
	tries int
}

func (d *dialog) loop(f func() (bool, error)) error {
	for i := 0; d.tries == 0 || i < d.tries; i++ {
		ok, err := f()
		if err != nil || ok {
			return err
		}
	}
	return errors.New("no valid answer")
}

func (d *dialog) say(format string, a ...any) { fmt.Fprintf(d.con, format, a...) }

// ask asks for what m says is missing, with the current answers as
// defaults.
func (d *dialog) ask(ctx context.Context, a *FirstbootAnswers, m Missing) error {
	if m.Hostname {
		err := d.loop(func() (bool, error) {
			v, err := d.con.AskTimeout(ctx, "Hostname for the webmail (like webmail.example.com)", a.Hostname, 0)
			if err != nil {
				return false, err
			}
			v = strings.TrimSuffix(strings.ToLower(strings.TrimSpace(v)), ".")
			if err := CheckHostname(v); err != nil {
				d.say("%v\n", err)
				return false, nil
			}
			a.Hostname = v
			return true, nil
		})
		if err != nil {
			return err
		}
	}
	if m.Network {
		if err := d.askNetwork(ctx, a); err != nil {
			return err
		}
	}
	if m.JMAPURL {
		d.say("With another mail server than Stalwart (Dovecot, mailcow, a hosting provider), answer imap.\n")
		err := d.loop(func() (bool, error) {
			v, err := d.con.AskTimeout(ctx, "Your mail server's JMAP URL (like https://mail.example.com)", a.JMAPURL, 0)
			if err != nil {
				return false, err
			}
			if strings.EqualFold(strings.TrimSpace(v), "imap") {
				a.MailServer, a.JMAPURL = MailServerOther, ""
				return true, nil
			}
			u, err := NormalizeJMAPURL(v)
			if err != nil {
				d.say("%v\n", err)
				return false, nil
			}
			a.MailServer = ""
			if err := d.checkJMAP(u); err != nil {
				d.say("%v\n", err)
				a.JMAPURL = u
				return false, nil
			}
			a.JMAPURL = u
			return true, nil
		})
		if err != nil {
			return err
		}
	}
	return nil
}

func (d *dialog) askNetwork(ctx context.Context, a *FirstbootAnswers) error {
	return d.loop(func() (bool, error) {
		v, err := d.con.AskTimeout(ctx, "Network: dhcp or static", "dhcp", 0)
		if err != nil {
			return false, err
		}
		switch strings.ToLower(v) {
		case "dhcp", "d":
			a.Network = nil
			return true, nil
		case "static", "s":
		default:
			d.say("Type dhcp or static.\n")
			return false, nil
		}
		ifs := d.ifaces()
		if len(ifs) == 0 {
			d.say("This machine has no Ethernet interface.\n")
			return false, nil
		}
		iface := ifs[0]
		if len(ifs) > 1 {
			iface, err = d.con.AskTimeout(ctx, "Interface ("+strings.Join(ifs, ", ")+")", ifs[0], 0)
			if err != nil {
				return false, err
			}
		}
		addr, err := d.con.AskTimeout(ctx, "Address with prefix length (like 192.0.2.10/24)", "", 0)
		if err != nil {
			return false, err
		}
		gw, err := d.con.AskTimeout(ctx, "Gateway (like 192.0.2.1)", "", 0)
		if err != nil {
			return false, err
		}
		dns, err := d.con.AskTimeout(ctx, "DNS servers, separated by spaces (like 192.0.2.53)", "", 0)
		if err != nil {
			return false, err
		}
		n, err := ParseStaticNet(iface, addr, gw, dns)
		if err != nil {
			d.say("%v\n", err)
			return false, nil
		}
		if err := d.applyNet(n); err != nil {
			d.say("Could not set the address: %v\n", err)
			return false, nil
		}
		a.Network = n
		d.say("ok    %s has %s, gateway %s\n", n.Interface, n.Address, n.Gateway)
		return true, nil
	})
}

// askSSH offers to turn on SSH with a password or a key for the user
// admin. Skipping leaves sshd off and port 22 closed.
func (fb *firstboot) askSSH(ctx context.Context) error {
	fb.printf("\nSSH is off. It stays off unless you set a password or a key for the user admin.\n")
	for {
		v, err := fb.con.AskTimeout(ctx, "Type p for a password, k to paste an SSH key, Enter to skip", "", 0)
		if err != nil {
			return err
		}
		switch strings.ToLower(v) {
		case "":
			fb.printf("ok    SSH stays off\n")
			return nil
		case "p":
			pw, err := fb.con.AskSecret(ctx, "Password for admin (at least 10 characters)")
			if err != nil {
				return err
			}
			if len(pw) < 10 {
				fb.printf("That password is too short.\n")
				continue
			}
			again, err := fb.con.AskSecret(ctx, "The same password again")
			if err != nil {
				return err
			}
			if again != pw {
				fb.printf("The passwords differ.\n")
				continue
			}
			if err := adminLogin(ctx, fb.sys, pw, ""); err != nil {
				return err
			}
		case "k":
			key, err := fb.con.AskTimeout(ctx, "Public key (one line, like ssh-ed25519 AAAA... you@laptop)", "", 0)
			if err != nil {
				return err
			}
			if err := checkPublicKey(ctx, fb.sys, key); err != nil {
				fb.printf("%v\n", err)
				continue
			}
			if err := adminLogin(ctx, fb.sys, "", key); err != nil {
				return err
			}
		default:
			continue
		}
		if err := enableSSH(ctx, fb.sys); err != nil {
			return err
		}
		fb.printf("ok    SSH is on: ssh admin@<this machine>, admin may use sudo\n")
		return nil
	}
}

// checkPublicKey lets ssh-keygen read the key.
func checkPublicKey(ctx context.Context, s sys, key string) error {
	key = strings.TrimSpace(key)
	if key == "" || strings.ContainsAny(key, "\n\r") || strings.Contains(key, "PRIVATE KEY") {
		return errors.New("that is not one public key line")
	}
	if _, err := s.run(ctx, strings.NewReader(key+"\n"), nil, "ssh-keygen", "-l", "-f", "/dev/stdin"); err != nil {
		return errors.New("ssh-keygen does not read that as a public key")
	}
	return nil
}

// adminLogin creates the user admin (in the sudo group) with a password
// or an authorized key.
func adminLogin(ctx context.Context, s sys, password, key string) error {
	if _, err := s.Run(ctx, "id", "admin"); err != nil {
		if _, err := s.Run(ctx, "useradd", "--create-home", "--shell", "/bin/bash", "--groups", "sudo", "admin"); err != nil {
			return err
		}
	}
	if password != "" {
		if _, err := s.run(ctx, strings.NewReader("admin:"+password+"\n"), nil, "chpasswd"); err != nil {
			return errors.New("chpasswd failed")
		}
		// cloud-init's sshd configuration turns passwords off; this one
		// sorts first and wins.
		if err := os.WriteFile("/etc/ssh/sshd_config.d/10-bulwark-password.conf", []byte("# Written by bulwark firstboot: the console set a password for admin.\nPasswordAuthentication yes\n"), 0o644); err != nil {
			return err
		}
	}
	if key != "" {
		dir := "/home/admin/.ssh"
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return err
		}
		if err := os.WriteFile(dir+"/authorized_keys", []byte(strings.TrimSpace(key)+"\n"), 0o600); err != nil {
			return err
		}
		s.Run(ctx, "chown", "-R", "admin:admin", dir)
	}
	return nil
}

// etherInterfaces lists the machine's Ethernet interfaces.
func etherInterfaces() []string {
	ents, _ := os.ReadDir("/sys/class/net")
	var out []string
	for _, e := range ents {
		n := e.Name()
		if strings.HasPrefix(n, "en") || strings.HasPrefix(n, "eth") {
			out = append(out, n)
		}
	}
	return out
}

// applyStaticNet writes the networkd file and applies it now.
func applyStaticNet(ctx context.Context, s sys, n *StaticNet) error {
	if err := os.MkdirAll(filepath.Dir(StaticNetFile), 0o755); err != nil {
		return err
	}
	if err := control.WriteFileAtomic(StaticNetFile, []byte(n.NetworkdFile()), 0o644); err != nil {
		return err
	}
	if _, err := s.Run(ctx, "networkctl", "reload"); err != nil {
		return err
	}
	_, err := s.Run(ctx, "networkctl", "reconfigure", n.Interface)
	return err
}

func setHostname(ctx context.Context, s sys, fqdn string) {
	short, _, _ := strings.Cut(fqdn, ".")
	s.Run(ctx, "hostnamectl", "set-hostname", short)
	b, err := os.ReadFile("/etc/hosts")
	if err != nil {
		return
	}
	var lines []string
	for _, l := range strings.Split(strings.TrimRight(string(b), "\n"), "\n") {
		if !strings.HasPrefix(l, "127.0.1.1") {
			lines = append(lines, l)
		}
	}
	lines = append(lines, "127.0.1.1\t"+fqdn+" "+short)
	os.WriteFile("/etc/hosts", []byte(strings.Join(lines, "\n")+"\n"), 0o644)
}

// updates installs the OS security updates and finds the webmail version
// to install: a newer release than the image's when there is one. Without
// the internet it retries until UpdateWait has passed since the first try
// and then goes on with the image as it is, noting why.
func (fb *firstboot) updates(ctx context.Context) error {
	if fb.st.UpdatesSince == nil {
		t := time.Now().UTC()
		fb.st.UpdatesSince = &t
		fb.save()
	}
	wait := time.Duration(fb.answers.UpdateWait) * time.Second
	deadline := fb.st.UpdatesSince.Add(wait)
	var notes []string
	online := false
	for {
		_, err := fb.sys.run(ctx, nil, []string{"DEBIAN_FRONTEND=noninteractive"}, "apt-get", "-q", "-o", "DPkg::Lock::Timeout=600", "update")
		if err == nil {
			online = true
			break
		}
		if !time.Now().Before(deadline) {
			notes = append(notes, fmt.Sprintf("no internet within %s of the first start: OS updates were not installed and the webmail was not checked for a newer release", wait.Round(time.Second)))
			break
		}
		fb.printf("note  no internet yet (%s); trying again in 15 seconds. At %s the webmail starts without updates.\n",
			firstLine(err.Error()), deadline.Local().Format("15:04"))
		if err := fb.sleep(ctx, 15*time.Second); err != nil {
			return err
		}
	}
	if online {
		fb.printf("      installing OS security updates (takes a few minutes)\n")
		if _, err := fb.sys.run(ctx, nil, []string{"DEBIAN_FRONTEND=noninteractive"}, "unattended-upgrade"); err != nil {
			notes = append(notes, "the OS security updates failed: "+firstLine(err.Error()))
		} else {
			fb.st.OSUpdated = true
			fb.printf("ok    OS security updates installed\n")
		}
	}
	fb.st.Version = fb.chooseVersion(ctx, online, &notes)
	fb.st.Note = strings.Join(notes, "; ")
	if fb.st.Note != "" {
		fb.printf("note  %s\n", fb.st.Note)
	}
	if online {
		if _, err := os.Stat("/var/run/reboot-required"); err == nil {
			// The new kernel or libraries run before anything is served. The
			// next start goes on with setup.
			fb.st.Done[stepUpdates] = time.Now().UTC()
			fb.save()
			fb.printf("      rebooting to finish the updates; setup continues after the restart\n")
			fb.sys.systemctl(ctx, "reboot")
			<-ctx.Done()
			return ctx.Err()
		}
	}
	return nil
}

func firstLine(s string) string {
	s, _, _ = strings.Cut(strings.TrimSpace(s), "\n")
	return s
}

// chooseVersion picks the webmail setup installs: the answers' version,
// a newer release from the version server, or the image's.
func (fb *firstboot) chooseVersion(ctx context.Context, online bool, notes *[]string) string {
	base := fb.env.Version
	if fb.baked != nil {
		base = fb.baked.Version
	}
	if fb.answers.Version != "" {
		return fb.answers.Version
	}
	if !online {
		return base
	}
	cfg, err := fb.p.LoadConfig()
	if err != nil {
		*notes = append(*notes, "webmail "+base+" was not checked for a newer release: "+err.Error())
		return base
	}
	vs := &versionsrv.Client{Base: cfg.VersionServer, HTTP: versionsrv.NewHTTPClient(), UA: "bulwark-firstboot/" + fb.env.Version}
	var resp *versionsrv.Response
	for i := 0; i < 3; i++ {
		resp, err = vs.Fetch(ctx, settings.ChannelStable, base, "")
		if err == nil {
			break
		}
		if fb.sleep(ctx, 10*time.Second) != nil {
			break
		}
	}
	if err != nil {
		*notes = append(*notes, fmt.Sprintf("the version server did not answer (%s): webmail %s from the image was not checked for a newer release", firstLine(err.Error()), base))
		return base
	}
	fb.st.WebmailChecked = true
	if pick := versionsrv.Now(resp, versionsrv.Installed{Version: base, Skipped: map[string]bool{}}); pick != nil {
		fb.printf("ok    webmail %s is newer than the image's %s and installs instead\n", pick.Version, base)
		return pick.Version
	}
	fb.printf("ok    webmail %s from the image is the newest release\n", base)
	return base
}

// setupOptions turns the answers into setup's options.
func (fb *firstboot) setupOptions(ctx context.Context) Options {
	a := fb.answers
	o := Options{Set: map[string]bool{}, Yes: true, Baked: fb.baked, SSHOff: !sshOn(ctx, fb.sys)}
	set := func(flag string) { o.Set[flag] = true }
	if a.Hostname != "" {
		o.Hostname = a.Hostname
		set("--hostname")
	}
	if a.MailServer == MailServerOther {
		o.MailServer = MailServerOther
		set("--mail-server")
	} else {
		o.JMAPURL = a.JMAPURL
		set("--jmap-url")
	}
	if a.Proxy == layout.ProxyLocal {
		o.NoCaddy = true
		set("--no-caddy")
	}
	if len(a.TrustedProxies) > 0 {
		o.TrustedProxies = a.TrustedProxies
		set("--trusted-proxy")
	}
	if a.Email != "" {
		o.Email = a.Email
		set("--email")
	}
	if a.Channel != "" {
		o.Channel = a.Channel
		set("--channel")
	}
	if a.SkipDNS {
		o.SkipDNS = true
		set("--skip-dns-check")
	}
	if fb.st.Version != "" && fb.st.Version != fb.env.Version {
		o.Version = fb.st.Version
		set("--version")
	}
	return o
}

// setup runs bulwark setup with the answers.
func (fb *firstboot) setup(ctx context.Context) error {
	o := fb.setupOptions(ctx)
	if !o.NoCaddy && !o.SkipDNS {
		// Behind NAT the DNS check serves a token on port 80 and fetches it
		// through the hostname; the updates are in, so the port may open.
		fb.sys.Run(ctx, "ufw", "allow", "80/tcp")
	}
	fb.printf("\n      installing the webmail\n")
	res, err := Run(ctx, fb.env, o, fb.con)
	if err != nil {
		return err
	}
	fb.printf("\nBulwark Webmail %s runs at %s\n", res.Version, res.URL)
	if res.SetupLink != "" {
		fb.showSetupLink(res.SetupLink)
	}
	return nil
}

func (fb *firstboot) showSetupLink(link string) {
	fb.printf("\nFinish the setup in your browser (the link works for one hour):\n\n")
	fb.con.Private("  "+link+"\n\n", "  (the link is on the console; `sudo bulwark setup` prints it too)\n\n")
}

// finish writes the console banner and turns the first boot off.
func (fb *firstboot) finish(ctx context.Context) error {
	now := time.Now().UTC()
	fb.st.FinishedAt = &now
	if err := fb.save(); err != nil {
		return err
	}
	if err := os.WriteFile(fb.p.FirstbootDoneFile(), []byte(now.Format(time.RFC3339)+"\n"), 0o644); err != nil {
		return err
	}
	if fb.p.Root == "/" {
		if err := WriteIssue(ctx, fb.p, 30*time.Second); err != nil {
			fb.printf("note  the console banner: %v\n", err)
		}
		fb.sys.systemctl(ctx, "disable", "bulwark-firstboot.service")
		// The banner service keeps the address above the login prompt after
		// every start; the timer refreshes the setup link.
		fb.sys.systemctl(ctx, "start", "--no-block", "bulwark-issue.timer")
	}
	if fb.st.Note != "" {
		fb.printf("note  %s. `sudo bulwark status` shows this until the agent's first successful check.\n", fb.st.Note)
	}
	fb.printf("The address stays above the login prompt.\n\n")
	return nil
}

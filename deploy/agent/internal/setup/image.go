package setup

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/agent"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/semver"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/units"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/verify"
)

const ImageUsage = `Usage: bulwark image <prepare|seal> [flags]

Builds a Bulwark machine image; the image build runs these on a fresh
Debian cloud image, never on a machine in use.

  prepare [--version X]  installs Docker, Caddy, unattended-upgrades, ufw,
                         the QEMU guest agent, the agent's units and the
                         first boot, and pulls webmail X (default: this
                         binary's version) by digest after verifying it
  seal [--poweroff]      removes the build users, host keys, machine-id,
                         cloud-init state, apt lists and logs, locks every
                         account, masks SSH and trims the free space
`

// SealedMark is what a successful `bulwark image seal --poweroff` writes
// to the console last.
const SealedMark = "bulwark image seal: sealed"

// CloudInitDefaultUser makes admin cloud-init's default user.
const CloudInitDefaultUser = `# Written by bulwark image prepare: the user a cloud's SSH keys go to is
# admin, as on the console. It has no password; SSH starts only once it
# has a key.
system_info:
  default_user:
    name: admin
    lock_passwd: true
    gecos: Bulwark admin
    groups: [adm, sudo, systemd-journal]
    sudo: ["ALL=(ALL) NOPASSWD:ALL"]
    shell: /bin/bash
`

// CloudInitDefaultUserFile is where CloudInitDefaultUser goes.
const CloudInitDefaultUserFile = "/etc/cloud/cloud.cfg.d/90-bulwark.cfg"

// ConsoleLogLevel keeps kernel messages below error level, such as
// Docker's bridge lines and systemd's notices, off the console, so the
// first boot dialog and the address banner above the login prompt stay
// readable. systemd-sysctl applies it before the dialog starts; the
// journal still has every message.
const ConsoleLogLevel = `# Written by bulwark image prepare: only errors and worse reach the
# console, so the first boot dialog stays readable. dmesg and the journal
# keep everything.
kernel.printk = 4 4 1 4
`

// ConsoleLogLevelFile is where ConsoleLogLevel goes.
const ConsoleLogLevelFile = "/etc/sysctl.d/90-bulwark-console.conf"

// SSHGeneratorMask turns off systemd-ssh-generator, which offers sshd on
// AF_VSOCK. The image's sshd listens on the network only, and on a VM
// without a vsock device the generator prints an error on the console at
// every daemon-reload, also in the middle of the first boot dialog.
const SSHGeneratorMask = "/etc/systemd/system-generators/systemd-ssh-generator"

// imagePackages are what a machine image has on top of setup's packages.
// The guest tools of the three hypervisor families each start only on their
// own hypervisor; they report the address and take the shutdown request.
var imagePackages = []string{"qemu-guest-agent", "open-vm-tools", "cloud-guest-utils", "cloud-initramfs-growroot", "openssh-server", "ufw", "curl"}

// hypervPackage is Hyper-V's guest tools; the VHDX is amd64 only.
const hypervPackage = "hyperv-daemons"

// ImageMain runs `bulwark image`.
func ImageMain(env Env, args []string) int {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" {
		fmt.Fprint(env.Stdout, ImageUsage)
		if len(args) == 0 {
			return 2
		}
		return 0
	}
	o := &out{w: env.Stdout}
	ctx := context.Background()
	if os.Geteuid() != 0 {
		fmt.Fprintln(env.Stderr, "bulwark image: run as root, on the image build machine")
		return 1
	}
	var err error
	switch args[0] {
	case "prepare":
		version := env.Version
		rest := args[1:]
		for i := 0; i < len(rest); i++ {
			switch {
			case rest[i] == "--version" && i+1 < len(rest):
				version = rest[i+1]
				i++
			case strings.HasPrefix(rest[i], "--version="):
				version = strings.TrimPrefix(rest[i], "--version=")
			default:
				return usage(env, false, UsageError{fmt.Sprintf("image prepare does not take %q", rest[i])})
			}
		}
		err = prepareImage(ctx, env, o, version)
	case "seal":
		poweroff := false
		for _, a := range args[1:] {
			if a != "--poweroff" {
				return usage(env, false, UsageError{fmt.Sprintf("image seal does not take %q", a)})
			}
			poweroff = true
		}
		var s sys
		err = Seal(ctx, s, o.ok)
		if poweroff {
			// The build's SSH session ends here and the build tool only waits
			// for the machine to stop, so the verdict goes to the serial
			// console, where build.sh looks for it.
			verdict := SealedMark
			if err != nil {
				verdict = "bulwark image seal: FAILED: " + firstLine(err.Error())
			}
			if c, cerr := os.OpenFile("/dev/console", os.O_WRONLY|syscall.O_NOCTTY, 0); cerr == nil {
				fmt.Fprintf(c, "\n%s\n", verdict)
				c.Close()
			}
			s.systemctl(ctx, "poweroff", "--no-block")
		}
	default:
		return usage(env, false, UsageError{fmt.Sprintf("unknown image command %q", args[0])})
	}
	if err != nil {
		return report(env, false, nil, err)
	}
	return 0
}

// prepareImage installs everything that does not depend on the hostname or
// the JMAP server.
func prepareImage(ctx context.Context, env Env, o *out, version string) error {
	if !semver.Valid(version) || strings.Contains(version, "-dev") {
		return fail("webmail version", fmt.Errorf("%q is not a release version", version), "Pass --version 1.24.0.")
	}
	r := &run{env: env, o: o, p: layout.Default, opts: Options{Set: map[string]bool{}}, noAsk: true}
	if err := r.checkHost(ctx); err != nil {
		return err
	}
	if _, err := r.sys.Run(ctx, "docker", "version", "--format", "{{.Server.Version}}"); err == nil {
		r.dockerOK = true
	}
	if err := agent.EnsureDirs(r.p); err != nil {
		return fail("create the host layout", err, "")
	}
	if err := r.installPackages(ctx); err != nil {
		return err
	}
	var missing []string
	want := imagePackages
	if runtime.GOARCH == "amd64" {
		want = append(append([]string{}, want...), hypervPackage)
	}
	for _, p := range want {
		if !r.sys.dpkgInstalled(ctx, p) {
			missing = append(missing, p)
		}
	}
	if len(missing) > 0 {
		if err := r.sys.apt(ctx, append([]string{"install", "--no-install-recommends"}, missing...)...); err != nil {
			return fail("install packages", err, "")
		}
		o.ok("installed %s", strings.Join(missing, " "))
	}
	if runtime.GOARCH == "amd64" {
		if err := genericKernel(ctx, r); err != nil {
			return err
		}
	}
	// Caddy's package starts it with its example site on port 80; setup
	// starts it again on the first boot with Bulwark's Caddyfile.
	r.sys.systemctl(ctx, "disable", "--now", "caddy")
	if b, err := os.ReadFile(r.p.Caddyfile()); err == nil && ClassifyCaddyfile(b) == CaddyfileStock {
		os.Remove(r.p.Caddyfile())
	}
	o.ok("Caddy stays off until the first boot")
	// cloud-init's default user is admin, as on the console and on Proxmox:
	// it gets the keys a cloud passes, and no password.
	if _, err := WriteIfChanged(CloudInitDefaultUserFile, []byte(CloudInitDefaultUser), 0o644); err != nil {
		return fail("configure cloud-init", err, "")
	}
	if _, err := WriteIfChanged(ConsoleLogLevelFile, []byte(ConsoleLogLevel), 0o644); err != nil {
		return fail("quiet the console", err, "")
	}
	r.sys.Run(ctx, "sysctl", "-q", "-p", ConsoleLogLevelFile)
	if err := os.MkdirAll(filepath.Dir(SSHGeneratorMask), 0o755); err != nil {
		return fail("quiet the console", err, "")
	}
	if t, err := os.Readlink(SSHGeneratorMask); err != nil || t != "/dev/null" {
		os.Remove(SSHGeneratorMask)
		if err := os.Symlink("/dev/null", SSHGeneratorMask); err != nil {
			return fail("quiet the console", err, "")
		}
	}
	o.ok("kernel messages below error level stay off the console")
	if err := agent.ApplyOSUpdates(r.p, true); err != nil {
		return fail("turn on OS security updates", err, "")
	}
	if err := r.installBinary(ctx); err != nil {
		return err
	}
	for _, n := range append(units.Names(), units.ImageNames()...) {
		b, err := units.Content(n)
		if err != nil {
			return fail("install the units", err, "")
		}
		if _, err := WriteIfChanged(filepath.Join(r.p.SystemdDir(), n), b, 0o644); err != nil {
			return fail("install the units", err, "")
		}
	}
	r.sys.systemctl(ctx, "daemon-reload")
	// The agent starts once setup wrote install.json on the first boot.
	for _, u := range []string{"bulwark-firstboot.service", "bulwark-issue.service", "bulwark-issue.timer"} {
		if err := r.sys.systemctl(ctx, "enable", u); err != nil {
			return fail("install the units", err, "")
		}
	}
	o.ok("installed the first boot and the agent's units")
	b, err := bakeWebmail(ctx, r, version)
	if err != nil {
		return err
	}
	o.ok("webmail %s is in the image as %s (build provenance verified)", b.Version, b.Ref())
	return nil
}

// genericKernel gives the amd64 image Debian's generic kernel instead of
// the cloud one, which lacks e1000 and other drivers VirtualBox and VMware
// use. The cloud kernel goes at once, also while it runs (debconf is told
// not to abort that); the build reboots into the generic one before the
// seal.
func genericKernel(ctx context.Context, r *run) error {
	if !r.sys.dpkgInstalled(ctx, "linux-image-amd64") {
		if err := r.sys.apt(ctx, "install", "--no-install-recommends", "linux-image-amd64"); err != nil {
			return fail("install the generic kernel", err, "")
		}
	}
	out, _ := r.sys.Run(ctx, "dpkg-query", "-W", "-f", "${Package} ${Status}\n", "linux-image-*cloud*")
	var cloud []string
	for _, l := range strings.Split(out, "\n") {
		if f := strings.Fields(l); len(f) > 1 && strings.HasSuffix(l, " installed") {
			cloud = append(cloud, f[0])
		}
	}
	if len(cloud) > 0 {
		if _, err := r.sys.run(ctx, strings.NewReader("linux-base linux-base/removing-running-kernel boolean false\n"), nil, "debconf-set-selections"); err != nil {
			return fail("remove the cloud kernel", err, "")
		}
		if err := r.sys.apt(ctx, append([]string{"purge"}, cloud...)...); err != nil {
			return fail("remove the cloud kernel", err, "")
		}
		r.o.ok("replaced the cloud kernel (%s) with Debian's generic kernel", strings.Join(cloud, " "))
	}
	running, _ := r.sys.Run(ctx, "uname", "-r")
	if strings.Contains(running, "-cloud-") {
		r.o.note("still running the cloud kernel; the generic kernel starts after a reboot")
	} else {
		r.o.ok("runs Debian's generic kernel %s", strings.TrimSpace(running))
	}
	return nil
}

// bakeWebmail pulls the release's webmail image by digest after checking
// its build provenance, and records it in image.json.
func bakeWebmail(ctx context.Context, r *run, version string) (*layout.Baked, error) {
	cfg, err := r.p.LoadConfig()
	if err != nil {
		return nil, fail("bake the webmail", err, "")
	}
	v := &verify.Verifier{TUFCache: r.p.TUFCacheDir()}
	tag := cfg.StableImage + ":" + version
	digest, err := v.ResolveDigest(ctx, tag)
	if err != nil {
		return nil, fail("bake the webmail", err, "Check that "+tag+" is published.")
	}
	var prov verify.Provenance
	if cfg.AllowUnsigned {
		r.o.note("dev.json allows unsigned images: %s is not checked", tag)
	} else {
		id := verify.Identity{Repository: cfg.Repository, Workflow: cfg.ReleaseWorkflow, Refs: verify.StableRefs(version)}
		if prov, err = v.ImageProvenance(ctx, cfg.StableImage, digest, id); err != nil {
			return nil, fail("bake the webmail", err, "The image's build provenance did not verify; nothing was pulled.")
		}
	}
	ref := cfg.StableImage + "@" + digest
	if _, err := r.sys.run(ctx, nil, []string{"DOCKER_CONFIG=" + r.p.DockerConfigDir()}, "docker", "pull", "--quiet", ref); err != nil {
		return nil, fail("bake the webmail", err, "")
	}
	b := &layout.Baked{Schema: 1, Version: version, Repo: cfg.StableImage, Digest: digest, BuiltAt: time.Now().UTC().Truncate(time.Second),
		SignedAt: prov.SignedAt, Commit: prov.Commit}
	if err := control.WriteJSON(r.p.ImageFile(), b, 0o644); err != nil {
		return nil, fail("bake the webmail", err, "")
	}
	if _, err := r.p.LoadBaked(); err != nil {
		return nil, fail("bake the webmail", errors.New("image.json does not read back: "+err.Error()), "")
	}
	return b, nil
}

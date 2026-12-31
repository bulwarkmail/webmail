package setup

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/api"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/settings"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/state"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/units"
)

// UninstallResult is what --json prints under "data".
type UninstallResult struct {
	KeptVolumes []string `json:"keptVolumes,omitempty"`
	Removed     []string `json:"removedVolumes,omitempty"`
	KeptPaths   []string `json:"keptPaths,omitempty"`
	Notes       []string `json:"notes,omitempty"`
}

// UninstallPlan is what uninstall removes and keeps.
type UninstallPlan struct {
	Install *layout.Install
	Purge   bool
}

// Volumes are the install's data volumes (host directories excluded).
func (u UninstallPlan) Volumes() []string {
	var v []string
	if u.Install == nil {
		return nil
	}
	for _, m := range u.Install.MountOrder() {
		if s := u.Install.Volumes[m]; s != "" && !layout.IsBindSource(s) {
			v = append(v, s)
		}
	}
	if u.Install.MailProxy {
		v = append(v, layout.MailProxyVolume)
	}
	return v
}

// Containers are the ones uninstall removes. A container with the mail proxy's
// name belongs to someone else when this install has no mail proxy.
func (u UninstallPlan) Containers() []string {
	c := []string{layout.ContainerA, layout.ContainerB, layout.ContainerFiles}
	if u.Install != nil && u.Install.MailProxy {
		c = append(c, layout.ContainerMailProxy)
	}
	return c
}

// OwnsAdopted reports whether c is still the container setup took over: under
// its name and Compose project, not run by the agent, and with every mount one
// of the install's. Its name alone may belong to something else by now.
func (u UninstallPlan) OwnsAdopted(a AdoptedRecord, c InspectContainer) bool {
	if u.Install == nil || len(c.Mounts) == 0 || strings.TrimPrefix(c.Name, "/") != a.Container ||
		c.Config.Labels["com.docker.compose.project"] != a.Project || !IsWebmailImage(c.Config.Image) || ManagedByAgent(c) {
		return false
	}
	for _, m := range c.Mounts {
		src := m.Name
		if m.Type == "bind" {
			src = filepath.Clean(m.Source)
		}
		if src == "" || u.Install.Volumes[filepath.Clean(m.Destination)] != src {
			return false
		}
	}
	return true
}

// Binds are the host directories an adopted install keeps its data in;
// uninstall never deletes them.
func (u UninstallPlan) Binds() []string {
	var v []string
	if u.Install == nil {
		return nil
	}
	for _, m := range u.Install.MountOrder() {
		if s := u.Install.Volumes[m]; layout.IsBindSource(s) {
			v = append(v, s)
		}
	}
	return v
}

// RemovePaths are the files and directories uninstall deletes below p.
// Data, backups and /etc/bulwark stay unless Purge.
func (u UninstallPlan) RemovePaths(p layout.Paths) []string {
	paths := []string{p.Binary(), p.PreviousBinary(), p.AptConf(), p.CaddyUpstream(), p.LogDir(), p.Socket(), p.IssueFile()}
	for _, n := range append(units.Names(), units.ImageNames()...) {
		paths = append(paths, filepath.Join(p.SystemdDir(), n))
	}
	// Everything in /var/lib/bulwark except the backups.
	if ents, err := os.ReadDir(p.LibDir()); err == nil {
		for _, e := range ents {
			if filepath.Join(p.LibDir(), e.Name()) == p.BackupsDir() && !u.Purge {
				continue
			}
			paths = append(paths, filepath.Join(p.LibDir(), e.Name()))
		}
	}
	if u.Purge {
		paths = append(paths, p.EtcDir())
		paths = append(paths, p.LibDir())
	}
	sort.Strings(paths)
	return paths
}

// UninstallMain runs `bulwark uninstall`.
func UninstallMain(env Env, args []string) int {
	opts, err := ParseUninstall(args)
	if err != nil {
		return usage(env, opts.JSON, err)
	}
	logw := env.Stdout
	if opts.JSON {
		logw = env.Stderr
	}
	o := &out{w: logw}
	res, err := uninstall(context.Background(), env, opts, o, layout.Default)
	if err != nil {
		return report(env, opts.JSON, nil, err)
	}
	res.Notes = o.notes
	if opts.JSON {
		api.WriteJSON(env.Stdout, map[string]any{"ok": true, "data": res})
	}
	return 0
}

func uninstall(ctx context.Context, env Env, opts UninstallOptions, o *out, p layout.Paths) (*UninstallResult, error) {
	if os.Geteuid() != 0 {
		return nil, fail("not root", errors.New("uninstall changes the system and has to run as root"), "Run it with sudo: `sudo bulwark uninstall`.")
	}
	return removeInstall(ctx, env, opts, o, p)
}

// removeInstall is uninstall without the check for root.
func removeInstall(ctx context.Context, env Env, opts UninstallOptions, o *out, p layout.Paths) (*UninstallResult, error) {
	var s sys
	plan := UninstallPlan{Purge: opts.Purge}
	if in, err := p.LoadInstall(); err == nil {
		plan.Install = in
	} else if _, statErr := os.Stat(p.InstallFile()); statErr == nil {
		return nil, fail("read install.json", err, "Fix /etc/bulwark/install.json and run uninstall again.")
	}
	rec, _ := LoadSetupRecord(filepath.Join(p.EtcDir(), "setup.json"))
	// What uninstall has undone leaves the record: a later setup reads it
	// again, and what the admin does until then is not setup's to undo.
	saveRecord := func() {
		if err := rec.Save(filepath.Join(p.EtcDir(), "setup.json")); err != nil {
			o.note("could not update setup.json: %v", err)
		}
	}
	var current *state.Deployment
	if st, err := state.Open(p.StateFile()); err == nil {
		current = st.Get().Current
	}

	if opts.Purge && !opts.Yes {
		ask := openAsker(env.Stdin, o.w)
		if ask == nil {
			return nil, UsageError{"--purge-data deletes the webmail's data; pass --yes as well to do that without a terminal"}
		}
		want := "delete"
		if plan.Install != nil && plan.Install.Hostname != "" {
			want = plan.Install.Hostname
		}
		old := ""
		if rec.Adopted != nil {
			old = "the old container " + rec.Adopted.Container + ", "
		}
		fmt.Fprintf(o.w, "This deletes %sthe volumes %s, the backups and /etc/bulwark for good.\n", old, strings.Join(plan.Volumes(), ", "))
		v, err := ask.Ask(fmt.Sprintf("Type %s to confirm", want), "")
		if err != nil {
			return nil, err
		}
		if strings.TrimSpace(v) != want {
			return nil, fail("uninstall", errors.New("not confirmed"), "Nothing was removed.")
		}
	}

	// The agent first, so it does not start a container again.
	for _, u := range append([]string{"bulwark-agent.service", "bulwark-agent-guard.timer", "bulwark-agent-guard.service"}, units.ImageNames()...) {
		s.systemctl(ctx, "disable", "--now", u)
	}
	o.ok("stopped the Bulwark agent")

	for _, c := range plan.Containers() {
		if out, err := s.Run(ctx, "docker", "container", "inspect", "--format", "{{.Name}}", c); err == nil && strings.TrimSpace(out) != "" {
			if _, err := s.Run(ctx, "docker", "rm", "--force", c); err != nil {
				return nil, fail("remove the webmail containers", err, "Run uninstall again.")
			}
		}
	}
	if plan.Install != nil && plan.Install.MailProxy {
		s.Run(ctx, "docker", "network", "rm", layout.MailProxyNetwork)
		o.ok("removed the containers of the webmail and the mail proxy")
	} else {
		o.ok("removed the webmail containers")
	}

	// Caddy: the admin's own Caddyfile comes back; without one Caddy stops.
	caddyfile := p.Caddyfile()
	if b, err := os.ReadFile(caddyfile); err == nil && ClassifyCaddyfile(b) == CaddyfileOurs {
		if rec.CaddyfileBackup != "" {
			if old, err := os.ReadFile(rec.CaddyfileBackup); err == nil {
				WriteIfChanged(caddyfile, old, 0o644)
				os.Remove(rec.CaddyfileBackup)
				s.systemctl(ctx, "reload-or-restart", "caddy")
				rec.CaddyfileBackup = ""
				saveRecord()
				o.ok("put back the Caddyfile from before setup")
			}
		} else {
			s.systemctl(ctx, "disable", "--now", "caddy")
			os.Remove(caddyfile)
			o.ok("stopped Caddy and removed its Bulwark configuration")
		}
	}

	if len(rec.Firewall) > 0 || rec.UFWEnabled {
		if rec.FirewallLeft {
			nameFirewallLeft(s, &rec, o)
		} else {
			undoFirewall(ctx, s, &rec, o)
		}
		rec.FirewallLeft = len(rec.Firewall) > 0 || rec.UFWEnabled
		saveRecord()
	}

	for _, path := range plan.RemovePaths(p) {
		if err := os.RemoveAll(path); err != nil {
			o.note("could not remove %s: %v", path, err)
		}
	}
	s.systemctl(ctx, "daemon-reload")
	o.ok("removed the bulwark binary, units and agent state")

	res := &UninstallResult{}
	var left []error
	if opts.Purge {
		if rec.Adopted != nil {
			removeAdopted(ctx, s, plan, *rec.Adopted, o)
		}
		for _, v := range plan.Volumes() {
			// With --force a volume that is already gone is no error; one in
			// use still is.
			if _, err := s.Run(ctx, "docker", "volume", "rm", "--force", v); err != nil {
				left = append(left, err)
				res.KeptVolumes = append(res.KeptVolumes, v)
				continue
			}
			res.Removed = append(res.Removed, v)
		}
		switch {
		case plan.Install == nil:
			o.ok("deleted the backups and /etc/bulwark")
			o.note("install.json is missing, so the data volumes are not known and stay; `docker volume ls` lists them")
		case len(left) > 0:
			o.ok("deleted the backups and /etc/bulwark")
		default:
			o.ok("deleted the data volumes, the backups and /etc/bulwark")
		}
		res.KeptPaths = plan.Binds()
		if len(res.KeptPaths) > 0 {
			o.note("the host directories %s were left in place; remove them yourself if you don't need them", strings.Join(res.KeptPaths, ", "))
		}
	} else {
		res.KeptVolumes = plan.Volumes()
		res.KeptPaths = append(plan.Binds(), p.BackupsDir(), p.EtcDir())
		o.ok("kept the data (%s), the backups in %s and %s", strings.Join(append(plan.Volumes(), plan.Binds()...), ", "), p.BackupsDir(), p.EtcDir())
	}

	if rec.Adopted != nil && !opts.Purge {
		o.note("the old compose container %s is still there, stopped; `docker update --restart unless-stopped %s && docker start %s` runs it again on the same data", rec.Adopted.Container, rec.Adopted.Container, rec.Adopted.Container)
	}
	if !opts.Purge && plan.Install != nil {
		o.note("to run the webmail again: run the installer, it picks up %s and the volumes; or by hand: %s", p.EtcDir(), RunAgainCommand(plan.Install, current))
	}
	o.note("Docker and Caddy stay installed. To remove them: apt-get purge docker-ce docker-ce-cli containerd.io caddy && rm %s %s %s %s", dockerList, dockerKeyring, caddyList, caddyKeyring)
	if len(left) > 0 {
		vols := strings.Join(res.KeptVolumes, " ")
		return nil, fail("delete the data volumes", fmt.Errorf("the webmail's data is still in %s: %w", vols, errors.Join(left...)),
			"Everything else is removed. `docker ps -a --filter volume=<volume>` shows the container that uses a volume; remove it if you don't need it, then run `docker volume rm "+vols+"`.")
	}
	return res, nil
}

// removeAdopted removes the stopped container setup took over, which holds on
// to the volumes. One that runs again, or is another by now, stays.
func removeAdopted(ctx context.Context, s sys, plan UninstallPlan, a AdoptedRecord, o *out) {
	raw, err := s.Run(ctx, "docker", "container", "inspect", a.Container)
	if err != nil {
		// Already removed, or Docker is down, which the volumes report.
		return
	}
	list, err := ParseInspect([]byte(raw))
	switch {
	case err != nil:
		o.note("left the old container %s: %v", a.Container, err)
	case len(list) != 1 || !plan.OwnsAdopted(a, list[0]):
		o.note("left the container %s: it is not the one setup took over", a.Container)
	case list[0].State.Running:
		o.note("left the old container %s: it runs again", a.Container)
	default:
		if _, err := s.Run(ctx, "docker", "rm", list[0].ID); err != nil {
			o.note("could not remove the old container %s: %v", a.Container, err)
			return
		}
		o.ok("removed the old container %s", a.Container)
	}
}

// nameFirewallLeft says how to undo what setup once changed in ufw, where an
// earlier uninstall could not, and takes it out of rec.
func nameFirewallLeft(s sys, rec *SetupRecord, o *out) {
	rules, enabled := rec.Firewall, rec.UFWEnabled
	rec.Firewall, rec.UFWEnabled = nil, false
	if !s.Has("ufw") {
		return
	}
	var cmds []string
	if enabled {
		cmds = append(cmds, "`ufw disable`")
	}
	for _, r := range rules {
		// With ufw on, the SSH rule keeps the port open.
		if enabled || closedByUninstall(r) {
			cmds = append(cmds, "`ufw delete allow "+r+"`")
		}
	}
	if len(cmds) > 0 {
		o.note("left ufw as it is: an earlier uninstall could not undo what setup changed there, and it may be your own by now. If you don't need it, undo it in this order: %s", strings.Join(cmds, ", "))
	}
}

// undoFirewall takes back what setup changed in ufw. rec keeps only what
// could not be undone.
func undoFirewall(ctx context.Context, s sys, rec *SetupRecord, o *out) {
	rules, enabled := rec.Firewall, rec.UFWEnabled
	if !s.Has("ufw") {
		rec.Firewall, rec.UFWEnabled = nil, false
		return
	}
	// ufw goes off first when setup switched it on, so removing the SSH
	// rule never closes the port.
	if enabled {
		if _, err := s.Run(ctx, "ufw", "--force", "disable"); err != nil {
			o.note("could not switch ufw off, so it stays on with its rules; `ufw disable` switches it off: %v", err)
			return
		}
	}
	rec.Firewall, rec.UFWEnabled = nil, false
	for _, r := range rules {
		// Keep the SSH rule while ufw stays on.
		if !enabled && !closedByUninstall(r) {
			continue
		}
		if _, err := s.Run(ctx, "ufw", append([]string{"delete", "allow"}, strings.Fields(r)...)...); err != nil {
			rec.Firewall = append(rec.Firewall, r)
			o.note("could not remove the firewall rule for %s; `ufw delete allow %s` removes it: %v", r, r, err)
		}
	}
	if len(rec.Firewall) > 0 {
		return
	}
	if enabled {
		o.ok("switched ufw off, as it was before setup, and removed its rules")
	} else {
		o.ok("removed the firewall rules setup added (the SSH rule stays)")
	}
}

// RunAgainCommand is a `docker run` that serves the kept data on
// 127.0.0.1:3000 with the image of current, the newest release without one.
func RunAgainCommand(in *layout.Install, current *state.Deployment) string {
	image := layout.StableImage + ":latest"
	switch {
	case current == nil:
	case current.Channel == settings.ChannelBeta && current.Repo != "" && current.Digest != "":
		// Betas have no tag with their version.
		image = current.Ref()
	case current.Channel == settings.ChannelBeta:
		image = layout.BetaImage + ":latest"
	case current.Version != "":
		image = layout.StableImage + ":" + current.Version
	}
	parts := []string{"docker run -d --name bulwark-webmail --restart unless-stopped -p 127.0.0.1:3000:3000 --env-file " + in.EnvFile}
	for _, m := range in.MountOrder() {
		parts = append(parts, "-v "+in.Volumes[m]+":"+m)
	}
	parts = append(parts, image)
	return strings.Join(parts, " ")
}

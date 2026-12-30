// Package cli is the bulwark command.
//
// Every command takes --json. The JSON output is one object on stdout:
//
//	{"ok": true, "data": <data>}
//	{"ok": false, "error": {"code": "<code>", "message": "<text>"}, "data": <data or null>}
//
// with data per command:
//
//	status, check                      the agent's status (control/out/status.json)
//	update, rollback, restart, reboot  the finished run: {id, action, from, to, result, reason, startedAt, finishedAt}
//	backup create, backup restore      the finished run
//	backup list                        [{id, at, version, bytes}], newest first
//	backup prune                       {"removed": [ids]}
//	channel, window, set               the settings in effect
//	history                            the last 50 runs, newest first
//	logs                               {"id": run id, "log": text}
//	version                            {"version": agent version}
//	selfcheck                          {"install": install.json, "dev": bool}
//
// Exit status: 0 on success, 1 when the command failed, 2 for a usage error.
package cli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/api"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/backup"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/codes"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/control"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/engine"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/plain"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/settings"
	"github.com/bulwarkmail/webmail/deploy/agent/internal/state"
)

const usage = `Usage: bulwark <command> [--json]

  status                          what runs, what is available, the last run
  check                           ask the version server now, then show the status
  update [X] [--force]            install the newest release now (or version X)
  rollback [--restore-data]       go back to the previous version
  restart                         start the webmail again without dropping requests
  rollback --mail-proxy [--restore-data], restart --mail-proxy
                                  the same for the mail proxy (IMAP servers)
  reboot                          reboot the machine now
  channel [stable|beta|off]       show or set the update channel
  window [HH:MM-HH:MM] [--timezone Z]
                                  show or set the maintenance window
  set <security-immediately|os-updates|os-reboot> <on|off>
  backup [list|create|restore <id>|prune]
  logs [<id>] [-f]                the log of the last run (or of <id>)
  history                         the last 50 runs
  version                         the agent's version
  setup [flags]                   install, repair or upgrade (bulwark setup --help)
  uninstall [--purge-data]        remove Bulwark, keep the data (bulwark uninstall --help)
  agent                           run the agent (systemd starts it)
  image <prepare|seal>            build a machine image (bulwark image --help)
  firstboot                       a machine image's first start (systemd starts it)
  issue                           write the address above the console's login prompt
  selfcheck                       check the configuration and state
`

// Env is what the CLI runs with.
type Env struct {
	Version string
	Stdout  io.Writer
	Stderr  io.Writer
	// RunAgent runs the daemon (cmd/bulwark wires it up).
	RunAgent func(p layout.Paths) error
	// Guard runs the self-update guard.
	Guard func(p layout.Paths) (string, error)
	// Setup and Uninstall run those commands with their own flags, and so
	// do the machine image's commands.
	Setup     func(args []string) int
	Uninstall func(args []string) int
	Image     func(args []string) int
	Firstboot func(args []string) int
	Issue     func(args []string) int
}

type usageError struct{ msg string }

func (u usageError) Error() string { return u.msg }

type opts struct {
	json  bool
	root  string
	args  []string
	flags map[string]string
}

// onOffFlags are on when given; =true and =false say it explicitly.
var onOffFlags = map[string]bool{"--force": true, "--restore-data": true, "-f": true, "--follow": true, "--mail-proxy": true}

// parse splits flags from arguments. Flags with values: --version,
// --run, --timezone, --root.
func parse(args []string) (opts, error) {
	o := opts{root: "/", flags: map[string]string{}}
	withValue := map[string]bool{"--version": true, "--run": true, "--timezone": true, "--root": true}
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "--json":
			o.json = true
		case strings.HasPrefix(a, "-") && a != "-":
			name, val, has := strings.Cut(a, "=")
			if onOffFlags[name] && has {
				switch val {
				case "true":
				case "false":
					delete(o.flags, name)
					continue
				default:
					return o, usageError{fmt.Sprintf("%s is true or false, not %q", name, val)}
				}
			}
			if withValue[name] && !has {
				if i+1 >= len(args) {
					return o, usageError{name + " needs a value"}
				}
				i++
				val = args[i]
			}
			if name == "--root" {
				o.root = val
				continue
			}
			o.flags[name] = val
		default:
			o.args = append(o.args, a)
		}
	}
	return o, nil
}

func (o opts) has(f string) bool { _, ok := o.flags[f]; return ok }

// argAsFlag takes a single argument as the flag's value, so that
// `bulwark update 1.24.1` means --version 1.24.1.
func (o opts) argAsFlag(rest []string, flag, usage string) error {
	if len(rest) == 0 {
		return nil
	}
	if len(rest) > 1 || o.has(flag) {
		return usageError{usage}
	}
	o.flags[flag] = rest[0]
	return nil
}

// Main runs the command line and returns the exit status.
func Main(env Env, args []string) int {
	if len(args) > 0 && args[0] == "setup" && env.Setup != nil {
		return env.Setup(args[1:])
	}
	if len(args) > 0 && args[0] == "uninstall" && env.Uninstall != nil {
		return env.Uninstall(args[1:])
	}
	if len(args) > 0 {
		own := map[string]func([]string) int{"image": env.Image, "firstboot": env.Firstboot, "issue": env.Issue}
		if f := own[args[0]]; f != nil {
			return f(args[1:])
		}
	}
	o, err := parse(args)
	if err != nil || len(o.args) == 0 {
		if err == nil {
			fmt.Fprint(env.Stderr, usage)
			return 2
		}
		return fail(env, o, nil, err)
	}
	p := layout.Paths{Root: o.root}
	cmd, rest := o.args[0], o.args[1:]
	known := map[string]map[string]bool{
		"status": {}, "check": {}, "update": {"--version": true, "--force": true}, "rollback": {"--restore-data": true, "--mail-proxy": true},
		"restart": {"--mail-proxy": true}, "reboot": {}, "channel": {}, "window": {"--timezone": true}, "set": {}, "backup": {},
		"logs": {"--run": true, "-f": true, "--follow": true}, "history": {}, "version": {}, "agent": {},
		"selfcheck": {}, "guard": {}, "help": {},
	}
	allowed, ok := known[cmd]
	if !ok {
		return fail(env, o, nil, usageError{fmt.Sprintf("unknown command %q; run `bulwark help`", cmd)})
	}
	for f := range o.flags {
		if !allowed[f] {
			return fail(env, o, nil, usageError{fmt.Sprintf("%s does not take %s", cmd, f)})
		}
	}
	switch cmd {
	case "update":
		err = o.argAsFlag(rest, "--version", "usage: bulwark update [--version X] [--force]")
	case "logs":
		err = o.argAsFlag(rest, "--run", "usage: bulwark logs [--run <id>] [-f]")
	case "rollback":
		if len(rest) > 0 {
			err = usageError{"rollback always goes to the previous version and takes no arguments; `bulwark update --version X` installs another one"}
		}
	}
	if err != nil {
		return fail(env, o, nil, err)
	}
	switch cmd {
	case "help":
		fmt.Fprint(env.Stdout, usage)
		return 0
	case "version":
		return done(env, o, map[string]string{"version": env.Version}, env.Version)
	case "agent":
		if err := env.RunAgent(p); err != nil {
			fmt.Fprintf(env.Stderr, "bulwark agent: %v\n", err)
			return 1
		}
		return 0
	case "guard":
		msg, err := env.Guard(p)
		if err != nil {
			return fail(env, o, nil, err)
		}
		return done(env, o, map[string]string{"result": msg}, msg)
	case "selfcheck":
		return selfcheck(env, o, p)
	case "history":
		h := engine.ReadHistory(p)
		if h == nil {
			h = []control.Run{}
		}
		var b strings.Builder
		for _, r := range h {
			b.WriteString(runLine(r) + "\n")
		}
		if len(h) == 0 {
			b.WriteString("no runs yet\n")
		}
		return done(env, o, h, strings.TrimRight(b.String(), "\n"))
	case "logs":
		return logs(env, o, p)
	}
	return remote(env, o, p, cmd, rest)
}

// output is the --json shape.
type output struct {
	OK    bool      `json:"ok"`
	Error *errorOut `json:"error,omitempty"`
	Data  any       `json:"data"`
}

type errorOut struct {
	Code    codes.Code `json:"code"`
	Message string     `json:"message"`
}

func done(env Env, o opts, data any, human string) int {
	if o.json {
		api.WriteJSON(env.Stdout, output{OK: true, Data: data})
		return 0
	}
	if human != "" {
		fmt.Fprintln(env.Stdout, human)
	}
	return 0
}

func fail(env Env, o opts, data any, err error) int {
	status := 1
	var ue usageError
	if errors.As(err, &ue) {
		status = 2
	}
	code := codes.Of(err)
	var ae *api.Error
	if errors.As(err, &ae) {
		code = ae.Code
	}
	if status == 2 {
		code = codes.InvalidValue
	}
	if o.json {
		api.WriteJSON(env.Stdout, output{Error: &errorOut{Code: code, Message: err.Error()}, Data: data})
		return status
	}
	fmt.Fprintf(env.Stderr, "bulwark: %s\n", plain.Lines(explain(code, err)))
	return status
}

// explain adds how to fix it where the code alone doesn't say.
func explain(c codes.Code, err error) string {
	msg := err.Error()
	switch c {
	case codes.DiskFull:
		return msg + "\nFree some space (`docker builder prune`, `bulwark backup prune`) and try again."
	case codes.VersionServerUnreachable:
		return msg + "\nCheck this machine's internet connection and DNS, then run `bulwark update` again."
	case codes.NotReady, codes.ConfigUnreadable, codes.DiedAfterSwitch:
		return msg + "\nThe previous version is running again. `bulwark logs` shows what happened."
	case codes.AttestationFailed:
		return msg + "\nThe image's signature does not match a Bulwark release; it was not installed."
	case codes.OlderBuild:
		return msg + "\n`bulwark update --version X --force` installs it anyway."
	}
	if errors.Is(err, api.ErrNoAgent) || os.Geteuid() != 0 && strings.Contains(msg, "permission denied") {
		if os.Geteuid() != 0 {
			return msg + "\nRun bulwark as root (sudo bulwark ...)."
		}
		return msg + "\nStart it with `systemctl start bulwark-agent`."
	}
	return msg
}

func selfcheck(env Env, o opts, p layout.Paths) int {
	in, err := p.LoadInstall()
	if err != nil {
		return fail(env, o, nil, err)
	}
	cfg, err := p.LoadConfig()
	if err != nil {
		return fail(env, o, nil, err)
	}
	if _, err := state.Open(p.StateFile()); err != nil {
		return fail(env, o, nil, err)
	}
	if _, err := os.Stat(filepath.Join(p.Root, in.EnvFile)); err != nil {
		return fail(env, o, nil, fmt.Errorf("env file: %w", err))
	}
	return done(env, o, map[string]any{"install": in, "dev": cfg.Dev}, "ok")
}

// remote sends a command to the agent.
func remote(env Env, o opts, p layout.Paths, cmd string, rest []string) int {
	req := api.Request{Cmd: cmd}
	switch cmd {
	case "update":
		req.Version, req.Force = o.flags["--version"], o.has("--force")
		if req.Force && req.Version == "" {
			return fail(env, o, nil, usageError{"--force needs --version"})
		}
	case "rollback":
		req.RestoreData, req.MailProxy = o.has("--restore-data"), o.has("--mail-proxy")
	case "restart":
		if len(rest) > 0 {
			return fail(env, o, nil, usageError{"usage: bulwark restart [--mail-proxy]"})
		}
		req.MailProxy = o.has("--mail-proxy")
	case "channel":
		if len(rest) > 1 {
			return fail(env, o, nil, usageError{"usage: bulwark channel [stable|beta|off]"})
		}
		if len(rest) == 1 {
			req.Channel = rest[0]
		}
	case "window":
		if len(rest) > 1 {
			return fail(env, o, nil, usageError{"usage: bulwark window [HH:MM-HH:MM] [--timezone Z]"})
		}
		if len(rest) == 1 {
			start, end, ok := strings.Cut(rest[0], "-")
			if !ok {
				return fail(env, o, nil, usageError{"write the window as HH:MM-HH:MM, e.g. 03:00-05:00"})
			}
			req.Window = &settings.Window{Start: start, End: end}
		}
		req.Timezone = o.flags["--timezone"]
	case "set":
		if len(rest) != 2 {
			return fail(env, o, nil, usageError{"usage: bulwark set <security-immediately|os-updates|os-reboot> <on|off>"})
		}
		req.Key, req.Value = rest[0], rest[1]
	case "backup":
		sub := "list"
		if len(rest) > 0 {
			sub = rest[0]
		}
		switch sub {
		case "list":
			req.Cmd = api.CmdBackupList
		case "create":
			req.Cmd = api.CmdBackupCreate
		case "prune":
			req.Cmd = api.CmdBackupPrune
		case "restore":
			if len(rest) != 2 {
				return fail(env, o, nil, usageError{"usage: bulwark backup restore <id> (ids: bulwark backup list)"})
			}
			req.Cmd, req.ID = api.CmdBackupRestore, rest[1]
		default:
			return fail(env, o, nil, usageError{"usage: bulwark backup [list|create|restore <id>|prune]"})
		}
	default:
		if len(rest) > 0 {
			return fail(env, o, nil, usageError{fmt.Sprintf("%s takes no arguments", cmd)})
		}
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	var follow *follower
	data, err := api.Call(ctx, p.Socket(), req, func(id string) {
		if !o.json {
			follow = startFollow(p.LogDir(), id, env.Stdout)
		}
	})
	if follow != nil {
		follow.stop()
	}
	if ctx.Err() != nil {
		return fail(env, o, nil, errors.New("interrupted; the run goes on in the agent, see `bulwark status`"))
	}
	var payload any
	if len(data) > 0 {
		json.Unmarshal(data, &payload)
	}
	if err != nil {
		return fail(env, o, payload, err)
	}
	return done(env, o, payload, human(req.Cmd, data))
}

func human(cmd string, data []byte) string {
	switch cmd {
	case api.CmdStatus, api.CmdCheck:
		var s control.Status
		if json.Unmarshal(data, &s) == nil {
			return statusText(s, time.Now())
		}
	case api.CmdUpdate, api.CmdRollback, api.CmdRestart, api.CmdReboot, api.CmdBackupCreate, api.CmdBackupRestore:
		var r control.Run
		if json.Unmarshal(data, &r) == nil {
			return runLine(r)
		}
	case api.CmdBackupList:
		var list []control.Backup
		if json.Unmarshal(data, &list) == nil {
			if len(list) == 0 {
				return "no backups"
			}
			var b strings.Builder
			for _, m := range list {
				fmt.Fprintf(&b, "%s  %-10s %s\n", m.ID, m.Version, size(m.Bytes))
			}
			return strings.TrimRight(b.String(), "\n")
		}
	case api.CmdBackupPrune:
		var r struct{ Removed []string }
		if json.Unmarshal(data, &r) == nil {
			if len(r.Removed) == 0 {
				return "nothing to remove"
			}
			return "removed " + strings.Join(r.Removed, ", ")
		}
	case api.CmdChannel, api.CmdWindow, api.CmdSet:
		var s settings.Settings
		if json.Unmarshal(data, &s) == nil {
			return settingsText(s)
		}
	}
	return ""
}

func size(n int64) string {
	switch {
	case n >= 1<<30:
		return fmt.Sprintf("%.1f GiB", float64(n)/(1<<30))
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MiB", float64(n)/(1<<20))
	}
	return fmt.Sprintf("%d KiB", n>>10)
}

func onOff(b bool) string {
	if b {
		return "on"
	}
	return "off"
}

func settingsText(s settings.Settings) string {
	return fmt.Sprintf("channel %s\nwindow %s-%s (%s)\nsecurity updates right away: %s\nOS updates: %s, reboot in the window: %s",
		s.Channel, s.Window.Start, s.Window.End, s.Timezone, onOff(s.SecurityImmediately), onOff(s.OSUpdates), onOff(s.OSReboot))
}

func when(t time.Time, loc *time.Location) string {
	return t.In(loc).Format("2006-01-02 15:04 MST")
}

func runLine(r control.Run) string {
	what := r.Action
	switch {
	case r.From != "" && r.To != "" && r.From != r.To:
		what += " " + r.From + " to " + r.To
	case r.To != "":
		what += " " + r.To
	}
	res := r.Result
	if r.Reason != nil {
		res += " (" + string(*r.Reason) + ")"
	}
	if d := r.DataRestored; d != nil {
		res += fmt.Sprintf(", data restored from backup %s: changes saved between %s and %s are lost",
			d.Backup, d.From.Local().Format("2006-01-02 15:04"), d.Until.Local().Format("2006-01-02 15:04"))
	}
	return fmt.Sprintf("%s  %s: %s", r.ID, what, res)
}

func statusText(s control.Status, now time.Time) string {
	loc := s.Settings.Location()
	var b strings.Builder
	if s.Current == nil {
		b.WriteString("Nothing installed yet.\n")
	} else {
		fmt.Fprintf(&b, "Running %s since %s (channel %s)\n", s.Current.Version, when(s.Current.Since, loc), s.Settings.Channel)
	}
	if s.State != control.StateIdle {
		fmt.Fprintf(&b, "Busy: %s\n", s.State)
	}
	if s.PendingRecovery != "" {
		fmt.Fprintf(&b, "Recovery paused: %s\n", s.PendingRecovery)
	}
	if s.Previous != nil {
		fmt.Fprintf(&b, "Rollback goes to %s\n", s.Previous.Version)
	}
	b.WriteString(mailProxyText(s.MailProxy, loc))
	switch a := s.Available; {
	case a == nil:
		b.WriteString("No update available\n")
	case a.Held:
		fmt.Fprintf(&b, "%s is held back by the release team\n", a.Version)
	default:
		kind := "Update"
		if a.Severity == "security" {
			kind = "Security update"
		}
		if a.AutoInstallAt != nil {
			fmt.Fprintf(&b, "%s %s available, installs %s\n", kind, a.Version, when(*a.AutoInstallAt, loc))
		} else {
			fmt.Fprintf(&b, "%s %s available (bulwark update)\n", kind, a.Version)
		}
	}
	fmt.Fprintf(&b, "Window %s-%s %s", s.Settings.Window.Start, s.Settings.Window.End, s.Settings.Timezone)
	if s.Settings.SecurityImmediately {
		b.WriteString(", security updates right away")
	}
	b.WriteString("\n")
	if s.Settings.OSUpdates {
		fmt.Fprintf(&b, "OS security updates on, reboot in the window %s\n", onOff(s.Settings.OSReboot))
	} else {
		b.WriteString("OS updates off\n")
	}
	if s.RebootPending {
		b.WriteString("The machine needs a reboot\n")
	}
	if s.Last != nil {
		fmt.Fprintf(&b, "Last run: %s\n", runLine(*s.Last))
		if s.Last.Note != "" {
			fmt.Fprintf(&b, "Note: %s\n", plain.Lines(s.Last.Note))
		}
		if r := s.Last.Reason; r != nil && codes.Meaning(*r) != "" {
			fmt.Fprintf(&b, "Why: %s (bulwark logs --run %s)\n", codes.Meaning(*r), s.Last.ID)
		}
	}
	if len(s.Skipped) > 0 {
		fmt.Fprintf(&b, "Skipped: %s (bulwark update --version X --force retries one)\n", strings.Join(s.Skipped, ", "))
	}
	if s.SettingsError != nil {
		fmt.Fprintf(&b, "Console settings rejected: %s\n", *s.SettingsError)
	}
	if s.RequestError != nil {
		fmt.Fprintf(&b, "Last console request refused: %s\n", *s.RequestError)
	}
	if f := s.FirstBoot; f != nil {
		fmt.Fprintf(&b, "First boot %s: %s\n", when(f.FinishedAt, loc), f.Note)
	}
	if s.Dev {
		b.WriteString("Test mode: /etc/bulwark/dev.json is present\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

// mailProxyText are the status lines of the mail proxy, "" without one.
func mailProxyText(m *control.MailProxy, loc *time.Location) string {
	if m == nil {
		return ""
	}
	if m.Version == "" {
		return "Mail proxy: not installed yet, run `bulwark setup`\n"
	}
	health := "healthy"
	if !m.Healthy {
		health = "not answering (docker logs " + layout.ContainerMailProxy + ")"
	}
	s := fmt.Sprintf("Mail proxy %s since %s, %s\n", m.Version, when(m.Since, loc), health)
	if m.Previous != "" {
		s += fmt.Sprintf("Mail proxy rollback goes to %s (bulwark rollback --mail-proxy)\n", m.Previous)
	}
	if m.Available != "" {
		s += fmt.Sprintf("Mail proxy %s available, installs in the window\n", m.Available)
	}
	if r := m.Last; r != nil && r.Result != control.ResultOK {
		s += fmt.Sprintf("Last mail proxy run: %s\n", runLine(*r))
		if r.Note != "" {
			s += fmt.Sprintf("Mail proxy note: %s\n", plain.Lines(r.Note))
		}
	}
	return s
}

// logs prints a run's log, optionally following it.
func logs(env Env, o opts, p layout.Paths) int {
	id := o.flags["--run"]
	if id == "" {
		ents, _ := os.ReadDir(p.LogDir())
		var ids []string
		for _, e := range ents {
			n := strings.TrimSuffix(e.Name(), ".log")
			if n != e.Name() && backup.IDRe.MatchString(n) {
				ids = append(ids, n)
			}
		}
		if len(ids) == 0 {
			return fail(env, o, nil, errors.New("no run logs yet"))
		}
		sort.Strings(ids)
		id = ids[len(ids)-1]
	}
	if !backup.IDRe.MatchString(id) {
		return fail(env, o, nil, usageError{fmt.Sprintf("%q is not a run id; see `bulwark history`", id)})
	}
	path := filepath.Join(p.LogDir(), id+".log")
	if o.has("-f") || o.has("--follow") {
		if o.json {
			return fail(env, o, nil, usageError{"-f does not work with --json"})
		}
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		f := startFollow(p.LogDir(), id, env.Stdout)
		<-ctx.Done()
		f.stop()
		return 0
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return fail(env, o, nil, err)
	}
	return done(env, o, map[string]string{"id": id, "log": string(b)}, strings.TrimRight(plain.Lines(string(b)), "\n"))
}

// follower copies a growing log file to w.
type follower struct {
	quit chan struct{}
	done chan struct{}
}

func startFollow(dir, id string, w io.Writer) *follower {
	f := &follower{quit: make(chan struct{}), done: make(chan struct{})}
	go func() {
		defer close(f.done)
		path := filepath.Join(dir, id+".log")
		var off int64
		drain := func() {
			fh, err := os.Open(path)
			if err != nil {
				return
			}
			defer fh.Close()
			fh.Seek(off, io.SeekStart)
			n, _ := io.Copy(w, fh)
			off += n
		}
		for {
			drain()
			select {
			case <-f.quit:
				drain()
				return
			case <-time.After(300 * time.Millisecond):
			}
		}
	}()
	return f
}

func (f *follower) stop() {
	close(f.quit)
	<-f.done
}

package setup

import (
	"fmt"
	"strings"
	"testing"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
)

// inspectFixture is `docker container inspect` of a container from
// docker-compose.yml, cut down to the fields adoption reads, with mounts
// filled in by each test.
func inspectFixture(mounts, ports string) string {
	return fmt.Sprintf(`[{
  "Id": "4f1c0ffee",
  "Name": "/bulwark-webmail-1",
  "Image": "sha256:aaaa",
  "State": {"Status": "running", "Running": true},
  "Config": {
    "Image": "ghcr.io/bulwarkmail/webmail:1.23.0",
    "Env": ["HOSTNAME=0.0.0.0", "PORT=3000", "JMAP_SERVER_URL=https://mail.example.com", "SESSION_SECRET=abc",
            "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "NODE_ENV=production"],
    "Labels": {
      "com.docker.compose.project": "mailstack",
      "com.docker.compose.project.working_dir": "/opt/mailstack",
      "com.docker.compose.project.config_files": "/opt/mailstack/docker-compose.yml",
      "com.docker.compose.service": "webmail"
    }
  },
  "HostConfig": {"PortBindings": %s, "RestartPolicy": {"Name": "unless-stopped"}},
  "Mounts": [%s]
}]`, ports, mounts)
}

var imageEnv = []string{"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "NODE_ENV=production", "HOSTNAME=0.0.0.0", "PORT=3000"}

func volumeMount(name, dst string) string {
	return fmt.Sprintf(`{"Type": "volume", "Name": %q, "Source": "/var/lib/docker/volumes/%s/_data", "Destination": %q, "Driver": "local", "RW": true}`, name, name, dst)
}

func bindMount(src, dst string) string {
	return fmt.Sprintf(`{"Type": "bind", "Source": %q, "Destination": %q, "RW": true}`, src, dst)
}

func plan(t *testing.T, mounts []string, ports string) (*Adoption, error) {
	t.Helper()
	list, err := ParseInspect([]byte(inspectFixture(strings.Join(mounts, ","), ports)))
	if err != nil {
		t.Fatal(err)
	}
	return PlanAdoption(list[0], imageEnv)
}

const localPort = `{"3000/tcp": [{"HostIp": "127.0.0.1", "HostPort": "3000"}]}`

func sevenVolumes(prefix string) []string {
	var m []string
	for _, mp := range layout.LegacyMounts {
		m = append(m, volumeMount(prefix+"bulwark-"+mp[len("/app/data/"):], mp))
	}
	return m
}

func TestAdoptSevenVolumes(t *testing.T) {
	a, err := plan(t, sevenVolumes("mailstack_"), localPort)
	if err != nil {
		t.Fatal(err)
	}
	if a.Layout != layout.LayoutLegacy || a.Container != "bulwark-webmail-1" || a.Project != "mailstack" || a.WorkingDir != "/opt/mailstack" {
		t.Fatalf("got %+v", a)
	}
	// The real names, with the compose project prefix.
	if a.Volumes["/app/data/settings"] != "mailstack_bulwark-settings" || a.Volumes["/app/data/license"] != "mailstack_bulwark-license" {
		t.Fatalf("volumes %v", a.Volumes)
	}
	// The image's own environment and what the agent sets stay out.
	if len(a.Env) != 2 || a.Env[0].Key != "JMAP_SERVER_URL" || a.Env[1].Key != "SESSION_SECRET" {
		t.Fatalf("env %+v", a.Env)
	}
	if !a.LocalPort() || a.PublishedIP != "127.0.0.1" {
		t.Fatalf("port %s:%s", a.PublishedIP, a.PublishedPort)
	}
	in := a.Install("", layout.ProxyLocal)
	if err := in.Validate(); err != nil {
		t.Fatal(err)
	}
	if in.Volumes["/app/data/admin-state"] != "mailstack_bulwark-admin-state" {
		t.Fatalf("install volumes %v", in.Volumes)
	}
}

func TestAdoptSingleVolume(t *testing.T) {
	a, err := plan(t, []string{volumeMount("bulwark_bulwark-data", "/app/data")}, `{"3000/tcp": [{"HostIp": "", "HostPort": "8080"}]}`)
	if err != nil {
		t.Fatal(err)
	}
	if a.Layout != layout.LayoutSingle || a.Volumes["/app/data"] != "bulwark_bulwark-data" {
		t.Fatalf("got %+v", a)
	}
	if a.LocalPort() {
		t.Fatal("port 8080 is not 3000")
	}
	if err := a.Install("mail.example.com", layout.ProxyCaddy).Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestAdoptBindMounts(t *testing.T) {
	mounts := sevenVolumes("")
	mounts[0] = bindMount("/srv/bulwark/settings/", "/app/data/settings")
	a, err := plan(t, mounts, `{}`)
	if err != nil {
		t.Fatal(err)
	}
	if a.Volumes["/app/data/settings"] != "/srv/bulwark/settings" || len(a.Binds) != 1 {
		t.Fatalf("got %+v", a)
	}
	if err := a.Install("", layout.ProxyLocal).Validate(); err != nil {
		t.Fatalf("install.json must take a host directory: %v", err)
	}
	if a.PublishedPort != "" {
		t.Fatal("no published port")
	}
	// A path the --volume flag can't carry.
	mounts[0] = bindMount("/srv/a:b", "/app/data/settings")
	if _, err := plan(t, mounts, `{}`); err == nil {
		t.Fatal("a colon in a host path must be refused")
	}
}

func TestAdoptRefuses(t *testing.T) {
	cases := map[string][]string{
		"no volumes":    nil,
		"one missing":   sevenVolumes("")[:6],
		"tmpfs":         append(sevenVolumes("")[:6], `{"Type": "tmpfs", "Destination": "/app/data/license"}`),
		"mixed":         append(sevenVolumes(""), volumeMount("x", "/app/data")),
		"unknown mount": append(sevenVolumes(""), volumeMount("x", "/app/data/extra")),
		"outside":       append(sevenVolumes(""), bindMount("/etc/ssl/ca.pem", "/certs/ca.pem")),
	}
	for name, m := range cases {
		if _, err := plan(t, m, `{}`); err == nil {
			t.Errorf("%s: no error", name)
		}
	}
	_, err := plan(t, sevenVolumes("")[1:], `{}`)
	if err == nil || !strings.Contains(err.Error(), "/app/data/settings") || !strings.Contains(err.Error(), "docker compose up -d") {
		t.Fatalf("missing volume message: %v", err)
	}
}

func TestWatchtower(t *testing.T) {
	list, _ := ParseInspect([]byte(inspectFixture("", `{}`)))
	target := list[0]
	wt := func(cmd []string, env ...string) InspectContainer {
		var w InspectContainer
		w.Name = "/watchtower"
		w.Config.Image = "containrrr/watchtower:latest"
		w.Config.Cmd = cmd
		w.Config.Env = env
		return w
	}
	if !Watchtower(wt(nil), target) {
		t.Fatal("watches everything")
	}
	if !Watchtower(wt([]string{"--interval", "300", "bulwark-webmail-1"}), target) {
		t.Fatal("named")
	}
	if Watchtower(wt([]string{"--interval", "300", "other"}), target) {
		t.Fatal("watches another container")
	}
	if !Watchtower(wt([]string{"--notification-email-to", "admin@example.com", "--notification-slack-channel", "#ops"}), target) {
		t.Fatal("a notification option's value counts as a container name")
	}
	if Watchtower(wt([]string{"--tlsverify", "other"}), target) {
		t.Fatal("--tlsverify swallows the container name")
	}
	if Watchtower(wt(nil, "WATCHTOWER_LABEL_ENABLE=true"), target) {
		t.Fatal("label mode without the label")
	}
	target.Config.Labels["com.centurylinklabs.watchtower.enable"] = "true"
	if !Watchtower(wt([]string{"--label-enable"}), target) {
		t.Fatal("label mode with the label")
	}
	var other InspectContainer
	other.Config.Image = "nginx"
	if Watchtower(other, target) {
		t.Fatal("not watchtower")
	}
}

func TestIsWebmailImage(t *testing.T) {
	for ref, want := range map[string]bool{
		"ghcr.io/bulwarkmail/webmail:latest":         true,
		"ghcr.io/bulwarkmail/webmail-beta:sha-abc":   true,
		"ghcr.io/bulwarkmail/webmail@sha256:abc":     true,
		"ghcr.io/bulwarkmail/webmail-lite:1.0":       false,
		"ghcr.io/bulwarkmail/legacy-proxy:1.0.0":     false,
		"docker.io/library/bulwarkmail-webmail:test": false,
	} {
		if IsWebmailImage(ref) != want {
			t.Errorf("%s: want %v", ref, want)
		}
	}
}

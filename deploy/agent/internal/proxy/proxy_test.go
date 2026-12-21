package proxy

import (
	"strings"
	"testing"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
)

func TestMainCaddyfileACMECA(t *testing.T) {
	const ca = "https://acme-staging-v02.api.letsencrypt.org/directory"
	caddy := &layout.Install{Hostname: "mail.example.com", Proxy: layout.ProxyCaddy}
	got := MainCaddyfile(caddy, "/etc/caddy/up.caddy", "admin@example.com", ca)
	if !strings.Contains(got, "{\n\temail admin@example.com\n\tacme_ca "+ca+"\n}\n") {
		t.Errorf("acme_ca not next to email in the global options:\n%s", got)
	}
	got = MainCaddyfile(caddy, "/etc/caddy/up.caddy", "", ca)
	if !strings.Contains(got, "{\n\tacme_ca "+ca+"\n}\n") {
		t.Errorf("acme_ca missing without email:\n%s", got)
	}
	if got := MainCaddyfile(caddy, "/etc/caddy/up.caddy", "admin@example.com", ""); strings.Contains(got, "acme_ca") {
		t.Errorf("acme_ca without dev.json:\n%s", got)
	}
	local := &layout.Install{Hostname: "mail.example.com", Proxy: layout.ProxyLocal}
	if got := MainCaddyfile(local, "/etc/caddy/up.caddy", "", ca); strings.Contains(got, "acme_ca") {
		t.Errorf("acme_ca with auto_https off:\n%s", got)
	}
}

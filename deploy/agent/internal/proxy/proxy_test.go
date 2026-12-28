package proxy

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
)

func TestReadiness(t *testing.T) {
	for _, c := range []struct {
		status int
		body   string
		ok     bool
		state  string
	}{
		{200, `{"ready":true,"store":"local"}`, true, ""},
		{503, `{"ready":false,"store":"local","state":"config-unreadable"}`, false, StateConfigUnreadable},
		{502, "<html>bad gateway</html>", false, ""},
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(c.status)
			fmt.Fprint(w, c.body)
		}))
		var port int
		if _, err := fmt.Sscanf(srv.URL, "http://127.0.0.1:%d", &port); err != nil {
			t.Fatal(err)
		}
		if ok, state := Readiness(context.Background(), nil, port); ok != c.ok || state != c.state {
			t.Errorf("%d %s: got %v %q", c.status, c.body, ok, state)
		}
		srv.Close()
	}
}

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

func TestMainCaddyfileMailProxy(t *testing.T) {
	in := &layout.Install{Hostname: "mail.example.com", Proxy: layout.ProxyCaddy}
	if got := MainCaddyfile(in, "/up.caddy", "", ""); strings.Contains(got, "jmap") {
		t.Errorf("mail routes without a mail proxy:\n%s", got)
	}
	in.MailProxy = true
	got := MainCaddyfile(in, "/up.caddy", "", "")
	// At the hostname and on the local listener, never the proxy's admin API or page.
	if strings.Count(got, "path /.well-known/jmap /jmap /jmap/*\n") != 2 || strings.Contains(got, "admin") || strings.Contains(got, "/proxy") {
		t.Errorf("got:\n%s", got)
	}
}

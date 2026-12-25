package setup

import (
	"bufio"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/semver"
)

// Listener is one listening TCP socket from `ss -Hltnp`.
type Listener struct {
	Addr    string // 0.0.0.0, [::], 127.0.0.1, *
	Port    int
	Process string // nginx
	PID     int
}

var ssUsers = regexp.MustCompile(`\("([^"]+)",pid=([0-9]+)`)

// ParseSS reads the output of `ss -Hltnp` (no header).
func ParseSS(out string) []Listener {
	var ls []Listener
	sc := bufio.NewScanner(strings.NewReader(out))
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		// State Recv-Q Send-Q Local Peer [Process]
		if len(f) < 5 {
			continue
		}
		local := f[3]
		i := strings.LastIndex(local, ":")
		if i < 0 {
			continue
		}
		port, err := strconv.Atoi(local[i+1:])
		if err != nil {
			continue
		}
		l := Listener{Addr: local[:i], Port: port}
		if len(f) > 5 {
			if m := ssUsers.FindStringSubmatch(strings.Join(f[5:], " ")); m != nil {
				l.Process = m[1]
				l.PID, _ = strconv.Atoi(m[2])
			}
		}
		ls = append(ls, l)
	}
	return ls
}

// PortConflicts returns the listeners on ports that a process other than
// one of allowed holds.
func PortConflicts(ls []Listener, ports []int, allowed map[string]bool) []Listener {
	want := map[int]bool{}
	for _, p := range ports {
		want[p] = true
	}
	var out []Listener
	seen := map[string]bool{}
	for _, l := range ls {
		if !want[l.Port] || allowed[l.Process] {
			continue
		}
		key := fmt.Sprintf("%d/%s/%d", l.Port, l.Process, l.PID)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, l)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Port < out[j].Port })
	return out
}

// PortError explains a port conflict.
func PortError(c []Listener, local bool) error {
	var parts []string
	for _, l := range c {
		who := "another program"
		if l.Process != "" {
			who = fmt.Sprintf("%s (pid %d)", l.Process, l.PID)
		}
		parts = append(parts, fmt.Sprintf("port %d is in use by %s", l.Port, who))
	}
	msg := strings.Join(parts, ", ")
	if local {
		return fmt.Errorf("%s. Bulwark's proxy listens on 127.0.0.1:3000 and the webmail on 127.0.0.1:3001 and 3002. Stop or move that program and run setup again", msg)
	}
	return fmt.Errorf("%s. Caddy needs ports 80 and 443 to serve the webmail and get its certificate. Stop that program, or keep it as your proxy: run setup with --no-caddy and point it at http://127.0.0.1:3000", msg)
}

// minLocalCaddy is the first Caddy that knows the trusted_proxies setting in
// the Caddyfile setup writes for --no-caddy. Ubuntu 24.04 packages 2.6.2.
const minLocalCaddy = "2.6.3"

// CaddyVersionError explains an installed Caddy that is too old for
// --no-caddy, from what `caddy version` prints. A version it can't read is
// left to the check of the Caddyfile.
func CaddyVersionError(out string) error {
	f := strings.Fields(out)
	if len(f) == 0 {
		return nil
	}
	v := strings.TrimPrefix(f[0], "v")
	if !semver.Valid(v) || !semver.Less(v, minLocalCaddy) {
		return nil
	}
	return fmt.Errorf("Caddy %s is installed, and --no-caddy needs Caddy %s or newer. Ubuntu's and Debian's own package can be older: add Caddy's package source as https://caddyserver.com/docs/install describes, run `sudo apt install caddy` and run setup again", v, minLocalCaddy)
}

// DNSResult compares what a hostname resolves to with this machine's
// addresses.
type DNSResult struct {
	Resolved []netip.Addr
	Local    []netip.Addr
	// Foreign are resolved addresses that are not this machine's.
	Foreign []netip.Addr
}

// CompareDNS splits resolved into this machine's addresses and others.
func CompareDNS(resolved, local []netip.Addr) DNSResult {
	r := DNSResult{Resolved: resolved, Local: local}
	mine := map[netip.Addr]bool{}
	for _, a := range local {
		mine[a.Unmap()] = true
	}
	for _, a := range resolved {
		if !mine[a.Unmap()] {
			r.Foreign = append(r.Foreign, a)
		}
	}
	return r
}

// Error explains a mismatch, or returns nil when every address is this
// machine's.
func (r DNSResult) Error(host string) error {
	how := "Point its A record (and AAAA, or remove that) at this machine, wait until the change is visible and run setup again. Behind your own proxy: --no-caddy. To go on anyway: --skip-dns-check"
	if len(r.Resolved) == 0 {
		return fmt.Errorf("%s has no A or AAAA record. Caddy can only get a certificate when it points at this machine (%s). %s",
			host, addrList(r.Local, "no public address found"), how)
	}
	if len(r.Foreign) == 0 {
		return nil
	}
	return fmt.Errorf("%s points at %s, but this machine's addresses are %s. %s",
		host, addrList(r.Resolved, ""), addrList(r.Local, "none found"), how)
}

func addrList(a []netip.Addr, empty string) string {
	if len(a) == 0 {
		return empty
	}
	s := make([]string, len(a))
	for i, x := range a {
		s[i] = x.String()
	}
	return strings.Join(s, ", ")
}

// AllAddrs are every global unicast address on the machine, private ones
// included (a hostname may point at a private address on a LAN).
func AllAddrs(addrs []net.Addr) []netip.Addr {
	var out []netip.Addr
	for _, a := range addrs {
		if n, ok := a.(*net.IPNet); ok {
			if na, ok := netip.AddrFromSlice(n.IP); ok && na.Unmap().IsGlobalUnicast() {
				out = append(out, na.Unmap())
			}
		}
	}
	return out
}

// PublicDNS keeps the addresses a hostname lookup gave that can point at
// this machine from elsewhere. /etc/hosts often maps the machine's own
// name to 127.0.1.1, which says nothing about its DNS records.
func PublicDNS(ips []net.IPAddr) []netip.Addr {
	var out []netip.Addr
	for _, ip := range ips {
		if a, ok := netip.AddrFromSlice(ip.IP); ok && !a.Unmap().IsLoopback() && !a.Unmap().IsUnspecified() {
			out = append(out, a.Unmap())
		}
	}
	return out
}

// ReachProbe checks across NAT that hostname reaches this machine: it
// serves a random token on port 80 for a moment and fetches it from the
// hostname's DNS addresses (never through /etc/hosts).
func ReachProbe(ctx context.Context, host string, addrs []netip.Addr) bool {
	tok := randomHex(16)
	ln, err := net.Listen("tcp", ":80")
	if err != nil {
		return false
	}
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/.well-known/bulwark-setup/"+tok {
			io.WriteString(w, tok)
			return
		}
		http.NotFound(w, r)
	}), ReadHeaderTimeout: 5 * time.Second}
	go srv.Serve(ln)
	defer srv.Close()
	cctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	for _, a := range addrs {
		dial := func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, netip.AddrPortFrom(a, 80).String())
		}
		hc := &http.Client{
			Transport:     &http.Transport{DialContext: dial, DisableKeepAlives: true},
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		}
		req, _ := http.NewRequestWithContext(cctx, http.MethodGet, "http://"+host+"/.well-known/bulwark-setup/"+tok, nil)
		resp, err := hc.Do(req)
		if err != nil {
			continue
		}
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 256))
		resp.Body.Close()
		if resp.StatusCode == 200 && string(b) == tok {
			return true
		}
	}
	return false
}

// CheckJMAP fetches <base>/.well-known/jmap and explains what went wrong:
// DNS, a refused connection, a TLS problem, a timeout or an answer that is
// not JMAP. 200 with a JMAP session and 401 count as reachable, except a 401
// with a page of HTML: that is the password prompt of a web server in front.
// A Stalwart that says it is older than Bulwark supports is refused, as the
// webmail refuses to sign in to it (lib/oauth/stalwart-floor.ts).
func CheckJMAP(ctx context.Context, hc *http.Client, base string) error {
	u := strings.TrimSuffix(base, "/") + "/.well-known/jmap"
	cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(cctx, http.MethodGet, u, nil)
	if err != nil {
		return fmt.Errorf("%s is not a URL: %v", base, err)
	}
	req.Header.Set("Accept", "application/json")
	resp, err := hc.Do(req)
	if err != nil {
		return jmapNetError(base, req.URL.Hostname(), err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 256<<10))
	switch resp.StatusCode {
	case http.StatusUnauthorized:
		if strings.Contains(strings.ToLower(resp.Header.Get("Content-Type")), "html") {
			return fmt.Errorf("a web server asks for a password before %s answers. Turn that prompt off for /.well-known/jmap and /jmap; the mail server checks the login itself", base)
		}
		return checkStalwartFloor(cctx, hc, base)
	case http.StatusOK:
		var s struct {
			Capabilities map[string]json.RawMessage `json:"capabilities"`
		}
		if json.Unmarshal(body, &s) != nil || s.Capabilities == nil {
			return fmt.Errorf("%s answered, but not with a JMAP session (%s). Check that the URL is your mail server's JMAP address", u, describeBody(resp, body))
		}
		return checkStalwartFloor(cctx, hc, base)
	}
	return fmt.Errorf("%s answered HTTP %d instead of a JMAP session. Check that the URL is your mail server's JMAP address and that it serves /.well-known/jmap", u, resp.StatusCode)
}

// checkStalwartFloor reads Stalwart's own OAuth discovery document: 1.0.3
// and later list Stalwart's scopes in it. Any other answer says nothing.
func checkStalwartFloor(ctx context.Context, hc *http.Client, base string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimSuffix(base, "/")+"/.well-known/oauth-authorization-server", nil)
	if err != nil {
		return nil
	}
	resp, err := hc.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	var d struct {
		Issuer        string   `json:"issuer"`
		TokenEndpoint string   `json:"token_endpoint"`
		Scopes        []string `json:"scopes_supported"`
	}
	if resp.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(resp.Body, 256<<10)).Decode(&d) != nil ||
		d.Issuer == "" || d.Scopes == nil || d.TokenEndpoint != strings.TrimRight(d.Issuer, "/")+"/auth/token" {
		return nil
	}
	for _, s := range d.Scopes {
		if s == "urn:stalwart:oauth:scope:full" {
			return nil
		}
	}
	return fmt.Errorf("the Stalwart at %s is older than 1.0.3, and nobody can sign in to it with Bulwark. Update Stalwart and run setup again", base)
}

func describeBody(resp *http.Response, body []byte) string {
	ct := resp.Header.Get("Content-Type")
	if ct == "" {
		ct = "no content type"
	}
	return fmt.Sprintf("%s, %d bytes", ct, len(body))
}

func jmapNetError(base, host string, err error) error {
	var dnsErr *net.DNSError
	var unknownCA x509.UnknownAuthorityError
	var hostErr x509.HostnameError
	var invalid x509.CertificateInvalidError
	var recordErr tls.RecordHeaderError
	var netErr net.Error
	reach := "The webmail has to reach it from this machine."
	switch {
	case errors.As(err, &dnsErr):
		return fmt.Errorf("%s does not resolve (DNS: %s). Check the URL and the mail server's DNS records. %s", host, dnsErr.Err, reach)
	case errors.Is(err, syscall.ECONNREFUSED):
		return fmt.Errorf("%s refused the connection: nothing listens there on that port. Check the URL and that the mail server runs. %s", base, reach)
	case errors.As(err, &unknownCA):
		return fmt.Errorf("TLS error at %s: the certificate is signed by an unknown authority (%s). The webmail refuses it too; give the mail server a certificate from a public CA such as Let's Encrypt", base, certName(unknownCA.Cert))
	case errors.As(err, &hostErr) && hostErr.Certificate != nil && len(hostErr.Certificate.DNSNames) == 0 && len(hostErr.Certificate.IPAddresses) == 0:
		return fmt.Errorf("TLS error at %s: the certificate names no host in its subject alternative names (only the old common name %q, which clients no longer accept). Issue a certificate with the hostname as a SAN", base, hostErr.Certificate.Subject.CommonName)
	case errors.As(err, &hostErr):
		return fmt.Errorf("TLS error at %s: the certificate is for %s, not %s. Use the name the certificate is for, or fix the certificate", base, certNames(hostErr.Certificate), host)
	case errors.As(err, &invalid):
		return fmt.Errorf("TLS error at %s: the certificate is not valid (%s). Renew or fix the mail server's certificate", base, invalidReason(invalid))
	case errors.As(err, &recordErr) || strings.Contains(err.Error(), "server gave HTTP response to HTTPS client"):
		return fmt.Errorf("TLS error at %s: the server does not speak TLS on that port. Use http:// or the HTTPS port", base)
	case errors.As(err, &netErr) && netErr.Timeout():
		return fmt.Errorf("%s did not answer within 15 seconds. Check the URL and that a firewall lets this machine through. %s", base, reach)
	case errors.Is(err, syscall.ENETUNREACH) || errors.Is(err, syscall.EHOSTUNREACH):
		return fmt.Errorf("%s is unreachable from this machine (no route). %s", base, reach)
	}
	return fmt.Errorf("could not reach %s: %v. %s", base, err, reach)
}

func certName(c *x509.Certificate) string {
	if c == nil {
		return "no certificate"
	}
	return "issued by " + c.Issuer.CommonName
}

func certNames(c *x509.Certificate) string {
	if c == nil {
		return "another name"
	}
	if len(c.DNSNames) > 0 {
		return strings.Join(c.DNSNames, ", ")
	}
	return c.Subject.CommonName
}

func invalidReason(e x509.CertificateInvalidError) string {
	switch e.Reason {
	case x509.Expired:
		if e.Cert != nil {
			return "expired or not yet valid: valid " + e.Cert.NotBefore.UTC().Format("2006-01-02") + " to " + e.Cert.NotAfter.UTC().Format("2006-01-02")
		}
		return "expired or not yet valid"
	}
	return e.Error()
}

// MemTotal reads MemTotal from /proc/meminfo, in bytes.
func MemTotal(meminfo string) uint64 {
	for _, line := range strings.Split(meminfo, "\n") {
		if strings.HasPrefix(line, "MemTotal:") {
			f := strings.Fields(line)
			if len(f) >= 2 {
				kb, _ := strconv.ParseUint(f[1], 10, 64)
				return kb * 1024
			}
		}
	}
	return 0
}

const (
	minDisk = 4 << 30
	minRAM  = 1 << 30
)

// DiskError explains too little free space, or returns nil.
func DiskError(path string, free uint64) error {
	if free >= minDisk {
		return nil
	}
	return fmt.Errorf("%.1f GB free on %s; Bulwark needs about 4 GB for Docker, the images and backups. Free some space or grow the disk and run setup again", float64(free)/(1<<30), path)
}

// RAMWarning is a note for machines with little memory, or "".
func RAMWarning(total uint64) string {
	if total == 0 || total >= minRAM-(64<<20) {
		return ""
	}
	return fmt.Sprintf("this machine has %d MB of memory; Bulwark runs best with 1 GB or more (two webmail containers run side by side during an update)", total>>20)
}

func readFile(p string) string {
	b, _ := os.ReadFile(p)
	return string(b)
}

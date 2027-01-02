package setup

import (
	"bufio"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/bulwarkmail/webmail/deploy/agent/internal/layout"
)

// FirewallPorts are the TCP ports setup opens: the SSH ports always, 80
// and 443 when Caddy serves the hostname.
func FirewallPorts(sshPorts []int, local bool) []string {
	seen := map[int]bool{}
	var ports []int
	for _, p := range sshPorts {
		if p > 0 && p < 65536 && !seen[p] {
			seen[p] = true
			ports = append(ports, p)
		}
	}
	if len(ports) == 0 {
		ports = []int{22}
	}
	sort.Ints(ports)
	if !local {
		for _, p := range []int{80, 443} {
			if !seen[p] {
				ports = append(ports, p)
			}
		}
	}
	out := make([]string, len(ports))
	for i, p := range ports {
		out[i] = strconv.Itoa(p) + "/tcp"
	}
	return out
}

// WebPorts are the TCP ports setup opens without SSH: 80 and 443 when
// Caddy serves the hostname, none behind the admin's own proxy.
func WebPorts(local bool) []string {
	if local {
		return nil
	}
	return []string{"80/tcp", "443/tcp"}
}

// ProxyRules are the ufw rules that let proxies on other machines reach
// Caddy, in the words `ufw show added` prints them.
func ProxyRules(trusted []string) []string {
	var out []string
	for _, t := range trusted {
		out = append(out, fmt.Sprintf("from %s to any port %d proto tcp", t, layout.ProxyCheckPort))
	}
	return out
}

// closedByUninstall reports the rules uninstall removes also when ufw was
// on before setup: all but SSH's.
func closedByUninstall(rule string) bool {
	return rule == "80/tcp" || rule == "443/tcp" || strings.HasPrefix(rule, "from ")
}

var sshdPortRe = regexp.MustCompile(`(?m)^port ([0-9]+)$`)

// SSHPorts collects the ports sshd listens on: from `sshd -T`, from the
// listeners sshd (or systemd for ssh.socket) holds, and the port of the
// current SSH session (SSH_CONNECTION's fourth field).
func SSHPorts(sshdT string, ls []Listener, sshConnection string) []int {
	var out []int
	for _, m := range sshdPortRe.FindAllStringSubmatch(sshdT, -1) {
		if p, err := strconv.Atoi(m[1]); err == nil {
			out = append(out, p)
		}
	}
	for _, l := range ls {
		if l.Process == "sshd" {
			out = append(out, l.Port)
		}
	}
	if f := strings.Fields(sshConnection); len(f) == 4 {
		if p, err := strconv.Atoi(f[3]); err == nil {
			out = append(out, p)
		}
	}
	return out
}

// IptablesDump is the output of one iptables-save variant, by its command
// name (iptables-legacy-save, ip6tables-nft-save, ...).
type IptablesDump struct {
	Cmd  string
	Dump string
}

// ForeignFirewall returns why setup should leave the firewall alone: an
// active firewalld, nftables rules that neither ufw nor Docker made (a
// hoster's tooling, the admin's own nftables.conf), or iptables rules on
// incoming traffic that ufw did not make, also with the legacy backend,
// whose rules nft does not show. "" when ufw may take over.
func ForeignFirewall(firewalldActive bool, nftRuleset string, iptables []IptablesDump) string {
	if firewalldActive {
		return "firewalld is active"
	}
	if t := foreignNftTables(nftRuleset); len(t) > 0 {
		return "nftables rules from another tool are loaded (" + strings.Join(t, ", ") + ")"
	}
	var cmds []string
	for _, d := range iptables {
		if foreignIptables(d.Dump) {
			cmds = append(cmds, strings.TrimSuffix(d.Cmd, "-save"))
		}
	}
	if len(cmds) > 0 {
		return "iptables rules from another tool are loaded (" + strings.Join(cmds, ", ") + ")"
	}
	return ""
}

// foreignIptables reports whether an iptables-save dump filters incoming
// traffic in a way ufw did not set up: a rule in the filter table's INPUT
// chain that does not hand over to ufw, Docker or fail2ban, or a DROP or
// REJECT policy on INPUT without ufw's chains.
func foreignIptables(dump string) bool {
	ufw := false
	for _, p := range []string{":ufw-", ":ufw6-"} {
		ufw = ufw || strings.Contains(dump, "\n"+p) || strings.HasPrefix(dump, p)
	}
	table := ""
	sc := bufio.NewScanner(strings.NewReader(dump))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if strings.HasPrefix(line, "*") {
			table = line[1:]
			continue
		}
		if table != "filter" {
			continue
		}
		if f := strings.Fields(line); len(f) >= 2 && f[0] == ":INPUT" && (f[1] == "DROP" || f[1] == "REJECT") && !ufw {
			return true
		}
		if !strings.HasPrefix(line, "-A INPUT ") {
			continue
		}
		if !knownIptablesTarget(iptablesTarget(line)) {
			return true
		}
	}
	return false
}

// iptablesTarget is the chain or target a rule jumps or goes to.
func iptablesTarget(rule string) string {
	f := strings.Fields(rule)
	for i := 0; i+1 < len(f); i++ {
		if f[i] == "-j" || f[i] == "-g" || f[i] == "--jump" || f[i] == "--goto" {
			return f[i+1]
		}
	}
	return ""
}

// knownIptablesTarget reports the chains of the tools ufw lives next to.
func knownIptablesTarget(t string) bool {
	for _, p := range []string{"ufw-", "ufw6-", "DOCKER", "f2b-", "fail2ban-"} {
		if strings.HasPrefix(t, p) {
			return true
		}
	}
	return false
}

var nftTableRe = regexp.MustCompile(`^table (\S+) (\S+) \{`)

// foreignNftTables lists the tables of `nft list ruleset` that hold rules
// and don't come from iptables (which ufw and Docker drive).
func foreignNftTables(ruleset string) []string {
	var out []string
	var table string
	rules, depth := 0, 0
	iptables := false
	sc := bufio.NewScanner(strings.NewReader(ruleset))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if depth == 0 {
			if m := nftTableRe.FindStringSubmatch(line); m != nil {
				table, rules, depth, iptables = m[1]+" "+m[2], 0, 1, false
			}
			continue
		}
		if strings.HasSuffix(line, "{") {
			depth++
			if strings.HasPrefix(line, "chain ") {
				name := strings.Fields(line)[1]
				if strings.HasPrefix(name, "ufw") || strings.HasPrefix(name, "DOCKER") || isIptablesChain(name) {
					iptables = true
				}
			}
			continue
		}
		if line == "}" {
			depth--
			if depth == 0 && rules > 0 && !iptables {
				out = append(out, table)
			}
			continue
		}
		if line != "" && !strings.HasPrefix(line, "type ") && !strings.HasPrefix(line, "policy ") &&
			!strings.HasPrefix(line, "#") && !strings.HasPrefix(line, "comment ") && !strings.HasPrefix(line, "flags ") &&
			!strings.HasPrefix(line, "elements ") {
			rules++
		}
	}
	return out
}

// isIptablesChain reports chain names iptables-nft creates in its tables.
func isIptablesChain(n string) bool {
	switch n {
	case "INPUT", "OUTPUT", "FORWARD", "PREROUTING", "POSTROUTING":
		return true
	}
	return false
}

// UFWActive reads `ufw status`.
func UFWActive(status string) bool {
	return strings.HasPrefix(strings.TrimSpace(status), "Status: active")
}

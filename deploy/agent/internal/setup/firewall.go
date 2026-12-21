package setup

import (
	"bufio"
	"regexp"
	"sort"
	"strconv"
	"strings"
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

// ForeignFirewall returns why setup should leave the firewall alone: an
// active firewalld, or nftables rules that neither ufw nor Docker made
// (a hoster's tooling, the admin's own nftables.conf). "" when ufw may
// take over.
func ForeignFirewall(firewalldActive bool, nftRuleset string) string {
	if firewalldActive {
		return "firewalld is active"
	}
	if t := foreignNftTables(nftRuleset); len(t) > 0 {
		return "nftables rules from another tool are loaded (" + strings.Join(t, ", ") + ")"
	}
	return ""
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

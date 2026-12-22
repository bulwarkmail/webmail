/**
 * The server a host signs in to (#2273): a DOMAIN_BRANDING entry's
 * `loginServerId`, the id of a JMAP_SERVERS entry. That host's sign-in page
 * offers this server only, so with OAUTH_ONLY and AUTO_SSO_ENABLED it goes
 * straight to the server's provider.
 *
 * The server is picked here, from the host the branding is matched on
 * (pickRequestHost), never from a parameter of the request. It decides what a
 * host offers; it is no access rule: the other servers stay configured, and
 * the sign-in routes still accept them by address.
 */
import type { NextRequest } from 'next/server';
import { configManager } from '@/lib/admin/config-manager';
import { matchDomainBranding, parseDomainBranding, pickRequestHost } from '@/lib/admin/domain-branding';
import { findServerById, parseJmapServers, type JmapServerEntry } from '@/lib/admin/jmap-servers';
import { logger } from '@/lib/logger';

/** Entries already logged as naming no usable server, so a page load doesn't repeat the line. */
const reported = new Set<string>();

/**
 * The server the request's host is bound to, or undefined for a host without
 * a binding. A binding to a server that isn't in the list, or that is only an
 * extra account (#1687), is logged and counts as none. Callers await
 * configManager.ensureLoaded() first.
 */
export function loginServerOfHost(request: NextRequest): JmapServerEntry | undefined {
  const entry = matchDomainBranding(
    pickRequestHost(request),
    parseDomainBranding(configManager.get<unknown>('domainBranding', [])),
  );
  if (!entry.loginServerId) return undefined;
  const server = findServerById(parseJmapServers(configManager.get<unknown>('jmapServers', [])), entry.loginServerId);
  if (server && !server.extraAccountOnly) return server;
  const key = `${entry.host} ${entry.loginServerId}`;
  if (!reported.has(key)) {
    reported.add(key);
    logger.warn('Ignoring the sign-in server of a DOMAIN_BRANDING entry: it is not a JMAP_SERVERS entry people can sign in to', {
      host: entry.host,
      loginServerId: entry.loginServerId,
    });
  }
  return undefined;
}

/**
 * Why a domainBranding value can't be saved: an entry signs in to a server
 * the list doesn't have, or to one that is only an extra account. Reads the
 * submitted value, so a malformed id is an error rather than dropped.
 */
export function loginServerProblem(domainBranding: unknown, servers: JmapServerEntry[]): string | null {
  if (!Array.isArray(domainBranding)) return null;
  for (const item of domainBranding) {
    if (!item || typeof item !== 'object') continue;
    const { host, loginServerId } = item as Record<string, unknown>;
    if (loginServerId === undefined || loginServerId === null || loginServerId === '') continue;
    const server = typeof loginServerId === 'string' ? findServerById(servers, loginServerId.trim()) : undefined;
    if (!server) return `${String(host)} signs in to the server "${String(loginServerId)}", which is not in the server list.`;
    if (server.extraAccountOnly) return `${String(host)} can't sign in to the server "${server.id}": it is only offered as an extra account.`;
  }
  return null;
}

/**
 * Why a changed server list can't be saved: it takes away a server a host is
 * bound to, and that host would then offer every other server. A binding that
 * was broken before doesn't block the list.
 */
export function boundServerProblem(domainBranding: unknown, before: JmapServerEntry[], after: JmapServerEntry[]): string | null {
  const usable = (servers: JmapServerEntry[], id: string) => {
    const server = findServerById(servers, id);
    return !!server && !server.extraAccountOnly;
  };
  for (const { host, loginServerId } of parseDomainBranding(domainBranding)) {
    if (loginServerId && usable(before, loginServerId) && !usable(after, loginServerId)) {
      return `${host} signs in to the server "${loginServerId}". Choose another sign-in server for it under Branding first.`;
    }
  }
  return null;
}

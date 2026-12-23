import { createHash } from 'node:crypto';
import { cookies } from 'next/headers';
import { configManager } from '@/lib/admin/config-manager';
import { claimValues } from '@/lib/admin/admin-groups';
import { findServerByUrl, normalizeUrl, parseJmapServers } from '@/lib/admin/jmap-servers';
import { isProviderToken } from '@/lib/oauth/provider-token';
import { configuredServer } from '@/lib/oauth/sign-in-servers';
import { fetchUserinfo } from '@/lib/oauth/userinfo';

/**
 * The groups the identity provider reports for a mail sign-in, for the admin
 * dashboard's group check (lib/admin/admin-groups.ts).
 *
 * What the provider said is kept briefly per (server, credential, claim),
 * like the mail server's answer in /api/admin/auth: the dashboard asks on
 * every navigation, and membership does not change on that timescale. Per
 * instance, so someone taken out of a group keeps the automatic sign-in for
 * up to a minute on each.
 */
const CACHE_MS = 60_000;
const CACHE_MAX = 1000;

const cache = new Map<string, { groups: string[] | null; expires: number }>();

function remember(key: string, groups: string[] | null): void {
  const now = Date.now();
  cache.delete(key);
  if (cache.size >= CACHE_MAX) {
    for (const [k, entry] of cache) if (entry.expires <= now) cache.delete(k);
  }
  while (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, { groups, expires: now + CACHE_MS });
}

/** The `jmapServers` entry `serverUrl` signs in through, or null for the configured server's own provider. */
function providerServerId(serverUrl: string): string | null {
  const own = configuredServer().serverUrl;
  if (own && normalizeUrl(own) === normalizeUrl(serverUrl)) return null;
  return findServerByUrl(parseJmapServers(configManager.get<unknown>('jmapServers', [])), serverUrl)?.id ?? null;
}

/** Whether the provider this login's server signs in at issued its token. Any other credential is never sent there. */
export async function holdsProviderToken(creds: { slot: number; serverUrl: string; authHeader: string }): Promise<boolean> {
  return isProviderToken(await cookies(), creds, providerServerId(creds.serverUrl));
}

/**
 * The groups `claim` names in the provider's userinfo answer for this
 * sign-in. An empty list: the provider answered without that claim. Null: it
 * gave no answer at all (the sign-in holds no token of the provider's, see
 * holdsProviderToken, the provider has no userinfo endpoint, or it refused
 * the token).
 *
 * Call it only for a credential the mail server accepted on a server the
 * admin configured: the token is sent to that server's provider.
 */
export async function providerGroups(
  creds: { slot: number; serverUrl: string; authHeader: string },
  claim: string,
): Promise<string[] | null> {
  if (!(await holdsProviderToken(creds))) return null;
  // Keyed on the credential itself, never on a name the caller claims.
  const credHash = createHash('sha256').update(creds.authHeader).digest('base64url');
  const key = `${normalizeUrl(creds.serverUrl)}\0${credHash}\0${claim}`;
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.groups;

  const claims = await fetchUserinfo(providerServerId(creds.serverUrl), creds.authHeader);
  const groups = claims ? claimValues(claims, claim) : null;
  remember(key, groups);
  return groups;
}

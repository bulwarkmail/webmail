// When the administrator removes a plugin, every account users connected for
// it is deleted here (vault.ts forgetPluginForAllUsers). A key or app password
// a user made on the other service for it (a Nextcloud app password) stayed
// valid there: the plugin revokes it in its onUninstall, which runs later in
// each user's browser and then has no credential left to send. A credential
// whose manifest declares `revoke` is now revoked by the server first: one
// request per stored account, with that account's own secret, to that
// account's own server, at the path the manifest names. Best effort and
// bounded: what doesn't answer in time stays valid there and the removal goes
// on.

import { logger } from '@/lib/logger';
import { observeUpstream } from '@/lib/metrics/upstream';
import { fetchPublicUrl } from '@/lib/security/url-guard';
import { authHeaderFor, credentialOrigin, privateProxyOrigins, type CredentialSpec, type UserCredentialSpec } from './credentials';
import { USER_AGENT } from './proxy';
import { connectedAccountsOfPlugin, type StoredCredential } from './vault';

/** How long one revoke may take. */
export const REVOKE_REQUEST_MS = 5_000;
/** How long all of a removal's revokes may take together. */
export const REVOKE_TOTAL_MS = 20_000;
/** Revokes sent at once. */
const REVOKE_CONCURRENCY = 4;

export interface RevokeOutcome {
  /** Accounts with a secret and a revoke the manifest declares. */
  attempted: number;
  /** The service answered with success (2xx, or 404/401: the secret is gone already). */
  revoked: number;
}

type Send = (url: string, init: RequestInit, trusted: boolean) => Promise<Response>;

const sendUpstream: Send = (url, init, trusted) => observeUpstream('plugin_proxy', async () => {
  if (trusted) return fetch(url, { ...init, redirect: 'manual' });
  return (await fetchPublicUrl(url, init as never)) as unknown as Response;
});

/** The request that revokes one stored account, or null when it can't be made. */
export function revokeRequest(spec: UserCredentialSpec, stored: StoredCredential): { url: string; init: RequestInit; trusted: boolean } | null {
  const revoke = spec.revoke;
  if (!revoke || !stored.secret) return null;
  // Only to the account's own server, and the one the manifest fixes, if any.
  const origin = credentialOrigin(stored.origin);
  if (!origin) return null;
  if (spec.origin && credentialOrigin(spec.origin) !== origin) return null;
  const auth = authHeaderFor(stored.inject, stored.secret, stored.username);
  if (!auth) return null;
  const headers: Record<string, string> = { ...(revoke.headers ?? {}), 'user-agent': USER_AGENT, [auth[0]]: auth[1] };
  const url = new URL(revoke.path, origin);
  // The secret goes to its own server only, whatever the path says.
  if (url.origin !== origin || url.username || url.password) return null;
  return {
    url: url.toString(),
    init: { method: revoke.method, headers },
    trusted: privateProxyOrigins().includes(origin),
  };
}

/**
 * Revoke on their servers the accounts users connected for `pluginId`, for
 * the credentials `credentials` (the removed plugin's manifest) declares a
 * `revoke` for. Never throws; logs counts, never a secret or an address.
 */
export async function revokeConnectedAccounts(
  pluginId: string,
  credentials: Record<string, CredentialSpec> | undefined,
  opts: { send?: Send; requestMs?: number; totalMs?: number } = {},
): Promise<RevokeOutcome> {
  const specs = Object.entries(credentials ?? {}).filter(
    (entry): entry is [string, UserCredentialSpec] => entry[1]?.scope === 'user' && !!(entry[1] as UserCredentialSpec).revoke,
  );
  if (specs.length === 0) return { attempted: 0, revoked: 0 };
  const send = opts.send ?? sendUpstream;
  const deadline = AbortSignal.timeout(opts.totalMs ?? REVOKE_TOTAL_MS);
  let accounts: Awaited<ReturnType<typeof connectedAccountsOfPlugin>>;
  try {
    accounts = await connectedAccountsOfPlugin(pluginId);
  } catch {
    return { attempted: 0, revoked: 0 };
  }
  const byId = new Map(specs);
  const work = accounts
    .map(({ credentialId, credential }) => {
      const spec = byId.get(credentialId);
      return spec ? revokeRequest(spec, credential) : null;
    })
    .filter((r): r is NonNullable<typeof r> => r !== null);
  let revoked = 0;
  let next = 0;
  const worker = async () => {
    while (next < work.length && !deadline.aborted) {
      const { url, init, trusted } = work[next++];
      try {
        const res = await send(url, { ...init, signal: AbortSignal.any([deadline, AbortSignal.timeout(opts.requestMs ?? REVOKE_REQUEST_MS)]) }, trusted);
        await res.body?.cancel().catch(() => {});
        // 401/404: the secret was revoked already (or the user deleted it on the service).
        if (res.ok || res.status === 401 || res.status === 404) revoked++;
      } catch {
        // Unreachable or too slow: that one stays valid on its server.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(REVOKE_CONCURRENCY, work.length) }, worker));
  const outcome = { attempted: work.length, revoked };
  if (work.length > 0) logger.info('Revoked connected accounts of a removed plugin on their servers', { plugin: pluginId, ...outcome });
  return outcome;
}

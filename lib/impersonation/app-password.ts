import { fetchJmapSession, postJmap, rebaseApiUrl, type JmapInvocation } from '@/lib/stalwart/jmap-api';
import { logger } from '@/lib/logger';
import { utcDate } from '@/lib/utc-date';
import { isRecord } from '@/lib/is-record';

const STALWART_USING = ['urn:ietf:params:jmap:core', 'urn:stalwart:jmap'];

/**
 * How long an impersonation handoff stays valid. Stalwart enforces it through
 * the app password's `expiresAt`, so the session ends even if the browser
 * keeps the cookie alive.
 */
export const IMPERSONATION_SESSION_TTL_SEC = 8 * 60 * 60;

/** Every impersonation app password's description starts with this. */
export const IMPERSONATION_DESCRIPTION_PREFIX = 'Support session ';

export class ImpersonationCredentialError extends Error {
  /** The HTTP status of Stalwart's answer, when it answered with an error status. */
  readonly status?: number;

  /**
   * The JMAP error type (`overQuota`, `forbidden`, ...), when Stalwart named
   * one. Callers branch on this instead of the description, which differs
   * between releases.
   */
  readonly type?: string;

  constructor(message: string, status?: number, type?: string) {
    super(message);
    this.name = 'ImpersonationCredentialError';
    if (status !== undefined) this.status = status;
    if (type !== undefined) this.type = type;
  }
}

export interface ImpersonationCredential {
  id: string;
  secret: string;
  expiresAt: string;
}

/** Basic auth header for Stalwart master-user login as `mailbox`. */
export function masterAuthHeader(mailbox: string, masterUser: string, masterPassword: string): string {
  return `Basic ${Buffer.from(`${mailbox}%${masterUser}:${masterPassword}`).toString('base64')}`;
}

function pickAccountId(primaryAccounts: Record<string, string> | undefined): string | null {
  if (!primaryAccounts) return null;
  return (
    primaryAccounts['urn:ietf:params:jmap:mail'] ??
    primaryAccounts['urn:stalwart:jmap'] ??
    Object.values(primaryAccounts)[0] ??
    null
  );
}

async function callStalwart(
  serverUrl: string,
  authHeader: string,
  methodCall: JmapInvocation,
  trusted = true,
): Promise<Record<string, unknown>> {
  const session = await fetchJmapSession(serverUrl, authHeader, { trusted });
  const accountId = pickAccountId(session?.primaryAccounts);
  if (!session || !accountId) {
    throw new ImpersonationCredentialError('Could not open the target mailbox with the master credential');
  }
  const apiUrl = rebaseApiUrl(session, serverUrl) ?? `${serverUrl}/jmap/`;
  const [method, args, callId] = methodCall;
  const response = await postJmap(
    apiUrl,
    authHeader,
    JSON.stringify({ using: STALWART_USING, methodCalls: [[method, { accountId, ...args }, callId]] }),
    { trusted },
  );
  if (!response.ok) {
    throw new ImpersonationCredentialError(`Stalwart answered HTTP ${response.status}`, response.status);
  }
  const data = (await response.json()) as { methodResponses?: JmapInvocation[] };
  const result = data.methodResponses?.[0];
  if (!result || result[0] === 'error') {
    const detail = result?.[1] as { type?: string; description?: string } | undefined;
    throw new ImpersonationCredentialError(detail?.description || detail?.type || 'Unexpected JMAP response', undefined, detail?.type);
  }
  return result[1];
}

/**
 * Create an app password on the mailbox `authHeader` opens. Without
 * `expiresAt` it lives until the user deletes it. Without `permissions` it
 * has the account's rights; with them only those (Stalwart's `Replace`; it
 * refuses any the account lacks). `trusted` is false for a user-chosen
 * server, which must be reached through the rebinding-safe fetch.
 */
export async function createAppPassword(opts: {
  serverUrl: string;
  authHeader: string;
  description: string;
  expiresAt?: string;
  permissions?: Record<string, true>;
  trusted?: boolean;
}): Promise<{ id: string; secret: string }> {
  const result = await callStalwart(
    opts.serverUrl,
    opts.authHeader,
    [
      'x:AppPassword/set',
      {
        create: {
          imp: {
            description: opts.description,
            ...(opts.expiresAt ? { expiresAt: opts.expiresAt } : {}),
            ...(opts.permissions ? { permissions: { '@type': 'Replace', permissions: opts.permissions } } : {}),
          },
        },
      },
      '0',
    ],
    opts.trusted ?? true,
  );
  const created = (result.created as Record<string, { id?: string; secret?: string }> | undefined)?.imp;
  if (!created?.id || !created.secret) {
    const failed = (result.notCreated as Record<string, { type?: string; description?: string }> | undefined)?.imp;
    throw new ImpersonationCredentialError(failed?.description || failed?.type || 'App password was not created', undefined, failed?.type);
  }
  if (opts.permissions) await keepOnlyIfLimited({ ...opts, id: created.id, permissions: opts.permissions });
  return { id: created.id, secret: created.secret };
}

/**
 * Read back what Stalwart made, and delete it again unless it is limited to
 * the permissions asked for. A server that ignored `permissions` (an older
 * release) would otherwise hand out the account's full rights unnoticed.
 */
async function keepOnlyIfLimited(opts: {
  serverUrl: string;
  authHeader: string;
  id: string;
  permissions: Record<string, true>;
  trusted?: boolean;
}): Promise<void> {
  let limited = false;
  try {
    const result = await callStalwart(
      opts.serverUrl,
      opts.authHeader,
      ['x:AppPassword/get', { ids: [opts.id], properties: ['permissions'] }, '0'],
      opts.trusted ?? true,
    );
    const item = (result.list as { id?: string; permissions?: unknown }[] | undefined)?.find((p) => p.id === opts.id);
    limited = isLimitedTo(item?.permissions, opts.permissions);
  } catch {
    // Not readable is not known to be limited.
  }
  if (limited) return;
  try {
    await deleteAppPassword({ serverUrl: opts.serverUrl, authHeader: opts.authHeader, id: opts.id, trusted: opts.trusted });
  } catch {
    // Reported below; the user can still delete it under Settings → Security.
  }
  throw new ImpersonationCredentialError('The mail server did not limit the app password to the permissions asked for');
}

/**
 * `Replace` with no permission beyond those asked for (Stalwart may grant
 * fewer, never more). Only the shape asked for counts: a map of permission
 * names to true or false, and nothing beside it. Anything else may mean
 * rights this cannot read, so it is not limited.
 */
function isLimitedTo(stored: unknown, asked: Record<string, true>): boolean {
  if (!isRecord(stored)) return false;
  const { '@type': type, permissions, ...rest } = stored;
  if (type !== 'Replace' || Object.keys(rest).length > 0 || !isRecord(permissions)) return false;
  return Object.entries(permissions).every(([name, on]) => on === false || (on === true && asked[name] === true));
}

/** Delete an app password on the mailbox `authHeader` opens. */
export async function deleteAppPassword(opts: {
  serverUrl: string;
  authHeader: string;
  id: string;
  trusted?: boolean;
}): Promise<void> {
  const result = await callStalwart(
    opts.serverUrl,
    opts.authHeader,
    ['x:AppPassword/set', { destroy: [opts.id] }, '0'],
    opts.trusted ?? true,
  );
  const destroyed = result.destroyed as string[] | undefined;
  if (!destroyed?.includes(opts.id)) {
    const failed = (result.notDestroyed as Record<string, { type?: string; description?: string }> | undefined)?.[opts.id];
    throw new ImpersonationCredentialError(failed?.description || failed?.type || 'App password was not deleted');
  }
}

/**
 * Use the master credential server-side, once, to create an expiring app
 * password on the target mailbox. The browser only ever receives this app
 * password: it opens that one mailbox and stops working at `expiresAt`,
 * while the master password signs in as every mailbox and never expires.
 */
export async function mintImpersonationCredential(opts: {
  serverUrl: string;
  mailbox: string;
  masterUser: string;
  masterPassword: string;
  description: string;
  now?: Date;
}): Promise<ImpersonationCredential> {
  const now = opts.now ?? new Date();
  const expiresAt = utcDate(new Date(now.getTime() + IMPERSONATION_SESSION_TTL_SEC * 1000));
  const authHeader = masterAuthHeader(opts.mailbox, opts.masterUser, opts.masterPassword);
  await pruneExpiredImpersonationCredentials(opts.serverUrl, authHeader, now);
  try {
    const created = await createImpersonationAppPassword(opts.serverUrl, authHeader, opts.description, expiresAt);
    return { ...created, expiresAt };
  } catch (error) {
    // Stalwart may have created it all the same (an answer that couldn't be
    // read, say), and nothing would ever delete it: find it by its description,
    // which names this handoff alone.
    await deleteByDescription(opts.serverUrl, authHeader, opts.description);
    throw error;
  }
}

/**
 * Create the handoff's app password. Stalwart counts every stored app
 * password against the mailbox's limit, including the ones still inside
 * their 8 hours, and answers `overQuota`. The oldest live impersonation
 * password (this prefix, earliest `expiresAt`) is deleted and the create is
 * tried once more: that ends the oldest handoff of this mailbox instead of
 * refusing the new one. The user's own app passwords are never touched. When
 * they alone fill the slots, the retry fails the same way and the handoff
 * says so. The tab that lost its password already stops at the "sign in
 * again" notice (#2550) and does not reload (#2805).
 */
async function createImpersonationAppPassword(
  serverUrl: string,
  authHeader: string,
  description: string,
  expiresAt: string,
): Promise<{ id: string; secret: string }> {
  try {
    return await createAppPassword({ serverUrl, authHeader, description, expiresAt });
  } catch (error) {
    if (!isOverQuota(error)) throw error;
    const freed = await deleteOldestLiveImpersonationCredential(serverUrl, authHeader);
    if (!freed) throw appPasswordLimit();
    try {
      return await createAppPassword({ serverUrl, authHeader, description, expiresAt });
    } catch (again) {
      if (isOverQuota(again)) throw appPasswordLimit();
      throw again;
    }
  }
}

function isOverQuota(error: unknown): boolean {
  return error instanceof ImpersonationCredentialError && error.type === 'overQuota';
}

/** The user's own app passwords fill the slots; nothing of ours can be freed. */
function appPasswordLimit(): ImpersonationCredentialError {
  return new ImpersonationCredentialError('The mailbox has reached its app password limit', undefined, 'overQuota');
}

/**
 * Delete the oldest impersonation app password that is still inside its 8
 * hours. Only a description with this module's prefix counts, and the one
 * whose `expiresAt` comes first. False when there is none, or it could not
 * be deleted: the user's own app passwords stay either way.
 */
async function deleteOldestLiveImpersonationCredential(serverUrl: string, authHeader: string): Promise<boolean> {
  try {
    const result = await callStalwart(serverUrl, authHeader, ['x:AppPassword/get', { ids: null }, '0']);
    const list = (result.list as { id?: string; description?: string; expiresAt?: string }[] | undefined) ?? [];
    const oldest = list
      .filter((p) => p.id && p.description?.startsWith(IMPERSONATION_DESCRIPTION_PREFIX) && p.expiresAt && !Number.isNaN(Date.parse(p.expiresAt)))
      .sort((a, b) => Date.parse(a.expiresAt as string) - Date.parse(b.expiresAt as string))[0];
    if (!oldest?.id) return false;
    await deleteAppPassword({ serverUrl, authHeader, id: oldest.id });
    return true;
  } catch {
    return false;
  }
}

/** Delete the mailbox's app passwords that carry exactly `description`. Best effort. */
async function deleteByDescription(serverUrl: string, authHeader: string, description: string): Promise<void> {
  try {
    const result = await callStalwart(serverUrl, authHeader, ['x:AppPassword/get', { ids: null }, '0']);
    const list = (result.list as { id?: string; description?: string }[] | undefined) ?? [];
    const ids = list.filter((p) => p.id && p.description === description).map((p) => p.id as string);
    if (ids.length > 0) await callStalwart(serverUrl, authHeader, ['x:AppPassword/set', { destroy: ids }, '0']);
  } catch (error) {
    // Expires on its own (expiresAt), and carries the handoff's description.
    // A fixed text and the status only: the error can quote Stalwart's answer.
    logger.warn('Impersonation app password not deleted after a failed hand-off; it expires on its own', {
      status: error instanceof ImpersonationCredentialError && error.status !== undefined ? error.status : null,
    });
  }
}

/**
 * Delete the mailbox's own expired impersonation app passwords. Stalwart keeps
 * an app password after its `expiresAt` and counts it against the mailbox's
 * limit (5 by default), so a mailbox opened that many times through the
 * handoff could never be opened again. Only passwords this module made, by
 * their description, and only expired ones go: the user's own app passwords
 * and a session still running are never touched. Best effort: a failure here
 * leaves the handoff to try as before.
 */
async function pruneExpiredImpersonationCredentials(serverUrl: string, authHeader: string, now: Date): Promise<void> {
  try {
    const result = await callStalwart(serverUrl, authHeader, ['x:AppPassword/get', { ids: null }, '0']);
    const list = (result.list as { id?: string; description?: string; expiresAt?: string }[] | undefined) ?? [];
    const expired = list
      .filter((p) => p.id && p.description?.startsWith(IMPERSONATION_DESCRIPTION_PREFIX))
      .filter((p) => p.expiresAt && Date.parse(p.expiresAt) <= now.getTime())
      .map((p) => p.id as string);
    if (expired.length > 0) {
      await callStalwart(serverUrl, authHeader, ['x:AppPassword/set', { destroy: expired }, '0']);
    }
  } catch {
    // The create below reports anything that matters.
  }
}

/** Best-effort revocation of a credential minted by {@link mintImpersonationCredential}. */
export async function revokeImpersonationCredential(opts: {
  serverUrl: string;
  mailbox: string;
  masterUser: string;
  masterPassword: string;
  id: string;
}): Promise<void> {
  await callStalwart(
    opts.serverUrl,
    masterAuthHeader(opts.mailbox, opts.masterUser, opts.masterPassword),
    ['x:AppPassword/set', { destroy: [opts.id] }, '0'],
  );
}

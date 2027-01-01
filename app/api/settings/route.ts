import { NextRequest, NextResponse } from 'next/server';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { cookies } from 'next/headers';
import { logger } from '@/lib/logger';
import { loggableError } from '@/lib/oauth/answer-summary';
import { decryptSession, sessionAuthHeader } from '@/lib/auth/crypto';
import { sessionCookieName } from '@/lib/auth/session-cookie';
import { readCurrentStalwartAuthContext, rememberedSessionPastMaxAge } from '@/lib/stalwart/auth-context';
import { updateUserSettings, loadUserSettings, deleteUserSettings, storedSettingsBytes, takeOverSettings } from '@/lib/settings-sync';
import { SETTINGS_MAX_BYTES, SettingsTooLargeError, boundStoredSettings } from '@/lib/settings-sync-limits';
import { isTrustedJmapServerUrl } from '@/lib/stalwart/server-fetch';
import { readBodyCapped } from '@/lib/security/capped-body';
import { configManager } from '@/lib/admin/config-manager';
import { resolvePolicy } from '@/lib/admin/policy-scopes';
import { toastDurationAtLeast } from '@/lib/accessibility-settings';
import { hasSessionSecret } from '@/lib/auth/session-secret';
import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { mergeStoredTemplates } from '@/lib/template-merge';
import { mergeStoredSubscriptions } from '@/lib/calendar-subscription-sync';
import { mergeStoredSettingStamps } from '@/lib/settings-sync-stamps';
import { mergeStoredPluginSync } from '@/lib/plugin-sync';
import { mergeStoredDismissedDuplicates } from '@/lib/contacts/not-duplicates';
import { storedDataUnavailableResponse } from '@/lib/stored-data-errors';
import { storedName } from '@/lib/auth/stored-name';
import { policyAddress, type StoredLogin } from '@/lib/auth/policy-address';
import { slotLoginLiveness } from '@/lib/stalwart/credentials';
import { withoutTrailingSlashes } from '@/lib/http-url';
import { readJsonBody } from '@/lib/api/json-body';
import { invalidJsonBody } from '@/lib/api/responses';
import { noStore } from '@/lib/api/no-store';
import { envFlag } from '@/lib/env-flag';

/** The most a save may send, for an account whose stored settings are over the limit already. */
const OVERSIZE_SAVE_MAX_BYTES = 32 * 1024 * 1024;
/** Room for the names around the settings in a save. */
const SAVE_ENVELOPE_BYTES = 64 * 1024;

const tooLarge = () => NextResponse.json({ error: 'Settings are too large' }, { status: 413 });

function classifyError(error: unknown): { message: string; status: number } {
  const code = (error as NodeJS.ErrnoException).code;
  const msg = error instanceof Error ? error.message : 'Unknown error';

  switch (code) {
    case 'EACCES':
    case 'EPERM':
      return {
        message: 'Write permission denied on settings data directory. Check filesystem permissions for the SETTINGS_DATA_DIR (or data/settings/).',
        status: 500,
      };
    case 'EROFS':
      return {
        message: 'Filesystem is read-only. Settings cannot be saved. Ensure the data directory is on a writable volume.',
        status: 500,
      };
    case 'ENOSPC':
      return {
        message: 'No disk space available to save settings.',
        status: 507,
      };
    case 'ENOENT':
      return {
        message: 'Settings data directory does not exist and could not be created. Check SETTINGS_DATA_DIR configuration.',
        status: 500,
      };
    default:
      if (msg.includes('SESSION_SECRET')) {
        return {
          message: 'Server configuration error: SESSION_SECRET is not set.',
          status: 500,
        };
      }
      // The message stays in the log: it can quote what it failed on.
      return {
        message: 'Internal server error',
        status: 500,
      };
  }
}

function isEnabled(): boolean {
  const flagOn =
    envFlag('SETTINGS_SYNC_ENABLED') === true ||
    configManager.get<boolean>('settingsSyncEnabled', false);
  return flagOn && hasSessionSecret();
}

/**
 * The server address settings are stored under. Identity matching ignores
 * trailing slashes, so every extra one would key another blob of up to
 * SETTINGS_MAX_BYTES on disk. Clients send the address with or without a
 * single slash, and both keep the key they have always had.
 */
function storageServerUrl(url: string): string {
  return url.replace(/\/{2,}$/, '/');
}

interface VerifiedIdentity {
  /** What the settings are filed under (storedName); null keeps none for this sign-in. */
  name: string | null;
  login: StoredLogin;
}

/**
 * Verify identity against session cookies across all account slots.
 * With multi-account, the requesting account may be on any slot.
 * Checks both basic-auth session cookies and stalwart auth context cookies
 * (used by OAuth/SSO and TOTP-upgraded sessions).
 * Returns the sign-in with the name to key the settings on, or null when no
 * cookie matches. That name is the mail server's own (lib/auth/stored-name.ts):
 * a Bearer login may claim a bare local part or any address of its account,
 * and must not share the settings of somebody else who has it.
 *
 * A cookie counts only while the mail server still takes the password or
 * token in it (GHSA-pgpj-r2xr-985r): a revoked app password ends the
 * settings access it signed in to. When the server can't be asked, the
 * answer is 'unreachable' rather than a match or a mismatch.
 */
async function verifyIdentity(request: NextRequest, username: string, serverUrl: string): Promise<VerifiedIdentity | null | 'unreachable'> {
  const cookieStore = await cookies();
  const normalizedServerUrl = withoutTrailingSlashes(serverUrl);
  let unreachable = false;
  const identified = async (login: StoredLogin, slot: number): Promise<VerifiedIdentity | null> => {
    const stored = await storedName({ ...login, slot }, request);
    if (stored === 'unavailable') {
      unreachable = true;
      return null;
    }
    if (stored) await takeOverSettings(stored.name, stored.earlier, storageServerUrl(serverUrl));
    return { name: stored?.name ?? null, login };
  };

  for (let slot = 0; slot < MAX_ACCOUNT_SLOTS; slot++) {
    // The context cookie first: it is the one that knows the account name,
    // and every sign-in path that writes the session cookie writes it too.
    // Neither counts once its session is past the maximum session length.
    const ctx = await readCurrentStalwartAuthContext(cookieStore, slot, request);
    if (ctx && ctx.username === username && withoutTrailingSlashes(ctx.serverUrl) === normalizedServerUrl) {
      const liveness = await slotLoginLiveness(request, cookieStore, slot, ctx);
      if (liveness === 'valid') {
        const identity = await identified(ctx, slot);
        if (identity) return identity;
      }
      if (liveness === 'unreachable') unreachable = true;
      continue;
    }

    // Remember-me session cookie without a context (older sign-ins). A
    // password login proves exactly the claimed name; a token login may have
    // claimed a bare local part that only the context could resolve, so it
    // does not key anything on its own.
    const token = cookieStore.get(sessionCookieName(slot))?.value;
    if (token) {
      const session = decryptSession(token);
      if (session && session.username === username && withoutTrailingSlashes(session.serverUrl) === normalizedServerUrl) {
        if ('token' in session && session.token && !username.includes('@')) continue;
        if (await rememberedSessionPastMaxAge(session, request)) continue;
        const login = { ...session, authHeader: sessionAuthHeader(session) };
        const liveness = await slotLoginLiveness(request, cookieStore, slot, login);
        if (liveness === 'valid') {
          const identity = await identified(login, slot);
          if (identity) return identity;
        }
        if (liveness === 'unreachable') unreachable = true;
      }
    }
  }

  // No matching session found (or no cookies at all) → reject
  return unreachable ? 'unreachable' : null;
}

/**
 * How large a save this browser may send. A save carries the whole blob, so
 * an account that is over the limit already may send as much as it has
 * stored, to get back under it (boundStoredSettings); only a save that says
 * it is that large has its sign-ins looked at for that.
 */
async function saveLimit(request: NextRequest): Promise<number> {
  if (Number(request.headers.get('content-length') ?? 0) <= SETTINGS_MAX_BYTES) return SETTINGS_MAX_BYTES;
  const cookieStore = await cookies();
  let largest = 0;
  for (let slot = 0; slot < MAX_ACCOUNT_SLOTS; slot++) {
    const context = await readCurrentStalwartAuthContext(cookieStore, slot, request);
    const token = cookieStore.get(sessionCookieName(slot))?.value;
    const session = token ? decryptSession(token) : null;
    const logins = [context, session && { ...session, authHeader: sessionAuthHeader(session) }].filter((login) => login !== null);
    for (const login of logins) {
      const stored = await storedName({ ...login, slot }, request);
      if (!stored || stored === 'unavailable') continue;
      const server = withoutTrailingSlashes(login.serverUrl);
      for (const key of [server, `${server}/`]) {
        for (const name of [stored.name, ...stored.earlier]) largest = Math.max(largest, await storedSettingsBytes(name, key));
      }
    }
  }
  return largest > SETTINGS_MAX_BYTES ? Math.min(largest + SAVE_ENVELOPE_BYTES, OVERSIZE_SAVE_MAX_BYTES) : SETTINGS_MAX_BYTES;
}

function identityFailure(result: 'unreachable' | null): NextResponse {
  return result === 'unreachable'
    ? NextResponse.json({ error: 'Mail server unavailable' }, { status: 503 })
    : NextResponse.json({ error: 'Identity mismatch' }, { status: 403 });
}

const syncDisabled = () => NextResponse.json({ error: 'Settings sync is disabled' }, { status: 404 });

export const GET = noStore(async function GET(request: NextRequest) {
  if (!isEnabled()) return syncDisabled();

  const username = request.headers.get('x-settings-username');
  const serverUrl = request.headers.get('x-settings-server');
  if (!username || !serverUrl) {
    return NextResponse.json({ error: 'Missing identity headers' }, { status: 400 });
  }

  try {
    const identity = await verifyIdentity(request, username, serverUrl);
    if (!identity || identity === 'unreachable') return identityFailure(identity);
    const { name } = identity;
    if (name === null) return syncDisabled();
    const settings = await loadUserSettings(name, storageServerUrl(serverUrl));
    return NextResponse.json({ settings: settings || null });
  } catch (error) {
    const message = loggableError(error);
    const code = (error as NodeJS.ErrnoException).code;
    logger.error('Settings load error', { error: message, code });
    const unavailable = storedDataUnavailableResponse(error);
    if (unavailable) return unavailable;
    const classified = classifyError(error);
    return NextResponse.json({ error: classified.message }, { status: classified.status });
  }
});

export const POST = noStore(async function POST(request: NextRequest) {
  // CSRF gate (GHSA-9mvj-98f5-9q6g): this handler acts with the caller's
  // session cookie, which SameSite=Lax still sends from a same-site page.
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  if (!isEnabled()) {
    return NextResponse.json({ error: 'Settings sync is disabled' }, { status: 404 });
  }

  try {
    // One settings blob per account, read back on every sync: bound the
    // request before parsing, the way the account archive is, and what is
    // stored of it below.
    const bytes = await readBodyCapped(request, await saveLimit(request));
    if (!bytes) return tooLarge();
    let body;
    try {
      body = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return invalidJsonBody();
    }
    if (body == null) return invalidJsonBody();
    const { username, serverUrl, settings } = body;
    if (!username || !serverUrl || !settings) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }

    if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) {
      return NextResponse.json({ error: 'Settings must be an object' }, { status: 400 });
    }

    const identity = await verifyIdentity(request, username, serverUrl);
    if (!identity || identity === 'unreachable') return identityFailure(identity);
    const { name } = identity;
    if (name === null) return syncDisabled();

    // Enforce admin policy - strip locked settings so users can't override them
    await configManager.ensureLoaded();
    // With the domain scopes of the account's own address applied; group scopes need the
    // account's session, which only the client has, so the client enforces those.
    const everyones = configManager.getPolicy();
    // A login at a server the user typed gets no scopes (signedInIdentity), so none lock its settings.
    const scoped = !!everyones.scopes?.length && await isTrustedJmapServerUrl(identity.login.serverUrl);
    const email = scoped ? await policyAddress(identity.login, request) : '';
    const policy = resolvePolicy(everyones, { email, groups: [] }).policy;
    const filteredSettings = { ...settings };
    for (const key of Object.keys(filteredSettings)) {
      const restriction = policy.restrictions[key];
      if (!restriction) continue;
      if (restriction.locked) {
        delete filteredSettings[key];
        continue;
      }
      const value = filteredSettings[key];
      if (restriction.allowedValues && restriction.allowedValues.length > 0) {
        if (!restriction.allowedValues.includes(value)) {
          delete filteredSettings[key];
        }
      }
      if (typeof value === 'number') {
        // For notifications 0 is "until closed", longer than any minimum.
        const longEnough = restriction.min === undefined
          || (key === 'toastDuration' ? toastDurationAtLeast(value, restriction.min) : value >= restriction.min);
        if (!longEnough) {
          delete filteredSettings[key];
        }
        if (restriction.max !== undefined && value > restriction.max) {
          delete filteredSettings[key];
        }
      }
    }

    // Templates and iCal subscriptions are merged into the stored blob rather
    // than replaced, so a stale tab or device cannot drop ones another added.
    // A setting changed later on another device keeps that value (per-setting
    // stamps). In one step against what is stored now: two saves at once (two
    // tabs, two replicas) each keep the other's additions.
    await updateUserSettings(
      name,
      storageServerUrl(serverUrl),
      (stored) => boundStoredSettings(stored, mergeStoredDismissedDuplicates(
        stored,
        mergeStoredPluginSync(stored, mergeStoredSubscriptions(
          stored,
          mergeStoredTemplates(stored, mergeStoredSettingStamps(stored, filteredSettings)),
        )),
      )),
    );
    return NextResponse.json({ ok: true });
  } catch (error) {
    // Nothing was written: what is stored stays.
    if (error instanceof SettingsTooLargeError) return tooLarge();
    const message = loggableError(error);
    const code = (error as NodeJS.ErrnoException).code;
    logger.error('Settings save error', { error: message, code });
    // Stored settings that don't decrypt, or no store: write nothing, so
    // the user's real settings survive and the client keeps its copy.
    const unavailable = storedDataUnavailableResponse(error);
    if (unavailable) return unavailable;
    const classified = classifyError(error);
    return NextResponse.json({ error: classified.message }, { status: classified.status });
  }
});

export const DELETE = noStore(async function DELETE(request: NextRequest) {
  // CSRF gate (GHSA-9mvj-98f5-9q6g): this handler acts with the caller's
  // session cookie, which SameSite=Lax still sends from a same-site page.
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  if (!isEnabled()) {
    return NextResponse.json({ error: 'Settings sync is disabled' }, { status: 404 });
  }

  try {
    const json = await readJsonBody(request);
    if (json == null) return invalidJsonBody();
    const { username, serverUrl } = json;
    if (!username || !serverUrl) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }

    const identity = await verifyIdentity(request, username, serverUrl);
    if (!identity || identity === 'unreachable') return identityFailure(identity);
    if (identity.name === null) return syncDisabled();

    await deleteUserSettings(identity.name, storageServerUrl(serverUrl));
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = loggableError(error);
    const code = (error as NodeJS.ErrnoException).code;
    logger.error('Settings delete error', { error: message, code });
    const unavailable = storedDataUnavailableResponse(error);
    if (unavailable) return unavailable;
    const classified = classifyError(error);
    return NextResponse.json({ error: classified.message }, { status: classified.status });
  }
});

import { NextRequest, NextResponse } from 'next/server';
import { configManager } from '@/lib/admin/config-manager';
import { requireAdminAuth, getClientIP } from '@/lib/admin/session';
import { auditLog } from '@/lib/admin/audit';
import { CONFIG_ENV_MAP, SENSITIVE_CONFIG_KEYS } from '@/lib/admin/types';
import { parseJmapServers, redactJmapServersForAdmin, withStoredClientSecrets } from '@/lib/admin/jmap-servers';
import { parseDomainBranding } from '@/lib/admin/domain-branding';
import { boundServerProblem, loginServerProblem } from '@/lib/admin/login-server';
import { ADMIN_ACCOUNTS_INVALID_MESSAGE, configuredServerUrls, sanitizeAdminAccounts } from '@/lib/admin/admin-accounts';
import { ADMIN_GROUP_MAX_LENGTH, ADMIN_GROUPS_INVALID_MESSAGE, sanitizeAdminGroups } from '@/lib/admin/admin-groups';
import { isAdminPasswordLoginOn, mailWayInProblem, wayInProblem } from '@/lib/admin/sign-in-options';
import { initAdminPassword, isAdminEnabled } from '@/lib/admin/password';
import { hasSessionSecret } from '@/lib/auth/session-secret';
import { configWriteErrorResponse } from '@/lib/admin/config-read-only-response';
import { checkExtensionDirectoryUrl } from '@/lib/admin/directory-url';
import { parseNoThirdPartyEnv } from '@/lib/third-party-mode';
import { invalidTrustedAuthservIds } from '@/lib/trusted-authserv';
import { checkThemeFonts } from '@/lib/theme-fonts';
import { readJsonBody } from '@/lib/api/json-body';
import { internalServerError, invalidJsonBody } from '@/lib/api/responses';
import { parseHttpUrl } from '@/lib/http-url';
import { serversWithoutClientSecret } from '@/lib/oauth/token-exchange';
import { isTokenAuthMethod, TOKEN_AUTH_METHODS } from '@/lib/oauth/client-auth';

// Strings that count as "no real secret configured" - used so the dashboard
// can warn about a placeholder session secret without us ever returning the
// raw value to the client.
const SENSITIVE_PLACEHOLDERS = new Set(['your-secret-key-here']);

/** The settings that decide who gets into the dashboard (lib/admin/sign-in-options.ts wayInProblem). */
const WAY_IN_KEYS = ['adminPasswordLogin', 'stalwartAdminAccess', 'allowCustomJmapEndpoint'] as const;

/** The settings a mail account's own way in hangs on (lib/admin/sign-in-options.ts mailWayInProblem). */
const MAIL_WAY_IN_KEYS = ['allowCustomJmapEndpoint', 'jmapServerUrl', 'jmapServers'] as const;

/**
 * Turning off Stalwart admin auto-login without a Bulwark admin password
 * would leave the dashboard with no way in at all (#870).
 */
async function stalwartAccessProblem(mode: unknown): Promise<string | null> {
  if (mode === 'auto') return null;
  await initAdminPassword();
  if (isAdminEnabled()) return null;
  return 'Set an admin password (ADMIN_PASSWORD) before restricting Stalwart admin access, or the dashboard would become unreachable.';
}

/**
 * A mail account's session ends when its server is no longer configured
 * or mail accounts stop counting; without an admin password that would
 * leave nobody to undo the change.
 */
async function ownWayInProblem(session: { slot?: number; server?: string }, after: (key: string) => unknown): Promise<string | null> {
  if (session.slot === undefined) return null;
  await initAdminPassword();
  if (isAdminEnabled() && isAdminPasswordLoginOn()) return null;
  return mailWayInProblem({
    customEndpoints: after('allowCustomJmapEndpoint'),
    serverUrls: configuredServerUrls(after('jmapServerUrl'), after('jmapServers')),
    sessionServer: session.server,
  });
}

/** Why the server list can't become `next`: a domain signs in to a server it takes away. */
function serverListProblem(next: unknown): string | null {
  return boundServerProblem(
    configManager.get<unknown>('domainBranding', []),
    parseJmapServers(configManager.get<unknown>('jmapServers', [])),
    parseJmapServers(next),
  );
}

/** A key of the settings map itself, never one it inherits (`constructor`, `__proto__`). */
function isConfigKey(key: string): boolean {
  return Object.hasOwn(CONFIG_ENV_MAP, key);
}

/**
 * The session secret is the key behind every session cookie and the
 * synced-settings encryption. The dashboard hides its value for a reason;
 * letting an admin session replace it with a value of its choosing would
 * hand that session the key, and removing it would sign everyone out and
 * orphan everything sealed with it. Only the setup wizard writes it, before
 * any session exists.
 */
const SESSION_SECRET_REFUSED = 'sessionSecret cannot be changed from the dashboard. Set SESSION_SECRET in the environment instead.';

/**
 * GET /api/admin/config - Get full config with sources (admin-protected)
 *
 * Sensitive keys (sessionSecret, oauthClientSecret) are returned with
 * `value` omitted and a `hasValue` boolean instead. An admin session is
 * enough to read every other config knob; the secrets themselves stay on
 * the server so that an XSS or session-theft can't lift them in one
 * request and forge admin/user session cookies offline.
 */
export async function GET(request: NextRequest) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;

    await configManager.ensureLoaded();
    const config = configManager.getAllWithSources();

    const safe: Record<string, { value?: unknown; source: 'admin' | 'env' | 'default'; hasValue?: boolean }> = {};
    for (const [key, entry] of Object.entries(config)) {
      if (SENSITIVE_CONFIG_KEYS.has(key)) {
        const v = entry.value;
        const hasValue =
          (typeof v === 'string' && v.length > 0 && !SENSITIVE_PLACEHOLDERS.has(v)) ||
          // Nothing configured, but the secret generated on first start is there.
          (key === 'sessionSecret' && entry.source === 'default' && hasSessionSecret());
        safe[key] = { source: entry.source, hasValue };
      } else if (key === 'jmapServers') {
        // Per-server OAuth client secrets are secrets like the global one.
        const needsSecret = new Set(serversWithoutClientSecret().map((server) => server.id));
        safe[key] = {
          source: entry.source,
          value: redactJmapServersForAdmin(parseJmapServers(entry.value))
            .map((server) => (needsSecret.has(server.id) ? { ...server, oauth: { ...server.oauth, needsClientSecret: true } } : server)),
        };
      } else {
        safe[key] = entry;
      }
    }

    return NextResponse.json(safe, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return internalServerError('Admin config read error', error);
  }
}

/**
 * PATCH /api/admin/config - Update config overrides (admin-protected)
 */
export async function PATCH(request: NextRequest) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;

    const ip = getClientIP(request);
    const updates = await readJsonBody(request);
    if (updates === undefined) return invalidJsonBody();

    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
      return NextResponse.json({ error: 'Request body must be an object' }, { status: 400 });
    }

    // Validate keys
    const invalidKeys = Object.keys(updates).filter(k => !isConfigKey(k));
    if (invalidKeys.length > 0) {
      return NextResponse.json({ error: `Unknown config keys: ${invalidKeys.join(', ')}` }, { status: 400 });
    }

    if (Object.hasOwn(updates, 'sessionSecret')) {
      return NextResponse.json({ error: SESSION_SECRET_REFUSED }, { status: 400 });
    }

    // The directory is fetched server-side on the admin's behalf and its JSON
    // handed back, so it must not name an internal host (lib/admin/directory-url.ts).
    if ('extensionDirectoryUrl' in updates) {
      const problem = await checkExtensionDirectoryUrl(updates.extensionDirectoryUrl);
      if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    }

    // The no-third-party switch is fail-closed: an "on" from the environment
    // can't be undone from the panel (lib/admin/third-party-mode.ts).
    if ('noThirdPartyTraffic' in updates) {
      if (typeof updates.noThirdPartyTraffic !== 'boolean') {
        return NextResponse.json({ error: 'noThirdPartyTraffic must be true or false' }, { status: 400 });
      }
      if (!updates.noThirdPartyTraffic && parseNoThirdPartyEnv(process.env.NO_THIRD_PARTY_TRAFFIC)) {
        return NextResponse.json({ error: 'NO_THIRD_PARTY_TRAFFIC is set in the environment; change it there.' }, { status: 409 });
      }
    }

    // Trusted mail servers are matched exactly: an entry that isn't a
    // hostname (a wildcard, a typo with a space) would trust nothing.
    if ('trustedAuthservIds' in updates) {
      if (typeof updates.trustedAuthservIds !== 'string') {
        return NextResponse.json({ error: 'trustedAuthservIds must be a comma-separated list of hostnames' }, { status: 400 });
      }
      const invalid = invalidTrustedAuthservIds(updates.trustedAuthservIds);
      if (invalid.length > 0) {
        return NextResponse.json({ error: `Not a hostname: ${invalid.join(', ')}. List full hostnames, no wildcards.` }, { status: 400 });
      }
    }

    // Enum keys only accept their declared values; a stray string would
    // otherwise be persisted and fail closed (or open) at the read site.
    for (const [key, value] of Object.entries(updates)) {
      const mapping = CONFIG_ENV_MAP[key];
      if (mapping.type === 'enum' && mapping.enumValues && !mapping.enumValues.includes(value as string)) {
        return NextResponse.json({
          error: `${key} must be one of: ${mapping.enumValues.join(', ')}`,
        }, { status: 400 });
      }
    }

    // Bulwark's server sends JMAP requests there (#1294): an http(s) URL or nothing.
    if ('jmapInternalServerUrl' in updates) {
      const value = updates.jmapInternalServerUrl;
      const ok = value === '' || value === null || (typeof value === 'string' && parseHttpUrl(value.trim()) !== null);
      if (!ok) return NextResponse.json({ error: 'jmapInternalServerUrl must be an http(s) URL' }, { status: 400 });
    }

    if ('stalwartAdminAccess' in updates) {
      const problem = await stalwartAccessProblem(updates.stalwartAdminAccess);
      if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    }

    // With the admin password turned off, mail accounts are the only way in:
    // no change may leave them unable to open the dashboard.
    if (WAY_IN_KEYS.some((key) => key in updates)) {
      if ('adminPasswordLogin' in updates && typeof updates.adminPasswordLogin !== 'boolean') {
        return NextResponse.json({ error: 'adminPasswordLogin must be true or false' }, { status: 400 });
      }
      const after = (key: string) => (key in updates ? updates[key] : configManager.get(key));
      const turningOff = updates.adminPasswordLogin === false;
      const problem = wayInProblem({
        passwordLogin: after('adminPasswordLogin'),
        mode: after('stalwartAdminAccess'),
        customEndpoints: after('allowCustomJmapEndpoint'),
        turningOff,
        byMailAccount: turningOff && result.payload.slot !== undefined,
      });
      if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    }

    // Normalize jmapServers: pass through the parser so invalid entries are
    // rejected (bad ids, duplicate ids, non-HTTP URLs) before they're persisted.
    let jmapServers: unknown[] | null = null;
    if ('jmapServers' in updates) {
      const incoming = updates.jmapServers;
      if (incoming != null && !Array.isArray(incoming)) {
        return NextResponse.json({ error: 'jmapServers must be an array' }, { status: 400 });
      }
      const tokenAuthMethods = (Array.isArray(incoming) ? incoming : []).map((entry) => entry?.oauth?.tokenAuthMethod);
      if (tokenAuthMethods.some((method) => method !== undefined && !isTokenAuthMethod(method))) {
        return NextResponse.json({ error: `tokenAuthMethod must be one of: ${TOKEN_AUTH_METHODS.join(', ')}` }, { status: 400 });
      }
      // The dashboard never sees the stored client secrets (GET redacts
      // them), so an entry that omits one keeps it.
      const sanitized = parseJmapServers(
        withStoredClientSecrets(incoming, parseJmapServers(configManager.get<unknown>('jmapServers', []))),
      );
      const incomingCount = Array.isArray(incoming) ? incoming.length : 0;
      if (sanitized.length !== incomingCount) {
        return NextResponse.json({
          error: 'One or more jmapServers entries are invalid (each needs a unique id, label, and HTTP(S) url).',
        }, { status: 400 });
      }
      // Saved on its own below, with the secrets of the stored list.
      jmapServers = Array.isArray(incoming) ? incoming : [];
      updates.jmapServers = sanitized;
    }

    if (MAIL_WAY_IN_KEYS.some((key) => key in updates)) {
      const problem = await ownWayInProblem(result.payload, (key) => (key in updates ? updates[key] : configManager.get(key)));
      if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    }

    // Admin accounts are each tied to a configured mail server: the ones in
    // this request if it changes them, the stored ones otherwise.
    if ('adminAccounts' in updates) {
      if (!Array.isArray(updates.adminAccounts)) {
        return NextResponse.json({ error: 'adminAccounts must be an array' }, { status: 400 });
      }
      const serverUrls = configuredServerUrls(
        'jmapServerUrl' in updates ? updates.jmapServerUrl : configManager.get<unknown>('jmapServerUrl', ''),
        'jmapServers' in updates ? updates.jmapServers : configManager.get<unknown>('jmapServers', []),
      );
      const sanitized = sanitizeAdminAccounts(updates.adminAccounts, serverUrls);
      if (!sanitized) {
        return NextResponse.json({ error: ADMIN_ACCOUNTS_INVALID_MESSAGE }, { status: 400 });
      }
      updates.adminAccounts = sanitized;
    }

    // Admin groups are names as the identity provider reports them.
    if ('adminGroups' in updates) {
      const sanitized = sanitizeAdminGroups(updates.adminGroups);
      if (!sanitized) {
        return NextResponse.json({ error: ADMIN_GROUPS_INVALID_MESSAGE }, { status: 400 });
      }
      updates.adminGroups = sanitized;
    }
    if ('adminGroupsClaim' in updates) {
      const claim = updates.adminGroupsClaim;
      if (typeof claim !== 'string' || claim.length > ADMIN_GROUP_MAX_LENGTH) {
        return NextResponse.json({ error: 'adminGroupsClaim must be the name of a claim' }, { status: 400 });
      }
      updates.adminGroupsClaim = claim.trim();
    }

    for (const key of ['loginWelcomeTitle', 'loginWelcomeText']) {
      if (key in updates && typeof updates[key] !== 'string') {
        return NextResponse.json({ error: `${key} must be a string` }, { status: 400 });
      }
    }

    // Normalize domainBranding: drop entries with an invalid/missing host or
    // duplicate hosts before persisting. Each entry's branding field strings
    // are passed through unchanged (URL/string content is the operator's
    // responsibility, same as the flat branding fields).
    if ('domainBranding' in updates) {
      const incoming = updates.domainBranding;
      if (incoming != null && !Array.isArray(incoming)) {
        return NextResponse.json({ error: 'domainBranding must be an array' }, { status: 400 });
      }
      const sanitized = parseDomainBranding(incoming);
      const incomingCount = Array.isArray(incoming) ? incoming.length : 0;
      if (sanitized.length !== incomingCount) {
        return NextResponse.json({
          error: 'One or more domainBranding entries are invalid (each needs a unique, valid host).',
        }, { status: 400 });
      }
      const problem = loginServerProblem(incoming, parseJmapServers(
        'jmapServers' in updates ? updates.jmapServers : configManager.get<unknown>('jmapServers', []),
      ));
      if (problem) return NextResponse.json({ error: problem }, { status: 400 });
      updates.domainBranding = sanitized;
    } else if ('jmapServers' in updates) {
      const problem = serverListProblem(updates.jmapServers);
      if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    }

    // Theme fonts: a font the server would leave out is an error here, so the
    // admin sees which one and why rather than a font that never loads.
    if ('themeFonts' in updates) {
      const checked = checkThemeFonts(updates.themeFonts);
      if ('error' in checked) return NextResponse.json({ error: checked.error }, { status: 400 });
      updates.themeFonts = checked.faces;
    }

    // Get old values for audit
    const oldValues: Record<string, unknown> = {};
    for (const key of Object.keys(updates)) {
      oldValues[key] = configManager.get(key);
    }

    if (jmapServers) {
      // The secrets the dashboard didn't send come from the stored list, not
      // this instance's copy: a secret saved elsewhere a moment ago stays.
      const { jmapServers: _servers, ...rest } = updates;
      void _servers;
      if (Object.keys(rest).length > 0) await configManager.setAdminConfig(rest);
      const incoming = jmapServers;
      updates.jmapServers = await configManager.updateAdminConfig<unknown>('jmapServers', (current) =>
        parseJmapServers(withStoredClientSecrets(incoming, parseJmapServers(current))), []);
    } else {
      await configManager.setAdminConfig(updates);
    }
    await auditLog('config.update', { changes: Object.keys(updates).map(k => ({ key: k, old: oldValues[k], new: updates[k] })) }, ip);

    return NextResponse.json({ ok: true });
  } catch (error) {
    const readOnly = configWriteErrorResponse(error);
    if (readOnly) return readOnly;
    return internalServerError('Admin config update error', error);
  }
}

/**
 * DELETE /api/admin/config - Remove admin override for a key (revert to env/default)
 */
export async function DELETE(request: NextRequest) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;

    const ip = getClientIP(request);
    const json = await readJsonBody(request);
    if (json == null) return invalidJsonBody();
    const { key } = json;

    if (!key || typeof key !== 'string') {
      return NextResponse.json({ error: 'Key is required' }, { status: 400 });
    }

    if (!isConfigKey(key)) {
      return NextResponse.json({ error: `Unknown config key: ${key}` }, { status: 400 });
    }

    // Reverting the session secret removes the one the setup wizard stored.
    if (key === 'sessionSecret') {
      return NextResponse.json({ error: SESSION_SECRET_REFUSED }, { status: 400 });
    }

    // The same rules as for a change: what the key falls back to must not
    // close the last way in, or take away a server a domain signs in to.
    const after = (k: string) => (k === key ? configManager.getWithoutOverride(k) : configManager.get(k));
    if (key === 'stalwartAdminAccess') {
      const problem = await stalwartAccessProblem(after(key));
      if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    }
    if ((MAIL_WAY_IN_KEYS as readonly string[]).includes(key)) {
      const problem = await ownWayInProblem(result.payload, after);
      if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    }
    if (key === 'jmapServers') {
      const problem = serverListProblem(after(key));
      if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    }
    if ((WAY_IN_KEYS as readonly string[]).includes(key)) {
      const turningOff = key === 'adminPasswordLogin' && after(key) === false && configManager.get(key) !== false;
      const problem = wayInProblem({
        passwordLogin: after('adminPasswordLogin'),
        mode: after('stalwartAdminAccess'),
        customEndpoints: after('allowCustomJmapEndpoint'),
        turningOff,
        byMailAccount: turningOff && result.payload.slot !== undefined,
      });
      if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    }

    const oldValue = configManager.get(key);
    await configManager.removeAdminOverride(key);
    await auditLog('config.revert', { key, oldValue }, ip);

    return NextResponse.json({ ok: true });
  } catch (error) {
    const readOnly = configWriteErrorResponse(error);
    if (readOnly) return readOnly;
    return internalServerError('Admin config revert error', error);
  }
}

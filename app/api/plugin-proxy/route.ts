import { NextRequest, NextResponse } from 'next/server';
import { configManager } from '@/lib/admin/config-manager';
import { isNoThirdPartyTrafficOn, thirdPartyRefusal } from '@/lib/admin/third-party-mode';
import { rejectNavigation } from '@/lib/security/form-posts';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { getLiveStalwartCredentials } from '@/lib/stalwart/credentials';
import { storedName } from '@/lib/auth/stored-name';
import { takeOverCredentials } from '@/lib/plugin-secrets/vault';
import { mayUseOrganisation } from '@/lib/auth/instance-details';
import { CREDENTIAL_ID_RE, type CredentialSpec } from '@/lib/plugin-secrets/credentials';
import { credentialAllowedInMode } from '@/lib/outgoing-hosts';
import { getPlugin } from '@/lib/admin/plugin-registry';
import { ProxyError, adminEnteredOrigin, proxyRequest, storedAccountsUnavailable, type CaptureSpec } from '@/lib/plugin-secrets/proxy';
import { getPluginConfig } from '@/lib/admin/plugin-config';
import { bootGateResponse } from '@/lib/shared-store/boot-gate';
import { EXTENSION_ID_RE } from '@/lib/admin/extension-id';
import { isStoredDataUnavailable } from '@/lib/stored-data-errors';
import { logger } from '@/lib/logger';
import { loggableError } from '@/lib/oauth/answer-summary';

const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

function parseCapture(raw: string | null): CaptureSpec | null | undefined {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (typeof v.secret !== 'string' || !FIELD_RE.test(v.secret)) return null;
    if (v.username !== undefined && (typeof v.username !== 'string' || !FIELD_RE.test(v.username))) return null;
    return { secret: v.secret, ...(typeof v.username === 'string' ? { username: v.username } : {}) };
  } catch {
    return null;
  }
}

/**
 * POST /api/plugin-proxy?plugin=<id>&credential=<id>&url=<target>
 *
 * Forwards a plugin's request to `url` with the named credential added. The
 * target method goes in `X-Bulwark-Method` (default GET); the request body
 * and headers are passed through, minus cookies, auth and transport headers.
 * `X-Bulwark-Capture: {"secret":"appPassword","username":"loginName"}` stores
 * those JSON fields of the response as the credential instead of returning
 * them (Nextcloud Login Flow v2).
 *
 * Called by the host page on a plugin's behalf, never by the sandboxed
 * plugin itself (its iframe has an opaque origin and is refused here).
 */
export async function POST(request: NextRequest) {
  // The proxy doesn't run for this route, so it applies the boot gate itself.
  const notReady = bootGateResponse();
  if (notReady) return notReady;
  const crossOrigin = rejectCrossOriginRequest(request) ?? rejectNavigation(request);
  if (crossOrigin) return crossOrigin;

  await configManager.ensureLoaded();
  if (!configManager.getPolicy().features.pluginsEnabled) {
    return NextResponse.json({ error: 'Plugins are turned off', code: 'disabled' }, { status: 403 });
  }
  const thirdPartyOff = await isNoThirdPartyTrafficOn();

  // The proxy spends secrets the admin stored, and answers without the mail
  // server: only a login that server takes now may use it.
  const creds = await getLiveStalwartCredentials(request);
  if (!creds) return NextResponse.json({ error: 'Not authenticated', code: 'unauthenticated' }, { status: 401 });
  if (!creds.confirmed) {
    return NextResponse.json(
      { error: 'The mail server could not confirm the sign-in', code: 'unavailable' },
      { status: 503, headers: { 'cache-control': 'no-store', 'x-bulwark-proxy-error': 'unavailable' } },
    );
  }

  // Nor does a login at a server the user typed, on its own.
  if (!(await mayUseOrganisation(request, creds))) {
    return NextResponse.json(
      { error: 'Plugins are turned off', code: 'disabled' },
      { status: 403, headers: { 'x-bulwark-proxy-error': 'disabled' } },
    );
  }

  const params = request.nextUrl.searchParams;
  const pluginId = params.get('plugin') ?? '';
  const credentialId = params.get('credential') ?? '';
  const url = params.get('url') ?? '';
  if (!EXTENSION_ID_RE.test(pluginId) || !CREDENTIAL_ID_RE.test(credentialId) || !url) {
    return NextResponse.json({ error: 'plugin, credential and url are required', code: 'bad_request' }, { status: 400 });
  }
  // With third-party traffic off only a server the admin typed on the
  // plugin's admin page stays reachable (a company link check); servers
  // fixed in a manifest or brought as a field's default, and accounts users
  // connect, are outside hosts (#903).
  if (thirdPartyOff) {
    const plugin = await getPlugin(pluginId);
    const spec = (plugin as { credentials?: Record<string, CredentialSpec> } | null)?.credentials?.[credentialId];
    if (!credentialAllowedInMode(spec) || !adminEnteredOrigin(spec, await getPluginConfig(pluginId), plugin?.configSchema)) {
      // Marked as the proxy's own refusal, like its other errors, so a
      // plugin can tell it from the service answering 403.
      const refused = thirdPartyRefusal('The plugin proxy');
      refused.headers.set('x-bulwark-proxy-error', 'no-third-party-traffic');
      return refused;
    }
  }
  const capture = parseCapture(request.headers.get('x-bulwark-capture'));
  if (capture === null) {
    return NextResponse.json({ error: 'Invalid X-Bulwark-Capture header', code: 'bad_capture' }, { status: 400 });
  }

  try {
    const stored = await storedName(creds, request);
    if (stored === 'unavailable') throw new ProxyError('The mail server could not confirm the sign-in', 503, 'unavailable');
    // Nothing is ever kept under a name with a NUL: that sign-in has only the admin's credentials.
    const user = { username: stored?.name ?? `\0${creds.username}`, serverUrl: creds.serverUrl };
    if (stored) await takeOverCredentials(user, stored.earlier);
    return await proxyRequest({
      user,
      pluginId,
      credentialId,
      url,
      method: request.headers.get('x-bulwark-method') ?? 'GET',
      headers: request.headers,
      body: request.body,
      capture,
      signal: request.signal,
    });
  } catch (caught) {
    // The shared store is away while the name is looked up or the accounts are taken over.
    const error = isStoredDataUnavailable(caught) ? storedAccountsUnavailable() : caught;
    if (error instanceof ProxyError) {
      // Marks the proxy's own refusals, so the plugin can tell them from the
      // upstream server's errors.
      const headers: Record<string, string> = { 'cache-control': 'no-store', 'x-bulwark-proxy-error': error.code };
      const retryAfter = (error as ProxyError & { retryAfter?: number }).retryAfter;
      if (retryAfter) headers['retry-after'] = String(retryAfter);
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers });
    }
    logger.error('Plugin proxy error', { error: loggableError(error) });
    return NextResponse.json({ error: 'Internal server error', code: 'internal' }, { status: 500 });
  }
}

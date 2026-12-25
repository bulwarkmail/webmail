import { NextResponse } from 'next/server';
import { configManager } from '@/lib/admin/config-manager';
import { configWriteErrorResponse } from '@/lib/admin/config-read-only-response';
import { readJsonBody } from '@/lib/api/json-body';
import { parseHttpUrl, withoutTrailingSlashes } from '@/lib/http-url';
import { logger } from '@/lib/logger';
import { parseJmapServers } from '@/lib/admin/jmap-servers';
import { mailProxyUrl } from './client';
import { mailProxyOverview } from './handler';

/** Whether Bulwark signs people in through the mail proxy, as its main server or one of the list. */
export async function signsInThroughMailProxy(): Promise<boolean> {
  const proxy = mailProxyUrl();
  if (!proxy) return false;
  await configManager.ensureLoaded();
  const internal = [
    configManager.get<string>('jmapInternalServerUrl', '') || '',
    ...parseJmapServers(configManager.get('jmapServers')).map((server) => server.internalUrl ?? ''),
  ];
  return internal.some((url) => withoutTrailingSlashes(url.trim()) === proxy);
}

/**
 * `{ publicUrl }`: makes the proxy the server people sign in to. Browsers use
 * `publicUrl`, Bulwark's own server LEGACY_PROXY_URL; the second address is
 * never taken from the request. `changed` hears of the saved settings.
 */
export async function switchSignInToMailProxy(request: Request, changed?: (updates: Record<string, unknown>) => Promise<void>): Promise<NextResponse> {
  const body = await readJsonBody(request);
  const url = parseHttpUrl(typeof body?.publicUrl === 'string' ? body.publicUrl.trim() : '');
  if (!url || url.username || url.password || url.search || url.hash) {
    return NextResponse.json({ error: 'publicUrl must be an http(s) address' }, { status: 400 });
  }
  const internalUrl = mailProxyUrl();
  const overview = await mailProxyOverview();
  if (!internalUrl || !overview.connected || !overview.configured) {
    return NextResponse.json({ error: 'The mail proxy has no mail server yet' }, { status: 409 });
  }
  try {
    await configManager.ensureLoaded();
    const updates = {
      jmapServerUrl: withoutTrailingSlashes(`${url.origin}${url.pathname}`),
      jmapInternalServerUrl: internalUrl,
      stalwartFeaturesEnabled: false,
      // The proxy signs in with the mail password only.
      ...(configManager.get<boolean>('oauthEnabled', false) ? { oauthEnabled: false, oauthOnly: false } : {}),
    };
    await changed?.(updates);
    await configManager.setAdminConfig(updates);
    return NextResponse.json({ ok: true });
  } catch (error) {
    const failed = configWriteErrorResponse(error);
    if (failed) return failed;
    logger.error('Could not switch the sign-in to the mail proxy', { error: error instanceof Error ? error.message : 'Unknown error' });
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
  }
}

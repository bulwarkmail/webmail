import { NextResponse } from 'next/server';
import { configManager } from '@/lib/admin/config-manager';
import { configWriteErrorResponse } from '@/lib/admin/config-read-only-response';
import { readJsonBodyCapped } from '@/lib/api/json-body';
import { parseHttpUrl, withoutTrailingSlashes } from '@/lib/http-url';
import { logger } from '@/lib/logger';
import { parseJmapServers } from '@/lib/admin/jmap-servers';
import { mailProxyUrl } from './client';
import { MAX_MAIL_PROXY_BODY, mailProxyOverview } from './handler';
import type { SignInNow } from './types';

function isMailProxy(internalUrl: string | undefined | null): boolean {
  const proxy = mailProxyUrl();
  return proxy !== null && withoutTrailingSlashes((internalUrl ?? '').trim()) === proxy;
}

/** Whether the main server Bulwark signs people in to is the mail proxy. The settings have to be loaded. */
export function mailProxyIsMainServer(): boolean {
  return isMailProxy(configManager.get<string>('jmapInternalServerUrl', ''));
}

/** Whether Bulwark signs people in through the mail proxy, as its main server or one of the list. */
export async function signsInThroughMailProxy(): Promise<boolean> {
  await configManager.ensureLoaded();
  return mailProxyIsMainServer() || parseJmapServers(configManager.get('jmapServers')).some((server) => isMailProxy(server.internalUrl));
}

/** What has to be off with the proxy as the main server: it has no Stalwart features and signs in with the mail password only. */
export function mailProxySettings(): Record<string, unknown> {
  return {
    stalwartFeaturesEnabled: false,
    ...(configManager.get<boolean>('oauthEnabled', false) ? { oauthEnabled: false, oauthOnly: false } : {}),
  };
}

/** The server people sign in to now and what switching to the proxy turns off, or null without a server. */
export function signInNow(): SignInNow | null {
  const server = (configManager.get<string>('jmapServerUrl', '') || '').trim();
  if (!server) return null;
  return {
    server,
    stalwartFeatures: configManager.get<boolean>('stalwartFeaturesEnabled', true),
    oauth: configManager.get<boolean>('oauthEnabled', false),
  };
}

/**
 * `{ publicUrl }`: makes the proxy the server people sign in to. Browsers use
 * `publicUrl`, Bulwark's own server LEGACY_PROXY_URL; the second address is
 * never taken from the request. `changed` hears of the saved settings. The
 * wizard leaves mailProxySettings to its last step, so going back to a JMAP
 * server finds its own settings as they were.
 */
export async function switchSignInToMailProxy(
  request: Request,
  { duringSetup, changed }: { duringSetup?: boolean; changed?: (updates: Record<string, unknown>) => Promise<void> } = {},
): Promise<NextResponse> {
  const body = await readJsonBodyCapped(request, MAX_MAIL_PROXY_BODY);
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
      ...(duringSetup ? {} : mailProxySettings()),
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

import { NextResponse } from 'next/server';
import { configManager } from '@/lib/admin/config-manager';
import { configWriteErrorResponse } from '@/lib/admin/config-read-only-response';
import { readJsonBodyCapped } from '@/lib/api/json-body';
import { parseHttpUrl, withoutTrailingSlashes } from '@/lib/http-url';
import { logger } from '@/lib/logger';
import { normalizeUrl, parseJmapServers, type JmapServerEntry } from '@/lib/admin/jmap-servers';
import { passwordSignInDisabled } from '@/lib/auth/password-sign-in';
import { mailProxyUrl } from './client';
import { MAX_MAIL_PROXY_BODY, mailProxyOverview } from './handler';
import type { MailProxyOverview, SignInNow } from './types';

function isMailProxy(internalUrl: string | undefined | null): boolean {
  const proxy = mailProxyUrl();
  return proxy !== null && withoutTrailingSlashes((internalUrl ?? '').trim()) === proxy;
}

/** Whether the main server Bulwark signs people in to is the mail proxy. The settings have to be loaded. */
export function mailProxyIsMainServer(): boolean {
  return isMailProxy(configManager.get<string>('jmapInternalServerUrl', ''));
}

const isListedMailProxy = (server: JmapServerEntry) => isMailProxy(server.internalUrl || server.url);

/** The list the sign-in page offers instead of the main server; empty while it offers the main one. */
function signInList(): JmapServerEntry[] {
  const servers = parseJmapServers(configManager.get('jmapServers'));
  return servers.some((server) => !server.extraAccountOnly) ? servers : [];
}

/** Whether Bulwark signs people in through the mail proxy, as its main server or one of the list. */
export async function signsInThroughMailProxy(): Promise<boolean> {
  await configManager.ensureLoaded();
  if (parseJmapServers(configManager.get('jmapServers')).some(isListedMailProxy)) return true;
  return mailProxyIsMainServer() && signInList().length === 0;
}

/**
 * The list with the proxy in it, last, for the domains of its mail servers.
 * The other entries keep what they have, and so does the only entry of a list
 * without a main server: its superusers are admins as long as it is alone.
 */
function withMailProxy(servers: JmapServerEntry[], url: string, internalUrl: string, domains: string[], hasMainServer: boolean): JmapServerEntry[] {
  if (servers.some((server) => isListedMailProxy(server) && !server.extraAccountOnly)) return servers;
  const others = servers.filter((server) => !isListedMailProxy(server));
  let id = 'mail-proxy';
  for (let n = 2; others.some((server) => server.id === id); n++) id = `mail-proxy-${n}`;
  return [
    ...(!hasMainServer && servers.length === 1 ? others.map((server) => ({ ...server, adminAccess: true })) : others),
    { id, label: domains.slice(0, 3).join(', ') || new URL(url).host, url, internalUrl, ...(domains.length ? { domains } : {}) },
  ];
}

/** Browsers reach another mail server at `url`: a main or listed one that isn't the proxy. */
function isOtherServersAddress(url: string): boolean {
  const main = configManager.get<string>('jmapServerUrl', '') || '';
  const target = normalizeUrl(url);
  return (!!main && normalizeUrl(main) === target && !isMailProxy(configManager.get<string>('jmapInternalServerUrl', '') || main))
    || parseJmapServers(configManager.get('jmapServers')).some((server) => normalizeUrl(server.url) === target && !isListedMailProxy(server));
}

/** Puts the proxy into the server list. The main server and what is on for the listed ones stay; only a sign-in without passwords can't. */
async function listMailProxy(
  url: string,
  internalUrl: string,
  overview: MailProxyOverview,
  changed?: (updates: Record<string, unknown>) => Promise<void>,
): Promise<NextResponse> {
  if (isOtherServersAddress(url)) {
    return NextResponse.json({ error: 'Another mail server has this address', code: 'address_taken' }, { status: 409 });
  }
  const domains = overview.connected ? [...new Set(overview.servers.flatMap((server) => server.domains.map((domain) => domain.toLowerCase())))] : [];
  const add = (current: unknown) =>
    withMailProxy(parseJmapServers(current), url, internalUrl, domains, !!configManager.get<string>('jmapServerUrl', ''));
  const passwords = passwordSignInDisabled() ? { oauthOnly: false } : null;
  await changed?.({ jmapServers: add(configManager.get('jmapServers')), ...passwords });
  if (passwords) await configManager.setAdminConfig(passwords);
  await configManager.updateAdminConfig<unknown>('jmapServers', add, []);
  return NextResponse.json({ ok: true });
}

/** What has to be off with the proxy as the main server: it has no Stalwart features and signs in with the mail password only. */
export function mailProxySettings(): Record<string, unknown> {
  return {
    stalwartFeaturesEnabled: false,
    ...(configManager.get<boolean>('oauthEnabled', false) ? { oauthEnabled: false, oauthOnly: false } : {}),
  };
}

/** The server people sign in to now and what switching to the proxy turns off, or null when it replaces and turns off nothing. */
export function signInNow(): SignInNow | null {
  if (signInList().length > 0) {
    return passwordSignInDisabled() ? { server: null, stalwartFeatures: false, oauth: false, oauthOnly: true } : null;
  }
  const server = (configManager.get<string>('jmapServerUrl', '') || '').trim();
  if (!server) return null;
  return {
    server,
    stalwartFeatures: configManager.get<boolean>('stalwartFeaturesEnabled', true),
    oauth: configManager.get<boolean>('oauthEnabled', false),
  };
}

/**
 * `{ publicUrl }`: makes the proxy the server people sign in to, or one of
 * them when the sign-in page offers a list. Browsers use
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
    const publicUrl = withoutTrailingSlashes(`${url.origin}${url.pathname}`);
    if (!duringSetup && signInList().length > 0) return await listMailProxy(publicUrl, internalUrl, overview, changed);
    const updates = {
      jmapServerUrl: publicUrl,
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

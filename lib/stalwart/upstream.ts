import { NextResponse } from 'next/server';
import { configManager } from '@/lib/admin/config-manager';
import { parseJmapServers, resolveTrustedJmapUrl, type JmapServerEntry } from '@/lib/admin/jmap-servers';
import { isPublicHttpUrl } from '@/lib/security/url-guard';

/**
 * The instance's own mail server: the admin's `jmapServerUrl`, then the
 * JMAP_SERVER_URL and NEXT_PUBLIC_JMAP_SERVER_URL environment variables; ''
 * when none is set. Callers that need the config loaded await
 * configManager.ensureLoaded() first.
 */
export function configuredJmapServerUrl(): string {
  return configManager.get<string>('jmapServerUrl', '')
    || process.env.JMAP_SERVER_URL
    || process.env.NEXT_PUBLIC_JMAP_SERVER_URL
    || '';
}

/** The admin's `jmapServers` list, the servers besides the main one. */
export function configuredJmapServers(): JmapServerEntry[] {
  return parseJmapServers(configManager.get<unknown>('jmapServers', []));
}

export type PinnedUpstream =
  /** `trusted`: a configured server, which may live on a private network. */
  | { url: string; trusted: boolean }
  /** `not-configured`: nothing matched and custom endpoints are off. `not-public`: the typed server isn't a public address. */
  | { refused: 'not-configured' | 'not-public' };

/**
 * The mail server an unauthenticated sign-in request may talk to, for the
 * `serverUrl` it named. Pinned to a configured server (the main one or a
 * `jmapServers` entry) so a caller cannot point the route at internal hosts;
 * the URL as sent only with `allowCustomJmapEndpoint` on, and only when it
 * resolves to a public address.
 */
export async function pinUpstreamJmapUrl(serverUrl: string): Promise<PinnedUpstream> {
  const trustedUrl = resolveTrustedJmapUrl(serverUrl, configuredJmapServerUrl(), configuredJmapServers());
  if (trustedUrl) return { url: trustedUrl, trusted: true };
  if (!configManager.get<boolean>('allowCustomJmapEndpoint', false)) return { refused: 'not-configured' };
  if (!(await isPublicHttpUrl(serverUrl))) return { refused: 'not-public' };
  return { url: serverUrl, trusted: false };
}

/** How the session and context routes answer a refused upstream. */
export function upstreamRefusalResponse(refused: 'not-configured' | 'not-public'): NextResponse {
  return refused === 'not-public'
    ? NextResponse.json({ error: 'Server URL is not allowed' }, { status: 400 })
    : NextResponse.json({ error: 'JMAP server not configured' }, { status: 500 });
}

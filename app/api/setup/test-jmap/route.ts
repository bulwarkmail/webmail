import { NextRequest, NextResponse } from 'next/server';
import { configManager } from '@/lib/admin/config-manager';
import { setupWizardRefusal } from '@/lib/api/setup-wizard-gate';
import { readJsonBody } from '@/lib/api/json-body';
import { mailProxyUrl } from '@/lib/mail-proxy/client';
import { parseHttpUrl, withoutTrailingSlashes } from '@/lib/http-url';
import { probeJmapServer } from '@/lib/setup/jmap-probe';

export const dynamic = 'force-dynamic';

/**
 * The address Bulwark's own server will use for the server under test: an
 * internal one the operator set (JMAP_INTERNAL_SERVER_URL), as after setup.
 * The mail proxy's address is none: it belongs to IMAP servers.
 */
async function internalAddress(): Promise<string | null> {
  await configManager.ensureLoaded();
  const url = withoutTrailingSlashes((configManager.get<string>('jmapInternalServerUrl', '') || '').trim());
  return url && url !== mailProxyUrl() && parseHttpUrl(url) ? url : null;
}

/**
 * POST /api/setup/test-jmap - looks at a JMAP server from Bulwark's own
 * server and says whether people can sign in to it, and if not, why
 * (lib/setup/jmap-probe.ts). The wizard then asks the browser the same.
 *
 * Body: { url: string }. With an internal address set, that one is tested and
 * the answer names it in `internal`.
 */
export async function POST(request: NextRequest) {
  const wizardRefused = await setupWizardRefusal();
  if (wizardRefused) return wizardRefused;

  const body: { url?: unknown } = await readJsonBody(request);
  if (body === undefined) return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });

  const raw = typeof body?.url === 'string' ? body.url.trim() : '';
  if (!raw) {
    return NextResponse.json({ error: 'url required' }, { status: 400 });
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return NextResponse.json({ status: 'invalid_url', reason: 'malformed', message: 'URL is not well-formed' });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return NextResponse.json({ status: 'invalid_url', reason: 'scheme', message: 'URL must use http or https' });
  }

  const internal = await internalAddress();
  return NextResponse.json({ ...(await probeJmapServer(internal ?? raw)), ...(internal ? { internal: new URL(internal).host } : {}) });
}

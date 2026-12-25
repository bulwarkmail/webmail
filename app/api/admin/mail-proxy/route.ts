import { type NextRequest, NextResponse } from 'next/server';
import { getClientIP, requireAdminAuth } from '@/lib/admin/session';
import { auditLog } from '@/lib/admin/audit';
import { configManager } from '@/lib/admin/config-manager';
import { mailProxyAction, mailProxyOverviewResponse } from '@/lib/mail-proxy/handler';
import { signInNow, signsInThroughMailProxy, switchSignInToMailProxy } from '@/lib/mail-proxy/use-for-sign-in';

export const dynamic = 'force-dynamic';

/** GET /api/admin/mail-proxy - whether a mail proxy is connected, its mail servers, and whether sign-in uses it. */
export async function GET(request: NextRequest) {
  const auth = await requireAdminAuth(request);
  if ('error' in auth) return auth.error;
  const response = await mailProxyOverviewResponse();
  if (!response.ok) return response;
  const inUse = await signsInThroughMailProxy();
  return NextResponse.json({ ...(await response.json()), inUse, signIn: inUse ? null : signInNow() }, { headers: { 'Cache-Control': 'no-store' } });
}

/** POST /api/admin/mail-proxy - one action of the IMAP section (lib/mail-proxy/handler.ts). */
export async function POST(request: NextRequest) {
  const auth = await requireAdminAuth(request);
  if ('error' in auth) return auth.error;
  return mailProxyAction(request, ({ action, ...detail }) =>
    auditLog(action === 'save' ? 'mail_proxy.save' : 'mail_proxy.remove', detail, getClientIP(request)));
}

/** PUT /api/admin/mail-proxy { publicUrl } - makes the proxy the server people sign in to. */
export async function PUT(request: NextRequest) {
  const auth = await requireAdminAuth(request);
  if ('error' in auth) return auth.error;
  return switchSignInToMailProxy(request, {
    changed: (updates) =>
      auditLog('config.update', { changes: Object.entries(updates).map(([key, value]) => ({ key, old: configManager.get(key), new: value })) }, getClientIP(request)),
  });
}

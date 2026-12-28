import { type NextRequest, NextResponse } from 'next/server';
import { getClientIP } from '@/lib/admin/session';
import { auditLog } from '@/lib/admin/audit';
import { setupWizardRefusal } from '@/lib/api/setup-wizard-gate';
import { mailProxyAction, mailProxyOverviewResponse } from '@/lib/mail-proxy/handler';
import { switchSignInToMailProxy } from '@/lib/mail-proxy/use-for-sign-in';
import { isSameOriginRequest } from '@/lib/security/same-origin';

export const dynamic = 'force-dynamic';

/** GET /api/setup/mail-proxy - whether a mail proxy runs next to Bulwark, and its mail servers. */
export async function GET() {
  const refused = await setupWizardRefusal();
  if (refused) return refused;
  return mailProxyOverviewResponse();
}

/**
 * POST /api/setup/mail-proxy - one action of the wizard's mail server step
 * (lib/mail-proxy/handler.ts), before setup is finished only.
 */
export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: 'Cross-origin request rejected' }, { status: 403 });
  const refused = await setupWizardRefusal();
  if (refused) return refused;
  return mailProxyAction(request, ({ action, ...detail }) =>
    auditLog(action === 'save' ? 'mail_proxy.save' : 'mail_proxy.remove', detail, getClientIP(request), null));
}

/** PUT /api/setup/mail-proxy { publicUrl } - makes the proxy the server people sign in to. */
export async function PUT(request: NextRequest) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: 'Cross-origin request rejected' }, { status: 403 });
  const refused = await setupWizardRefusal();
  if (refused) return refused;
  return switchSignInToMailProxy(request, { duringSetup: true });
}

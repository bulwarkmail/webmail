import { NextRequest, NextResponse } from 'next/server';
import { changeAdminPassword, isAdminPasswordConflict } from '@/lib/admin/password';
import { requireAdminAuth, getClientIP, setAdminSessionCookie } from '@/lib/admin/session';
import { auditLog } from '@/lib/admin/audit';
import { configReadOnlyResponse } from '@/lib/admin/config-read-only-response';
import { readJsonBody } from '@/lib/api/json-body';
import { internalServerError, invalidJsonBody } from '@/lib/api/responses';

/**
 * POST /api/admin/change-password - Change admin password
 */
export async function POST(request: NextRequest) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;

    const ip = getClientIP(request);
    const json = await readJsonBody(request);
    if (json == null) return invalidJsonBody();
    const { currentPassword, newPassword } = json;

    if (!currentPassword || !newPassword || typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
      return NextResponse.json({ error: 'Both current and new password are required' }, { status: 400 });
    }

    if (newPassword.length < 8) {
      return NextResponse.json({ error: 'New password must be at least 8 characters' }, { status: 400 });
    }

    const success = await changeAdminPassword(currentPassword, newPassword);
    if (!success) {
      return NextResponse.json({ error: 'Current password is incorrect' }, { status: 401 });
    }

    // The new password signed every admin session out, this one included;
    // the admin who changed it stays signed in, as who they were: a session
    // a mail account opened keeps its name and stays tied to that login.
    const { slot, name, via } = result.payload;
    await setAdminSessionCookie(request, { slot, name, via, ...(result.payload.caseIdentity && { caseIdentity: result.payload.caseIdentity }) });
    await auditLog('admin.change-password', {}, ip);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (isAdminPasswordConflict(error)) return NextResponse.json({ error: error.message }, { status: 409 });
    const readOnly = configReadOnlyResponse(error);
    if (readOnly) return readOnly;
    return internalServerError('Admin change password error', error);
  }
}

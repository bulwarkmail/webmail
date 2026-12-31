import { currentAdminActor, endAdminSessionOfSlots, getClientIP } from '@/lib/admin/session';
import { auditLog } from '@/lib/admin/audit';
import { logger } from '@/lib/logger';
import { loggableError } from '@/lib/oauth/answer-summary';

/**
 * End the admin dashboard session a mail login in `slots` opened, when the
 * webmail takes that login out of its slot: a sign-out (#1718), or a support
 * session that takes its place or ends. The caller goes ahead when the
 * sign-out can't be stored: the cookie is gone from this browser either way.
 */
export async function endAdminSessionOfLogins(request: Request, slots: number[], reason: 'webmail_sign_out' | 'support_session'): Promise<void> {
  try {
    // Read before the cookie goes, so the line names whose session ended.
    const actor = (await currentAdminActor()) ?? null;
    if (await endAdminSessionOfSlots(request, slots)) {
      await auditLog('admin.logout', { reason }, getClientIP(request), actor);
    }
  } catch (error) {
    logger.warn('Could not sign the admin session out with its mail login', { error: loggableError(error), reason });
  }
}

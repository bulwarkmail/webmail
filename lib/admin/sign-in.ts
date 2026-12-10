import { auditLog } from './audit';
import { updateLastLogin } from './password';
import { setAdminDeviceCookie, setAdminSessionCookie } from './session';

/**
 * Open an admin session for someone who just proved they know the admin
 * password: the session and device cookies, the last-login time and the
 * `admin.login` audit line, written as by the password. The password login
 * and the setup wizard's finish (which sets the password) both sign in
 * through here, so the session is the same.
 */
export async function signInAdmin(
  request: Request,
  ip: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  await setAdminSessionCookie(request);
  await setAdminDeviceCookie(request);
  await updateLastLogin();
  await auditLog('admin.login', details, ip, { via: 'password' });
}

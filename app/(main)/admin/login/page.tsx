import { configManager } from '@/lib/admin/config-manager';
import { initAdminPassword, isAdminEnabled } from '@/lib/admin/password';
import { isAdminPasswordLoginOn, isAdminSsoOffered } from '@/lib/admin/sign-in-options';
import { getStalwartAdminAccessMode } from '@/lib/admin/stalwart-admin-access';
import { logger } from '@/lib/logger';
import { AdminLoginForm } from './_login-form';

/**
 * What the page offers is decided here, on the server, so the form comes
 * with the right fields in the HTML instead of swapping them in once a
 * request has answered.
 */
async function signInOptions(): Promise<{ passwordLogin: boolean; sso: boolean }> {
  try {
    await initAdminPassword();
    const mode = await getStalwartAdminAccessMode();
    await configManager.ensureLoaded();
    return { passwordLogin: isAdminEnabled() && isAdminPasswordLoginOn(), sso: isAdminSsoOffered(mode) };
  } catch (error) {
    // The password form is what every install has had; the sign-in itself says what is wrong.
    logger.warn('Admin sign-in options could not be read', { error: error instanceof Error ? error.message : 'Unknown error' });
    return { passwordLogin: true, sso: false };
  }
}

export default async function AdminLoginPage({ searchParams }: { searchParams: Promise<{ denied?: string | string[] }> }) {
  // Back from signing in with an account that is no admin here: the layout
  // sends the browser back with ?denied=1 (app/(main)/admin/_layout-client.tsx).
  const denied = (await searchParams).denied === '1';
  return <AdminLoginForm {...await signInOptions()} denied={denied} />;
}

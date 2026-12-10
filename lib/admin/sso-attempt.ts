/**
 * Set in sessionStorage while "Sign in with SSO" on the admin sign-in page is
 * under way: the browser has left for the webmail's login page and comes
 * back to /admin. The admin layout reads it when no signed-in account turns
 * out to be an admin, so the sign-in page can say so instead of only showing
 * its form again.
 */
export const ADMIN_SSO_ATTEMPT_KEY = 'admin_sso_attempt';

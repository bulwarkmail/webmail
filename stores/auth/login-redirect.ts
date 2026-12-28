import { replaceWindowLocation, getPathPrefix, getLocaleFromPath } from '@/lib/browser-navigation';
import { loginHintFrom } from '@/lib/auth/login-hint';
import { IS_DESKTOP_BUILD } from '@/lib/desktop/flag';
import { getDesktopBridge } from '@/lib/desktop/bridge';
import { IS_LITE } from '@/lib/lite';
import { closePopoutWindow, isPopoutWindow } from '@/lib/popout/window-role';
import { markSignedOut } from '@/lib/auto-sso-guards';
import { forgetRedirectAfterLogin, parkRedirectAfterLogin, parkSessionExpired } from '@/lib/auth/parked-sign-in';

/** Leaving for the login page, and where a sign-in returns to. */

export function getLocaleLoginPath(): string {
  if (typeof window === 'undefined') return '/en/login';

  const prefix = getPathPrefix();
  const locale = getLocaleFromPath();
  return `${prefix}/${locale}/login`;
}

/**
 * The app's home, when the page on screen is the sign-in page; null elsewhere.
 * The address may leave the language out and start with the path the app is
 * mounted at.
 */
export function homeFromLoginPage(): string | null {
  const [, home] = window.location.pathname.match(/^(.*)\/login\/?$/) ?? [];
  // One slash in front: two would name another host.
  return home === undefined || home.endsWith('/admin') ? null : `/${home.replace(/^\/+/, '')}`;
}

/** A session was usable on this page load (see canEnterLoginInPlace). */
let signedInSincePageLoad = false;

export function noteSignedInThisPage(): void {
  signedInSincePageLoad = true;
}

/**
 * Set once sign-out has sent the browser to the identity provider's logout.
 * The pages' auth guards answer the signed-out state by heading for the login
 * page, and that later navigation would cancel the one to the provider.
 */
let leavingForProviderLogout = false;

/**
 * Remembers where the user was so login can send them back. Stores the query
 * and hash too, not just the path - a deep link's disambiguators (#733) live
 * there, and dropping them silently lands the user on the wrong thing.
 */
export function saveRedirectAfterLogin(): void {
  if (typeof window === 'undefined' || leavingForProviderLogout) return;

  try {
    const loginPath = getLocaleLoginPath();
    const currentPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;

    // The app's home is where a login lands anyway. Saving it only made the
    // login page navigate a second time, through the locale-aware router,
    // which prefixes the locale again (/en/en) and races the first.
    const home = `${getPathPrefix()}/${getLocaleFromPath()}`;
    if (currentPath === home || currentPath === `${home}/`) {
      forgetRedirectAfterLogin();
      return;
    }

    if (currentPath !== loginPath) {
      parkRedirectAfterLogin(currentPath);
    }
  } catch {
    /* noop */
  }
}

/**
 * Whether the login page can be reached without reloading the app. Before a
 * session was usable on this page load there is no mail state to throw away,
 * so a client-side navigation does and the app isn't downloaded and started
 * a second time; after one, the reload is what clears it.
 *
 * Not in Lite: its static router lands on `/login/` with a trailing slash,
 * which the login path checks here (`/login`) don't recognise.
 */
export function canEnterLoginInPlace(): boolean {
  return !IS_LITE && !signedInSincePageLoad && !leavingForProviderLogout;
}

export function redirectToLogin(): void {
  if (typeof window === 'undefined' || leavingForProviderLogout) return;
  navigateToLogin();
}

export function navigateToLogin(): void {
  if (typeof window === 'undefined') return;
  // Signing in happens in the main window; a pop-out just goes away.
  if (isPopoutWindow()) {
    closePopoutWindow();
    return;
  }

  const loginPath = getLocaleLoginPath();
  if (window.location.pathname === loginPath) return;
  // A link that names the account (?login_hint=) on any page keeps it on the
  // way to the login page, which is where the hint is read (#1860).
  const hint = loginHintFrom(new URLSearchParams(window.location.search).get('login_hint'));
  replaceWindowLocation(hint ? `${loginPath}?login_hint=${encodeURIComponent(hint)}` : loginPath);
}

export function markSessionExpired(): void {
  parkSessionExpired();
  saveRedirectAfterLogin();
}

/**
 * Leave the app after a full sign-out: through the identity provider's logout
 * when there is one to end, otherwise straight to the login page.
 */
export function finishSignOut(endSessionUrl: string | null, userInitiated: boolean): void {
  if (userInitiated) markSignedOut();
  if (endSessionUrl) {
    // The desktop build signs in through the system browser, so the provider's
    // session lives there. The window itself goes straight to the login page.
    const desktopShell = IS_DESKTOP_BUILD ? getDesktopBridge()?.shell : undefined;
    if (desktopShell) {
      desktopShell.openExternal(endSessionUrl);
      navigateToLogin();
      return;
    }
    leavingForProviderLogout = true;
    replaceWindowLocation(endSessionUrl);
    return;
  }
  navigateToLogin();
}

/** Off to the login page, which says why. The account stays, for when the policy allows it again. */
export function leaveForRefusedServer(): void {
  if (isPopoutWindow()) {
    closePopoutWindow();
    return;
  }
  replaceWindowLocation(getLocaleLoginPath());
}

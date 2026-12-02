import { IS_DESKTOP_BUILD } from '@/lib/desktop/flag';
import { IS_LITE } from '@/lib/lite';
import { generateCodeChallenge, generateCodeVerifier } from '@/lib/oauth/pkce';
import { isWebAppState } from '@/lib/auth/web-app-state';

export { isWebAppState };

const STORAGE_KEY = 'web_app_sign_in';
export const WEB_APP_PENDING_MS = 10 * 60 * 1000;

export interface PendingWebAppSignIn {
  state: string;
  verifier: string;
  expiresAt: number;
  accountId?: string;
}

type StandaloneNavigator = Navigator & { standalone?: boolean };

const SAFARI_DESKTOP = /Macintosh.*AppleWebKit.*Version\/[0-9.]+.*Safari/;
const OTHER_ENGINES = /Chrome|Chromium|CriOS|FxiOS|Firefox|Edg|OPR/;

function inSafariWebApp(): boolean {
  const nav = window.navigator as StandaloneNavigator;
  if (nav.standalone === true) return true;
  if (typeof window.matchMedia !== 'function' || !window.matchMedia('(display-mode: standalone)').matches) return false;
  return SAFARI_DESKTOP.test(nav.userAgent) && !OTHER_ENGINES.test(nav.userAgent);
}

export function webAppHandoffNeeded(): boolean {
  if (IS_LITE || IS_DESKTOP_BUILD || typeof window === 'undefined') return false;
  return inSafariWebApp();
}

export async function newWebAppVerifier(): Promise<{ verifier: string; challenge: string }> {
  const verifier = generateCodeVerifier();
  return { verifier, challenge: await generateCodeChallenge(verifier) };
}

export function saveWebAppSignIn(pending: PendingWebAppSignIn): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(pending));
  } catch {
    return;
  }
}

export function readWebAppSignIn(now = Date.now()): PendingWebAppSignIn | null {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PendingWebAppSignIn>;
    if (
      isWebAppState(parsed.state)
      && typeof parsed.verifier === 'string'
      && typeof parsed.expiresAt === 'number'
      && parsed.expiresAt > now
    ) {
      return {
        state: parsed.state,
        verifier: parsed.verifier,
        expiresAt: parsed.expiresAt,
        ...(typeof parsed.accountId === 'string' ? { accountId: parsed.accountId } : {}),
      };
    }
  } catch {
    clearWebAppSignIn();
    return null;
  }
  clearWebAppSignIn();
  return null;
}

export function clearWebAppSignIn(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    return;
  }
}

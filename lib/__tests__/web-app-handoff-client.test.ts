import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WEB_APP_PENDING_MS,
  clearWebAppSignIn,
  newWebAppVerifier,
  readWebAppSignIn,
  saveWebAppSignIn,
  webAppHandoffNeeded,
} from '@/lib/auth/web-app-handoff-client';

const STATE = `wa.${'A'.repeat(43)}`;
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15';
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';

function runAs(userAgent: string, { standalone, displayMode }: { standalone?: boolean; displayMode: boolean }) {
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  Object.defineProperty(window.navigator, 'standalone', { value: standalone, configurable: true });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: displayMode && query.includes('standalone'), media: query }));
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Object.defineProperty(window.navigator, 'standalone', { value: undefined, configurable: true });
});

describe('which installed apps keep cookies of their own', () => {
  it('an iPhone or iPad home screen app does', () => {
    runAs(IPHONE, { standalone: true, displayMode: true });
    expect(webAppHandoffNeeded()).toBe(true);
  });

  it('a web app added to the Dock from Safari on a Mac does', () => {
    runAs(MAC_SAFARI, { displayMode: true });
    expect(webAppHandoffNeeded()).toBe(true);
  });

  it('Safari in a tab does not', () => {
    runAs(IPHONE, { standalone: false, displayMode: false });
    expect(webAppHandoffNeeded()).toBe(false);
    runAs(MAC_SAFARI, { displayMode: false });
    expect(webAppHandoffNeeded()).toBe(false);
  });

  it('an app installed from Chrome shares the browser\'s cookies, so it does not', () => {
    runAs(MAC_CHROME, { displayMode: true });
    expect(webAppHandoffNeeded()).toBe(false);
    runAs(ANDROID_CHROME, { displayMode: true });
    expect(webAppHandoffNeeded()).toBe(false);
  });
});

describe('the sign-in the app waits for', () => {
  it('survives the app being reloaded while the user is in the browser', async () => {
    const { verifier, challenge } = await newWebAppVerifier();
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    saveWebAppSignIn({ state: STATE, verifier, expiresAt: Date.now() + WEB_APP_PENDING_MS, accountId: 'acc-1' });
    expect(readWebAppSignIn()).toMatchObject({ state: STATE, verifier, accountId: 'acc-1' });
  });

  it('is forgotten once it has run out', () => {
    const now = Date.now();
    saveWebAppSignIn({ state: STATE, verifier: 'v'.repeat(43), expiresAt: now + 1000 });
    expect(readWebAppSignIn(now + 1001)).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it('is forgotten on cancel', () => {
    saveWebAppSignIn({ state: STATE, verifier: 'v'.repeat(43), expiresAt: Date.now() + 1000 });
    clearWebAppSignIn();
    expect(readWebAppSignIn()).toBeNull();
  });

  it('ignores anything else under its name', () => {
    localStorage.setItem('web_app_sign_in', '{not json');
    expect(readWebAppSignIn()).toBeNull();
    localStorage.setItem('web_app_sign_in', JSON.stringify({ state: 'plain', verifier: 'v', expiresAt: Date.now() + 1000 }));
    expect(readWebAppSignIn()).toBeNull();
  });
});

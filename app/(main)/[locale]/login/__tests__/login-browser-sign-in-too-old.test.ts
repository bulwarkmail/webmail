import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/stores/auth-store';
import { createLoginBrowserSignInActions } from '../_page/login-browser-sign-in-actions';

// A browser sign-in in the desktop app that failed on a server too old for
// Bulwark: the page shows the sign-in's own error, so the generic "that
// didn't work" notice stays away instead of standing next to it.

function actions() {
  const setDesktopNotice = vi.fn();
  const page = {
    setDesktopNotice,
    setDesktopPolicyNotice: vi.fn(),
    setDesktopWaiting: vi.fn(),
    tBrowser: (key: string) => `browser.${key}`,
    tDesktop: (key: string) => `desktop.${key}`,
    tDesktopPolicy: (key: string) => `policy.${key}`,
    formData: { username: '', password: '' },
    accessToken: '',
    desktopPolicy: {},
  };
  return { setDesktopNotice, ...createLoginBrowserSignInActions(page as never) };
}

beforeEach(() => {
  useAuthStore.setState({ error: null });
});

describe('the notice after a failed browser sign-in', () => {
  it('says the sign-in failed', () => {
    const { showBrowserSignInOutcome, setDesktopNotice } = actions();
    showBrowserSignInOutcome({ kind: 'failed', error: 'exchange' });
    expect(setDesktopNotice).toHaveBeenCalledWith('browser.failed');
  });

  it('leaves it to the sign-in\'s own error on a server too old for Bulwark', () => {
    useAuthStore.setState({ error: 'server_too_old' });
    const { showBrowserSignInOutcome, setDesktopNotice } = actions();
    showBrowserSignInOutcome({ kind: 'failed', error: 'exchange' });
    expect(setDesktopNotice).not.toHaveBeenCalled();
  });
});

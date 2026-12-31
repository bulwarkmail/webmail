import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Lite asks the mail server from the page: the form offers Cancel while it can
// stop that, in Add account mode with the Cancel that is there already.

vi.stubEnv('NEXT_PUBLIC_BULWARK_LITE', '1');

const page = vi.hoisted(() => ({ search: '', push: vi.fn() }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ locale: 'en' }),
  useSearchParams: () => new URLSearchParams(page.search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/login',
}));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: page.push, replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/login',
}));
vi.mock('@/hooks/use-config', () => ({
  useConfig: () => ({
    appName: 'Webmail',
    isLoading: false,
    error: null,
    jmapServerUrl: 'https://mail.example.com',
    jmapServers: [],
    loginShowTokenLogin: true,
  }),
}));

const { default: LoginPage } = await import('../page');
const { useAuthStore } = await import('@/stores/auth-store');

beforeEach(() => {
  page.search = '';
  page.push.mockClear();
  useAuthStore.setState({ isLoading: false, error: null });
  // The server takes every request and never answers.
  vi.stubGlobal('fetch', vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted', 'AbortError')));
  })));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

afterAll(() => {
  vi.unstubAllEnvs();
});

const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const askedToSignIn = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith('/api/auth')).length;

async function submitAndWait() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  fireEvent.change(field('username'), { target: { value: 'alice@example.com' } });
  fireEvent.change(field('password'), { target: { value: 'secret' } });
  fireEvent.click(screen.getByTestId('login-submit'));
  await vi.waitFor(() => expect(askedToSignIn()).toBeGreaterThan(0));
  await act(() => vi.advanceTimersByTimeAsync(2000));
}

describe('Lite: Cancel while the mail server does not answer', () => {
  it('goes back to the form as it was typed, with no error', async () => {
    render(<LoginPage />);
    expect(screen.queryByTestId('login-cancel')).toBeNull();
    await submitAndWait();
    await act(async () => fireEvent.click(screen.getByTestId('login-cancel')));
    await vi.waitFor(() => expect(useAuthStore.getState().isLoading).toBe(false));
    expect(screen.queryByTestId('login-cancel')).toBeNull();
    expect(screen.queryByTestId('login-error')).toBeNull();
    expect(field('username').value).toBe('alice@example.com');
    expect(field('password').value).toBe('secret');
    expect(page.push).not.toHaveBeenCalled();
  });

  it('is not offered for a sign-in it cannot stop', async () => {
    render(<LoginPage />);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => useAuthStore.setState({ isLoading: true }));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(screen.queryByTestId('login-cancel')).toBeNull();
  });

  it('is the one Cancel of Add account, which stops the sign-in too', async () => {
    page.search = 'mode=add-account';
    render(<LoginPage />);
    await submitAndWait();
    await act(async () => fireEvent.click(screen.getByTestId('login-cancel')));
    await vi.waitFor(() => expect(useAuthStore.getState().isLoading).toBe(false));
    expect(screen.getAllByRole('button', { name: 'cancel' })).toHaveLength(1);
    expect(page.push).toHaveBeenCalledWith('/');
  });
});

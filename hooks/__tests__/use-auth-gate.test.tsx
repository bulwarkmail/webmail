import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => {
  type State = { isAuthenticated: boolean; client: object | null; isLoading: boolean; checkAuth: () => Promise<void> };
  let state: State;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set: (next: Partial<State>) => {
      state = { ...state, ...next };
      listeners.forEach((l) => l());
    },
    reset: (next: State) => { state = next; },
    listeners,
  };
});
const redirect = vi.hoisted(() => ({ save: vi.fn(), toLogin: vi.fn() }));

vi.mock('@/stores/auth-store', async () => {
  const { useSyncExternalStore } = await import('react');
  const useAuthStore = <T,>(selector: (s: ReturnType<typeof store.get>) => T): T =>
    useSyncExternalStore(
      (cb) => { store.listeners.add(cb); return () => store.listeners.delete(cb); },
      () => selector(store.get()),
    );
  useAuthStore.getState = () => store.get();
  return { useAuthStore };
});
vi.mock('@/stores/auth/login-redirect', () => ({
  saveRedirectAfterLogin: redirect.save,
  redirectToLogin: redirect.toLogin,
}));

import { useAuthGate } from '../use-auth-gate';

beforeEach(() => {
  redirect.save.mockReset();
  redirect.toLogin.mockReset();
});

describe('useAuthGate', () => {
  it('is done at once and checks nothing when a session is up', () => {
    const checkAuth = vi.fn(() => Promise.resolve());
    store.reset({ isAuthenticated: true, client: {}, isLoading: false, checkAuth });
    const { result } = renderHook(() => useAuthGate());
    expect(result.current).toBe(true);
    expect(checkAuth).not.toHaveBeenCalled();
    expect(redirect.toLogin).not.toHaveBeenCalled();
  });

  it('restores the session and stays when it comes back', async () => {
    const checkAuth = vi.fn(async () => { store.set({ isAuthenticated: true, client: {}, isLoading: false }); });
    store.reset({ isAuthenticated: false, client: null, isLoading: true, checkAuth });
    const { result } = renderHook(() => useAuthGate());
    expect(result.current).toBe(false);
    await waitFor(() => expect(result.current).toBe(true));
    expect(checkAuth).toHaveBeenCalledTimes(1);
    expect(redirect.toLogin).not.toHaveBeenCalled();
  });

  it('remembers the page and goes to the login when nobody is signed in', async () => {
    const checkAuth = vi.fn(async () => { store.set({ isLoading: false }); });
    store.reset({ isAuthenticated: false, client: null, isLoading: true, checkAuth });
    renderHook(() => useAuthGate());
    await waitFor(() => expect(redirect.toLogin).toHaveBeenCalledTimes(1));
    expect(redirect.save).toHaveBeenCalledTimes(1);
  });

  it('runs the page own sign-out step instead when given one', async () => {
    const checkAuth = vi.fn(async () => { store.set({ isLoading: false }); });
    store.reset({ isAuthenticated: false, client: null, isLoading: true, checkAuth });
    const onSignedOut = vi.fn();
    renderHook(() => useAuthGate(onSignedOut));
    await waitFor(() => expect(onSignedOut).toHaveBeenCalledTimes(1));
    expect(redirect.toLogin).not.toHaveBeenCalled();
  });

  it('goes to the login when signed out later', async () => {
    store.reset({ isAuthenticated: true, client: {}, isLoading: false, checkAuth: vi.fn(() => Promise.resolve()) });
    renderHook(() => useAuthGate());
    act(() => store.set({ isAuthenticated: false, client: null }));
    await waitFor(() => expect(redirect.toLogin).toHaveBeenCalledTimes(1));
  });
});

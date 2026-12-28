import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());

const replace = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  usePathname: () => '/admin/settings',
}));
const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch,
  getPathPrefix: () => '',
  withBasePath: (href: string) => href,
}));
vi.mock('@/components/admin/admin-shell', () => ({
  AdminShell: ({ children, onLogout }: { children: ReactNode; onLogout: () => void }) => (
    <main><button onClick={onLogout}>Sign out</button>{children}</main>
  ),
}));
vi.mock('../_unsaved-changes-guard', () => ({ UnsavedChangesGuard: () => null }));

const { AdminLayoutClient } = await import('../_layout-client');
const { useAdminUnsavedStore } = await import('@/stores/admin-unsaved-store');
const { useToastStore } = await import('@/stores/toast-store');

const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function signOut(answer: () => Promise<Response>) {
  apiFetch.mockImplementation(async (_url: string, init?: { method?: string }) =>
    init?.method === 'DELETE' ? answer() : json({ enabled: true, authenticated: true }));
  render(<AdminLayoutClient><p>page</p></AdminLayoutClient>);
  await screen.findByText('page');
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
}

describe('signing out of the admin', () => {
  beforeEach(() => {
    replace.mockReset();
    apiFetch.mockReset();
    useToastStore.getState().clearToasts();
    useAdminUnsavedStore.setState({ dirty: {}, pendingLeave: null });
  });

  it('goes to the sign-in page once the server signed the session out', async () => {
    await signOut(async () => json({ ok: true }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/admin/login'));
    expect(useToastStore.getState().toasts).toEqual([]);
  });

  it.each([
    ['the reason the server gives', async () => json({ error: 'The sign-out could not be saved.' }, 503), 'The sign-out could not be saved.'],
    ['a failed answer without a reason', async () => new Response('Bad gateway', { status: 502 }), 'Network error. Please try again.'],
    ['a request that did not get through', async () => { throw new TypeError('Failed to fetch'); }, 'Network error. Please try again.'],
  ])('stays and shows %s', async (_what, answer, text) => {
    await signOut(answer);
    expect(await screen.findByText(text)).toBeTruthy();
    expect(replace).not.toHaveBeenCalled();
  });

  it('still asks about unsaved edits after a sign-out that failed', async () => {
    useAdminUnsavedStore.setState({ dirty: { branding: true } });
    await signOut(async () => json({ error: 'Not now.' }, 503));
    act(() => useAdminUnsavedStore.getState().confirmLeave());
    await screen.findByText('Not now.');
    expect(useAdminUnsavedStore.getState().dirty).toEqual({ branding: true });
  });
});

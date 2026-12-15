import type { ReactNode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// With ADMIN_CONFIG_READONLY the panel says up front that nothing can be
// saved (#1249). The wizard's /api/setup/status is gone once setup is done
// (the proxy answers 404 there), so the panel reads it from its own session.

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/admin/settings',
}));
const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch,
  getPathPrefix: () => '',
  withBasePath: (href: string) => href,
}));
vi.mock('@/components/admin/admin-shell', () => ({
  AdminShell: ({ children, configReadOnly }: { children: ReactNode; configReadOnly?: boolean }) => (
    <main data-read-only={configReadOnly ? 'yes' : 'no'}>{children}</main>
  ),
}));
vi.mock('../_unsaved-changes-guard', () => ({ UnsavedChangesGuard: () => null }));

const { AdminLayoutClient } = await import('../_layout-client');

const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('admin panel on a read-only config', () => {
  it('knows the config is read-only without asking the setup wizard', async () => {
    apiFetch.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/setup/')) return new Response('Not Found', { status: 404 });
      return json({ enabled: true, authenticated: true, stalwartAdmin: false, stalwartAutoLogin: false, readOnly: true });
    });

    render(<AdminLayoutClient><p>page</p></AdminLayoutClient>);

    expect(await screen.findByText('page')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('main').dataset.readOnly).toBe('yes'));
    expect(apiFetch.mock.calls.map(([url]) => url)).not.toContain('/api/setup/status');
  });
});

import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { DelegatedConsole } from '../delegated-console';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => {
  const { createTranslator } = await import('use-intl/core');
  const messages = (await import('@/locales/en/common.json')).default;
  return {
    useTranslations: (namespace?: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }),
    useLocale: () => 'en',
    useFormatter: () => ({ dateTime: (d: Date | string) => String(d), relativeTime: (d: Date | string) => String(d), number: (n: number) => String(n) }),
  };
});
vi.mock('../admin-sessions', () => ({ AdminSessions: () => <div>Session controls</div> }));
vi.mock('../logs', () => ({ LogsPage: ({ canExport }: { canExport: boolean }) =>
  <div>{canExport ? 'Export enabled' : 'Read only'}</div> }));

it('lists only effective rights and hides unrelated controls', () => {
  render(<DelegatedConsole permissions={['audit.view']} onLogout={vi.fn()} />);
  fireEvent.click(screen.getByText('Your permissions across this installation'));
  expect(screen.getByText('View audit log')).toBeVisible();
  expect(screen.getByText('Read only')).toBeVisible();
  expect(screen.queryByText('Export audit log')).toBeNull();
  expect(screen.queryByText('Session controls')).toBeNull();
});

it('hides panels and offers a fresh sign-in at the delegation deadline', async () => {
  render(<DelegatedConsole expires={1} permissions={['audit.view']} onLogout={vi.fn()} />);
  expect(await screen.findByText('Sign in again')).toBeVisible();
  expect(screen.queryByText('Read only')).toBeNull();
});

it('uses the server clock if the browser clock is ahead', async () => {
  render(<DelegatedConsole expires={100} serverTime={1} permissions={['audit.view']} onLogout={vi.fn()} />);
  expect(screen.getByText('Read only')).toBeVisible();
  expect(screen.queryByText('Sign in again')).toBeNull();
});

it('loads the assignment report on demand without offering export to a viewer', async () => {
  const fetcher = vi.fn(async () => Response.json({
    generated: 101, total: 1, rows: [{
      principal: 'Review team', issuer: 'https://work.test', kind: 'idp', role: 'reader',
      permissions: ['roles.view'], expires: null, expired: false,
    }],
  }));
  vi.stubGlobal('fetch', fetcher);
  try {
    render(<DelegatedConsole permissions={['roles.view']} onLogout={vi.fn()} />);
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Delegated access report'));
    expect(await screen.findByText('Review team')).toBeVisible();
    expect(screen.queryByText('Export CSV')).toBeNull();
    expect(screen.queryByText('Session controls')).toBeNull();
  } finally { vi.unstubAllGlobals(); }
});

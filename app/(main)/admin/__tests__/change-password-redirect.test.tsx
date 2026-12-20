import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

// After a password change the page takes the admin back to the overview two
// seconds later, unless the admin has left the page by then.

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  usePathname: () => '/admin/change-password',
}));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async () => new Response('{"ok":true}')),
  getPathPrefix: () => '',
  withBasePath: (href: string) => href,
}));
vi.mock('@/components/admin/page-header', () => ({ AdminPageHeader: () => null }));

import ChangePasswordPage from '../change-password/page';

async function changePassword() {
  fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'old-secret' } });
  fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'new-secret-1' } });
  fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'new-secret-1' } });
  await act(async () => {
    fireEvent.submit(screen.getByRole('button', { name: 'Change password' }).closest('form')!);
    await vi.advanceTimersByTimeAsync(0);
  });
}

beforeEach(() => {
  push.mockClear();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the change-password page', () => {
  it('goes back to the overview after a change', async () => {
    render(<ChangePasswordPage />);
    await changePassword();
    expect(push).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(push).toHaveBeenCalledWith('/admin');
  });

  it('stays where the admin went when they left before', async () => {
    const { unmount } = render(<ChangePasswordPage />);
    await changePassword();
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(push).not.toHaveBeenCalled();
  });
});

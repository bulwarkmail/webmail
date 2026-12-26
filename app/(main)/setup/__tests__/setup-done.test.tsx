import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/locales/en/common.json';

// After "Apply and finish" the wizard used to jump to the admin sign-in
// 1.5 seconds later, before its two links could be read or used. The
// finished screen now stays until the admin picks one. When the finish
// signed the admin in, the dashboard button goes straight in.

vi.unmock('next-intl');
const router = vi.hoisted(() => ({ replace: () => {}, push: () => {} }));
const finishBody = vi.hoisted(() => ({ current: { ok: true } as Record<string, unknown> }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async (url: string) => {
    const body = url === '/api/setup/status'
      ? { state: 'bootstrap', authenticated: true, readOnly: false, partialConfig: { jmapServerUrl: 'https://mail.example.com' } }
      : url === '/api/setup/finish' ? finishBody.current : { ok: true };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }),
  getPathPrefix: () => '',
  withBasePath: (p: string) => p,
}));
vi.mock('@/lib/setup/url-token', () => ({ takeSetupTokenFromUrl: () => '' }));

const { default: SetupWizardPage } = await import('../page');

async function finishWizard(beforeFinish?: () => void) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <SetupWizardPage />
    </NextIntlClientProvider>,
  );
  // Starts on Sign-in; Next goes to the admin password.
  await screen.findByRole('heading', { name: en.setup.steps.auth });
  fireEvent.submit(screen.getByRole('button', { name: en.setup.next }).closest('form')!);
  await screen.findByText(en.setup.review.password_title);
  fireEvent.change(screen.getByLabelText(en.setup.review.new_password), { target: { value: 'correct horse battery' } });
  fireEvent.change(screen.getByLabelText(en.setup.review.confirm), { target: { value: 'correct horse battery' } });
  beforeFinish?.();
  fireEvent.submit(screen.getByRole('button', { name: en.setup.review.finish }).closest('form')!);
  await vi.waitFor(() => screen.getByText(en.setup.done.title));
}

afterEach(() => {
  vi.useRealTimers();
});

describe('setup wizard when finished', () => {
  it('leads to the mailbox first, the dashboard second', async () => {
    finishBody.current = { ok: true, signedIn: true };
    await finishWizard();
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/', '/admin']);
  });

  it('stays on the finished screen', async () => {
    finishBody.current = { ok: true };
    const assign = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({
      ...window.location, protocol: 'https:', hostname: 'mail.example.com', assign,
    } as Location);
    // From Finish on, its timers run on fake time, well past the old 1.5 seconds.
    await finishWizard(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(assign).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: en.setup.done.admin_sign_in }).getAttribute('href')).toBe('/admin/login');
  });

  it('opens the dashboard directly when the finish signed the admin in', async () => {
    finishBody.current = { ok: true, signedIn: true };
    await finishWizard();
    expect(screen.getByText(en.setup.done.title)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: en.setup.done.admin_sign_in })).toBeNull();
    expect(screen.getByRole('link', { name: en.setup.done.open_admin }).getAttribute('href')).toBe('/admin');
  });
});

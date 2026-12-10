import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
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

async function finishWizard() {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <SetupWizardPage />
    </NextIntlClientProvider>,
  );
  // Starts on Authentication; Next through Security, Logging and Branding.
  for (const heading of [en.setup.auth.title, en.setup.security.title, en.setup.logging.title, en.setup.branding.title]) {
    await screen.findByText(heading);
    fireEvent.submit(screen.getByRole('button', { name: en.setup.next }).closest('form')!);
  }
  await screen.findByText(en.setup.review.title);
  fireEvent.change(screen.getByLabelText(en.setup.review.new_password), { target: { value: 'correct horse battery' } });
  fireEvent.change(screen.getByLabelText(en.setup.review.confirm), { target: { value: 'correct horse battery' } });
  fireEvent.submit(screen.getByRole('button', { name: en.setup.review.finish }).closest('form')!);
  expect(await screen.findByText(en.setup.done.title)).toBeTruthy();
}

describe('setup wizard when finished', () => {
  it('stays on the finished screen', async () => {
    finishBody.current = { ok: true };
    const assign = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({
      ...window.location, protocol: 'https:', hostname: 'mail.example.com', assign,
    } as Location);
    await finishWizard();
    await new Promise((r) => setTimeout(r, 1800));
    expect(assign).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: en.setup.done.admin_sign_in }).getAttribute('href')).toBe('/admin/login');
  });

  it('opens the dashboard directly when the finish signed the admin in', async () => {
    finishBody.current = { ok: true, signedIn: true };
    await finishWizard();
    expect(screen.queryByRole('link', { name: en.setup.done.admin_sign_in })).toBeNull();
    expect(screen.getByRole('link', { name: en.setup.done.open_admin }).getAttribute('href')).toBe('/admin');
  });
});

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/locales/en/common.json';
import { locales } from '@/i18n/routing';

// The OAuth step asked for the client ID and secret without saying which
// redirect URIs to register at the identity provider. It now lists the
// ones the sign-in sends for this origin, each with a copy button.

vi.unmock('next-intl');
const router = vi.hoisted(() => ({ replace: () => {}, push: () => {} }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async () => new Response(
    JSON.stringify({ state: 'bootstrap', authenticated: true, readOnly: false, partialConfig: { jmapServerUrl: 'https://mail.example.com' } }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )),
  getPathPrefix: () => '',
  withBasePath: (p: string) => p,
}));
vi.mock('@/lib/setup/url-token', () => ({ takeSetupTokenFromUrl: () => '' }));

const { default: SetupWizardPage } = await import('../page');

async function openOAuth() {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <SetupWizardPage />
    </NextIntlClientProvider>,
  );
  await screen.findByRole('heading', { name: en.setup.steps.auth });
  fireEvent.click(screen.getByLabelText(en.setup.auth.oauth));
}

const callback = (locale: string) => `${window.location.origin}/${locale}/auth/callback`;

describe('setup wizard, OAuth redirect URIs', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('lists the callback for this origin and copies it', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await openOAuth();
    expect(screen.getByText(callback('en'))).toBeTruthy();
    expect(screen.queryByText(callback('de'))).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: en.setup.auth.copy_uri.replace('{uri}', callback('en')) }));
    });
    expect(writeText).toHaveBeenCalledWith(callback('en'));
  });

  it('shows one per locale on request', async () => {
    await openOAuth();
    fireEvent.click(screen.getByRole('button', { name: en.setup.auth.redirect_uris_show_all.replace('{count}', String(locales.length)) }));
    for (const locale of locales) expect(screen.getByText(callback(locale))).toBeTruthy();
  });

  it('puts them under NEXT_PUBLIC_BASE_PATH', async () => {
    vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '/webmail/');
    await openOAuth();
    expect(screen.getByText(`${window.location.origin}/webmail/en/auth/callback`)).toBeTruthy();
  });

  it('selects the line when the browser refuses the clipboard', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new Error('denied'); } }, configurable: true });
    await openOAuth();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: en.setup.auth.copy_uri.replace('{uri}', callback('en')) }));
    });
    expect(screen.getByText(en.setup.auth.copy_failed)).toBeTruthy();
    expect(window.getSelection()?.toString()).toBe(callback('en'));
  });
});

import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/locales/en/common.json';

// The installer saves --jmap-url before anyone opens the setup link. The
// wizard's first status load runs before the link's token is accepted and
// can't see it, so the server step must show it once the token is in.

vi.unmock('next-intl');
const router = vi.hoisted(() => ({ replace: () => {}, push: () => {} }));
const server = vi.hoisted(() => {
  let answer = () => {};
  const saved = new Promise<void>((resolve) => { answer = resolve; });
  return { authenticated: false, saved, answer: () => answer() };
});
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async (url: string) => {
    if (url === '/api/setup/token') {
      server.authenticated = true;
      return Response.json({ ok: true });
    }
    if (url === '/api/setup/status') {
      if (server.authenticated) await server.saved;
      return Response.json({
        state: 'bootstrap', authenticated: server.authenticated, readOnly: false,
        partialConfig: server.authenticated ? { jmapServerUrl: 'https://mail.example.com' } : null,
      });
    }
    return Response.json({ ok: true });
  }),
  getPathPrefix: () => '',
  withBasePath: (p: string) => p,
}));
vi.mock('@/lib/setup/url-token', () => ({ takeSetupTokenFromUrl: () => 'a'.repeat(64) }));

const { default: SetupWizardPage } = await import('../page');

describe('setup link', () => {
  it('opens the first step once the JMAP server the installer saved is there', async () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SetupWizardPage />
      </NextIntlClientProvider>,
    );
    // A choice made before the answer would be overwritten by it.
    expect(await screen.findByRole('button', { name: en.setup.welcome.verifying })).toBeTruthy();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryAllByRole('radio')).toHaveLength(0);

    await act(async () => server.answer());
    expect(await screen.findByDisplayValue('https://mail.example.com')).toBeTruthy();
  });
});

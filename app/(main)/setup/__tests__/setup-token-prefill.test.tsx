import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/locales/en/common.json';

// The installer saves --jmap-url before anyone opens the setup link. The
// wizard's first status load runs before the link's token is accepted and
// can't see it, so the server step must show it once the token is in.

vi.unmock('next-intl');
const router = vi.hoisted(() => ({ replace: () => {}, push: () => {} }));
const server = vi.hoisted(() => ({ authenticated: false }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async (url: string) => {
    if (url === '/api/setup/token') {
      server.authenticated = true;
      return Response.json({ ok: true });
    }
    if (url === '/api/setup/status') {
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
  it('shows the JMAP server the installer saved', async () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SetupWizardPage />
      </NextIntlClientProvider>,
    );
    expect(await screen.findByDisplayValue('https://mail.example.com')).toBeTruthy();
  });
});

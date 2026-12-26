import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/locales/en/common.json';

// One click in the console would sign everyone in somewhere else: the admin
// reads which server that replaces and what goes off, and confirms.

vi.unmock('next-intl');
const saved = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => Response.json({ ok: true })));
vi.mock('@/lib/browser-navigation', () => ({ apiFetch: saved, getPathPrefix: () => '', withBasePath: (p: string) => p }));
vi.mock('@/lib/setup/browser-reach', () => ({ mailProxyReachable: async () => true }));

import { UseProxy } from '../use-proxy';
import type { SignInNow } from '@/lib/mail-proxy/types';

const t = en.mail_proxy;
const onSaved = vi.fn();
function open(replaces: SignInNow | null) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <UseProxy route="/api/admin/mail-proxy" label={t.use} onSaved={onSaved} replaces={replaces} />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: t.use }));
}
beforeEach(() => { saved.mockClear(); onSaved.mockClear(); });

it('asks before it replaces another server', async () => {
  open({ server: 'https://stalwart.example.com', stalwartFeatures: true, oauth: true });
  const message = await screen.findByText(/stalwart\.example\.com/);
  expect(message.textContent).toContain('Stalwart features, OAuth2 / OpenID Connect');
  expect(saved).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByRole('button', { name: t.use }).at(-1)!);
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
});

it('says that people sign in with passwords again, before it saves', async () => {
  open({ server: null, stalwartFeatures: false, oauth: false, oauthOnly: true, autoSso: true });
  expect((await screen.findByText(/switches off/)).textContent).toContain(`${en.admin.auth.oauth_only}, ${en.admin.auth.auto_sso}`);
  expect(saved).not.toHaveBeenCalled();
});

it('reports no success when another server has the address', async () => {
  saved.mockResolvedValueOnce(Response.json({ code: 'address_taken' }, { status: 409 }));
  open(null);
  expect(await screen.findByText(t.route_title)).toBeTruthy();
  expect(onSaved).not.toHaveBeenCalled();
});

it('names the issuer to enter when OAuth sign-ins would stop', async () => {
  saved.mockResolvedValueOnce(Response.json({ code: 'issuer_mismatch', server: 'Stalwart', issuer: 'https://id.example.com' }, { status: 409 }));
  open(null);
  expect(await screen.findByText(en.login.error.oauth_issuer_mismatch)).toBeTruthy();
  expect(screen.getByText(/^Stalwart.*https:\/\/id\.example\.com$/)).toBeTruthy();
  expect(onSaved).not.toHaveBeenCalled();
});

it('does not ask when there is nothing to replace', async () => {
  open(null);
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
});

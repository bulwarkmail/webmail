import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/locales/en/common.json';

// A changed mail server can sign people out: the proxy says how many, and
// nothing is saved before the admin has seen it.

vi.unmock('next-intl');
const actions = vi.hoisted(() => [] as string[]);
const refusal = vi.hoisted(() => ({ body: null as unknown }));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    actions.push(body.action);
    if (body.action === 'test') return Response.json({ ok: true, results: [{ service: body.service, status: 'ok' }] });
    if (body.action === 'save' && refusal.body) return Response.json(refusal.body, { status: 409 });
    return Response.json(body.action === 'preview' ? { signedOut: 3 } : { ok: true });
  },
}));

import { MailServerEditor } from '../mail-server-editor';

it('names the accounts a change signs out before it saves', async () => {
  const service = { host: 'mail.example.com', port: 993, security: 'tls' as const };
  const server = { id: 'example-com', accounts: 4, domains: [], imap: service, smtp: service, sieve: null, carddav: null, caldav: null };
  const onSaved = vi.fn();
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <MailServerEditor route="/api/admin/mail-proxy" initial={server} others={[]} onSaved={onSaved} />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: en.setup.next }));
  fireEvent.change(await screen.findByLabelText(en.mail_proxy.username), { target: { value: 'anna@example.com' } });
  fireEvent.change(screen.getByLabelText(en.mail_proxy.password), { target: { value: 'pw' } });
  fireEvent.click(screen.getByRole('button', { name: en.setup.server.test }));
  await screen.findByText(en.mail_proxy.all_ok);
  fireEvent.click(screen.getByRole('button', { name: en.common.save }));
  expect((await screen.findByText(/signed out: 3/)).textContent).toContain('signatures');
  expect(actions).not.toContain('save');
  fireEvent.click(screen.getByRole('button', { name: en.common.save }));
  await vi.waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(actions.filter((a) => a !== 'test')).toEqual(['preview', 'save']);
});

it('names the server that already has the domain', async () => {
  refusal.body = { error: { code: 'domain_taken', fields: [{ field: 'domains', code: 'domain' }] } };
  const service = { host: 'imap.example.com', port: 993, security: 'tls' as const };
  const server = { id: 'b', accounts: 0, domains: ['example.com'], imap: service, smtp: service, sieve: null, carddav: null, caldav: null };
  const other = { ...server, id: 'a', imap: { ...service, host: 'mail.example.com' } };
  actions.length = 0;
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <MailServerEditor route="/api/admin/mail-proxy" initial={server} others={[other]} onSaved={vi.fn()} />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: en.setup.next }));
  fireEvent.change(await screen.findByLabelText(en.mail_proxy.username), { target: { value: 'anna@example.com' } });
  fireEvent.change(screen.getByLabelText(en.mail_proxy.password), { target: { value: 'pw' } });
  fireEvent.click(screen.getByRole('button', { name: en.setup.server.test }));
  await screen.findByText(en.mail_proxy.all_ok);
  fireEvent.click(screen.getByRole('button', { name: en.common.save }));
  fireEvent.click(await screen.findByRole('button', { name: en.common.save }));
  expect(await screen.findByText(`${en.mail_proxy.error_domain_taken} example.com: mail.example.com`)).toBeTruthy();
});

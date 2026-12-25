import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/locales/en/common.json';

// A changed mail server can sign people out: the proxy says how many, and
// nothing is saved before the admin has seen it.

vi.unmock('next-intl');
const actions = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    actions.push(body.action);
    if (body.action === 'test') return Response.json({ ok: true, results: [{ service: body.service, status: 'ok' }] });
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

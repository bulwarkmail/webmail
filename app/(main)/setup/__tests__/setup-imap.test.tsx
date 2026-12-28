import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/locales/en/common.json';

// "Another mail server" in the wizard: the mail proxy's settings, tested
// with one mailbox login, and then the proxy as Bulwark's server.

vi.unmock('next-intl');
const router = vi.hoisted(() => ({ replace: () => {}, push: () => {} }));
const server = vi.hoisted(() => ({
  calls: [] as Array<{ url: string; method: string; body: Record<string, unknown> | null }>,
  saved: [] as object[],
  connected: true,
  imapPassword: 'right',
  authenticated: true,
}));
const reach = vi.hoisted(() => ({ proxy: true }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/setup/browser-reach', () => ({ reachFromBrowser: async () => 'ok', mailProxyReachable: async () => reach.proxy }));
vi.mock('@/lib/setup/url-token', () => ({ takeSetupTokenFromUrl: () => '' }));

const service = (port: number, security = 'tls') => ({ host: 'mail.example.com', port, security, login: 'address' });
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async (url: string, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    const method = init?.method ?? 'GET';
    server.calls.push({ url, method, body });
    if (url === '/api/setup/status') return Response.json(server.authenticated
      ? { state: 'bootstrap', authenticated: true, readOnly: false, mailProxy: true, partialConfig: {} }
      : { state: 'bootstrap', authenticated: false, readOnly: false, partialConfig: null });
    if (url === '/api/setup/token') server.authenticated = true;
    if (url !== '/api/setup/mail-proxy') return Response.json({ ok: true });
    if (!server.authenticated) return Response.json({ error: 'Wizard session required' }, { status: 401 });
    if (method === 'GET') {
      return Response.json(server.connected
        ? { connected: true, configured: server.saved.length > 0, editable: true, path: null, servers: server.saved }
        : { connected: false, reason: 'not_set_up', installer: false });
    }
    if (body?.action === 'suggest') {
      return Response.json({
        found: true, domain: 'example.com', software: 'Dovecot', notes: [],
        server: { domains: [], imap: service(993), smtp: service(465), sieve: service(4190, 'starttls'), carddav: null, caldav: null },
      });
    }
    if (body?.action === 'test') {
      const ok = body.password === server.imapPassword;
      return Response.json({ ok, results: [ok ? { service: body.service, status: 'ok' } : { service: body.service, status: 'failed', code: 'wrong_password', params: {} }] });
    }
    if (body?.action === 'save') server.saved = [{ id: 'example-com', ...body.server }];
    return Response.json({ ok: true });
  }),
  getPathPrefix: () => '',
  withBasePath: (p: string) => p,
}));

const { default: SetupWizardPage } = await import('../page');
const t = en.mail_proxy;

function open() {
  render(<NextIntlClientProvider locale="en" messages={en}><SetupWizardPage /></NextIntlClientProvider>);
}
async function toTest() {
  open();
  fireEvent.change(await screen.findByLabelText(t.find_label), { target: { value: 'anna@example.com' } });
  fireEvent.click(screen.getByRole('button', { name: en.setup.next }));
  await screen.findByText('Found Dovecot at mail.example.com');
  fireEvent.click(screen.getByRole('button', { name: en.setup.next }));
  await screen.findByText(t.test_body);
}
function test(password: string) {
  fireEvent.change(screen.getByLabelText(t.password), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: en.setup.server.test }));
}
const actions = (action: string) => server.calls.filter((c) => c.body?.action === action);

beforeEach(() => { Object.assign(server, { calls: [], saved: [], connected: true, authenticated: true }); reach.proxy = true; });

describe('setup wizard with an IMAP server', () => {
  it('starts with it when the installer set up the proxy, also right after the token', async () => {
    server.authenticated = false;
    open();
    fireEvent.change(await screen.findByLabelText(en.setup.welcome.token_label), { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: en.setup.welcome.continue }));
    expect(await screen.findByLabelText(t.find_label)).toBeTruthy();
  });

  it('goes from an address to the admin password', async () => {
    await toTest();
    expect(screen.getByLabelText(t.username)).toHaveValue('anna@example.com');
    test('right');
    await screen.findByText(t.all_ok);
    expect(actions('test').map((c) => c.body!.service)).toEqual(['imap', 'smtp', 'sieve']);
    fireEvent.click(screen.getByRole('button', { name: en.common.save }));
    // No sign-in step: the proxy signs in with the mail password only.
    await screen.findByText(en.setup.review.password_title);
    expect(server.calls.find((c) => c.method === 'PUT')!.body).toEqual({ publicUrl: window.location.origin });
    expect(JSON.stringify(actions('save'))).not.toContain('right');
  });

  it('asks which domains sign in here, and adds the one of the tested mailbox', async () => {
    await toTest();
    fireEvent.click(screen.getByRole('button', { name: en.setup.back }));
    const domains = screen.getByLabelText(new RegExp(`^${t.domains}`));
    expect(domains).toHaveValue('example.com');
    fireEvent.change(domains, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: en.setup.next }));
    expect(screen.getByText(t.field_required)).toBeTruthy();
    fireEvent.change(domains, { target: { value: 'example.net, example.org' } });
    fireEvent.click(screen.getByRole('button', { name: en.setup.next }));
    await screen.findByText(t.test_body);
    test('right');
    await screen.findByText(t.all_ok);
    fireEvent.click(screen.getByRole('button', { name: en.common.save }));
    await screen.findByText(en.setup.review.password_title);
    expect((actions('save')[0].body!.server as { domains: string[] }).domains).toEqual(['example.net', 'example.org', 'example.com']);
  });

  it('tries a wrong password once, not once per service', async () => {
    await toTest();
    test('wrong');
    await screen.findByText(t.problem_wrong_password);
    expect(actions('test')).toHaveLength(1);
    expect(screen.getAllByText(t.not_tested)).toHaveLength(2);
    expect(screen.getByRole('button', { name: t.save_anyway })).toBeEnabled();
  });

  it('stops while the browser does not get through to the proxy', async () => {
    server.saved = [{ id: 'example-com', domains: [], imap: service(993), smtp: service(465), sieve: null, carddav: null, caldav: null }];
    reach.proxy = false;
    open();
    fireEvent.click(await screen.findByRole('button', { name: en.setup.next }));
    await screen.findByText(t.route_title);
    expect(server.calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('shows how to add the proxy when there is none', async () => {
    server.connected = false;
    open();
    const file = await screen.findByText(/ghcr\.io\/bulwarkmail\/legacy-proxy:1/);
    expect(within(file.closest('div')!).getByRole('button')).toBeTruthy();
    server.connected = true;
    fireEvent.click(screen.getByRole('button', { name: t.check_again }));
    await waitFor(() => expect(screen.getByLabelText(t.find_label)).toBeTruthy());
  });

  it('asks for the new token when adding the proxy restarted Bulwark', async () => {
    server.connected = false;
    open();
    await screen.findByText(/ghcr\.io\/bulwarkmail\/legacy-proxy:1/);
    server.authenticated = false;
    fireEvent.click(screen.getByRole('button', { name: t.check_again }));
    expect(await screen.findByLabelText(en.setup.welcome.token_label)).toBeTruthy();
    expect(screen.getByText(en.setup.errors.session_expired)).toBeTruthy();
  });
});

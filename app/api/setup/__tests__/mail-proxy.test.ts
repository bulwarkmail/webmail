/**
 * @vitest-environment node
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { logger } from '@/lib/logger';

// Bulwark's server is the only one that talks to the mail proxy: with its
// token, at the address from the environment, and only for the wizard's
// session (or an admin's, app/api/admin/mail-proxy).

const state = vi.hoisted(() => ({ setup: 'bootstrap', session: true, config: {} as Record<string, unknown> }));
vi.mock('@/lib/setup/state', () => ({ detectSetupState: () => state.setup }));
vi.mock('@/lib/setup/session', async () => {
  const { NextResponse } = await import('next/server');
  return { wizardSessionRefusal: async () => (state.session ? null : NextResponse.json({ error: 'Wizard session required' }, { status: 401 })) };
});
const audit = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => {}));
vi.mock('@/lib/admin/audit', () => ({ auditLog: audit }));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    get: (key: string, fallback: unknown) => state.config[key] ?? fallback,
    setAdminConfig: async (updates: Record<string, unknown>) => { Object.assign(state.config, updates); },
  },
}));

import { GET, POST, PUT } from '../mail-proxy/route';
import { POST as saveStep } from '../step/route';

const TOKEN = 'token-of-the-proxy-0123456789-abcdefghij';
const PASSWORD = 'harbor-lantern-42';
const service = { host: 'mail.example.com', port: 993, security: 'tls', login: 'address' };
const mailServer = { domains: [], imap: service, smtp: { ...service, port: 465 }, sieve: null, carddav: null, caldav: null };

let proxy: Server;
let dir: string;
const seen: { method: string; url: string; auth?: string; body: string }[] = [];
let reply: (req: IncomingMessage) => { status: number; body?: unknown; headers?: Record<string, string> };

beforeAll(async () => {
  proxy = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, body });
      const { status, body: answer, headers } = reply(req);
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(answer === undefined ? undefined : JSON.stringify(answer));
    });
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  dir = mkdtempSync(join(tmpdir(), 'mail-proxy-'));
  writeFileSync(join(dir, 'token'), `${TOKEN}\n`);
});
afterAll(async () => {
  rmSync(dir, { recursive: true, force: true });
  await new Promise((resolve) => proxy.close(resolve));
  vi.unstubAllEnvs();
});
beforeEach(() => {
  const { port } = proxy.address() as { port: number };
  vi.stubEnv('LEGACY_PROXY_URL', `http://127.0.0.1:${port}/`);
  vi.stubEnv('LEGACY_PROXY_TOKEN_FILE', join(dir, 'token'));
  seen.length = 0;
  audit.mockClear();
  Object.assign(state, { setup: 'bootstrap', session: true, config: {} });
  reply = (req) => {
    if (req.url!.endsWith('/state')) return { status: 200, body: { api: 1, configured: true, servers: { source: 'app', path: null, editable: true, count: 1 } } };
    if (req.url!.endsWith('/servers') && req.method === 'GET') return { status: 200, body: { servers: [{ id: 'example-com', ...mailServer }] } };
    if (req.url!.endsWith('/servers')) return { status: 201, body: { id: 'example-com', ...mailServer } };
    return { status: 200, body: { ok: true, results: [{ service: 'imap', status: 'ok' }] } };
  };
});

const request = (method: string, body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest('http://localhost/api/setup/mail-proxy', {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

describe('/api/setup/mail-proxy', () => {
  it('is closed without the wizard session, after setup, and to other sites', async () => {
    const all = () => [GET(), POST(request('POST', { action: 'check' })), PUT(request('PUT', { publicUrl: 'https://mail.example.com' }))];
    state.session = false;
    expect((await Promise.all(all())).map((r) => r.status)).toEqual([401, 401, 401]);
    Object.assign(state, { session: true, setup: 'configured' });
    expect((await Promise.all(all())).map((r) => r.status)).toEqual([404, 404, 404]);
    state.setup = 'bootstrap';
    const foreign = { 'sec-fetch-site': 'cross-site' };
    expect((await POST(request('POST', { action: 'check' }, foreign))).status).toBe(403);
    expect((await PUT(request('PUT', { publicUrl: 'https://evil.example' }, foreign))).status).toBe(403);
    expect(seen).toEqual([]);
    expect(state.config).toEqual({});
  });

  it('sends the token to the proxy and to nobody else', async () => {
    const answer = await GET();
    expect(seen.map((s) => s.auth)).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`]);
    const text = await answer.text();
    expect(text).not.toContain(TOKEN);
    expect(JSON.parse(text)).toMatchObject({ connected: true, configured: true, editable: true, servers: [{ id: 'example-com' }] });
  });

  it('passes a test login on without keeping it', async () => {
    const logged = (['error', 'warn', 'info', 'debug'] as const).map((level) => vi.spyOn(logger, level).mockImplementation(() => {}));
    const body = { action: 'test', server: mailServer, username: 'anna@example.com', password: PASSWORD, service: 'imap', extra: 'x' };
    const good = await POST(request('POST', body));
    expect(JSON.parse(seen[0].body)).toEqual({ server: mailServer, username: 'anna@example.com', password: PASSWORD, services: ['imap'] });
    reply = () => ({ status: 500, body: { error: { code: 'failed', message: `could not use ${PASSWORD}` } } });
    const bad = await POST(request('POST', body));
    expect(bad.status).toBe(500);
    for (const res of [good, bad]) expect(await res.text()).not.toContain(PASSWORD);
    expect(JSON.stringify([logged.map((l) => l.mock.calls), audit.mock.calls, state.config])).not.toContain(PASSWORD);
    logged.forEach((l) => l.mockRestore());
  });

  it('keeps to the proxy: no redirects, no path out of a server id, no address from the request', async () => {
    reply = () => ({ status: 307, headers: { location: 'http://127.0.0.1:1/steal' } });
    expect((await POST(request('POST', { action: 'check' }))).status).toBe(503);
    seen.length = 0;
    for (const id of ['../state', 'a/b', 'x?y', '']) {
      expect((await POST(request('POST', { action: 'remove', id }))).status).toBe(400);
      expect((await POST(request('POST', { action: 'save', id, server: mailServer }))).status).toBe(400);
    }
    expect(seen).toEqual([]);
  });

  it('hands on which settings are wrong', async () => {
    reply = () => ({ status: 422, body: { error: { code: 'invalid', message: 'x', fields: [{ field: 'smtp.port', code: 'port', message: 'x' }] } } });
    const res = await POST(request('POST', { action: 'save', server: mailServer }));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: { code: 'invalid', fields: [{ field: 'smtp.port', code: 'port' }] } });
    expect(audit).not.toHaveBeenCalled();
  });

  it('asks how many a change signs out without saving it', async () => {
    reply = (req) => ({ status: 200, body: req.method === 'GET' ? { servers: [] } : { signedOut: 3 } });
    const res = await POST(request('POST', { action: 'preview', id: 'example-com', server: mailServer }));
    expect(await res.json()).toEqual({ signedOut: 3 });
    expect(seen.filter((s) => s.method !== 'GET').map((s) => `${s.method} ${s.url}`)).toEqual(['POST /api/admin/v1/servers/example-com/preview']);
    expect(audit).not.toHaveBeenCalled();
  });

  describe('settings of a saved server that nobody here names', () => {
    const caldav = { host: 'cal.example.com', port: 443, security: 'tls', login: 'address', path: '/dav' };
    const saved = { ...mailServer, caldav: { ...caldav, invitations: 'server', limit: 5 }, archive: { days: 30 } };
    const sent = async (body: Record<string, unknown>) => {
      seen.length = 0;
      const res = await POST(request('POST', { id: 'example-com', ...body }));
      return { status: res.status, writes: seen.filter((s) => s.method !== 'GET').map((s) => JSON.parse(s.body)) };
    };
    beforeEach(() => {
      reply = (req) => ({ status: 200, body: req.method === 'GET' ? { servers: [{ id: 'other' }, { id: 'example-com', accounts: 4, ...saved }] } : { id: 'example-com', ok: true, results: [] } });
    });

    it('go back to the proxy with a save, its check and a test', async () => {
      const server = { ...mailServer, caldav: { ...caldav, port: 8443 } };
      const whole = { ...saved, caldav: { ...saved.caldav, port: 8443 } };
      expect((await sent({ action: 'save', server })).writes).toEqual([whole]);
      expect((await sent({ action: 'preview', server })).writes).toEqual([whole]);
      expect((await sent({ action: 'test', server, service: 'caldav', username: 'a', password: 'b' })).writes[0].server).toEqual(whole);
    });

    it('don\'t win over what was chosen, nor bring back a service that was turned off', async () => {
      const chosen = await sent({ action: 'save', server: { ...mailServer, caldav: { ...caldav, invitations: 'auto' } } });
      expect(chosen.writes[0].caldav).toEqual({ ...saved.caldav, invitations: 'auto' });
      expect((await sent({ action: 'save', server: mailServer })).writes[0].caldav).toBeNull();
    });

    it('stop the save while they can\'t be read', async () => {
      reply = (req) => ({ status: req.method === 'GET' ? 500 : 200, body: {} });
      expect(await sent({ action: 'save', server: mailServer })).toEqual({ status: 503, writes: [] });
    });
  });

  it.each([
    ['a proxy that lists the choices', { invitationSenders: ['auto', 'server', 'somebody-new'] }, undefined, ['auto', 'server']],
    ['a proxy that only names the choice made', {}, 'server', ['auto', 'proxy', 'server']],
    ['a proxy from before the setting', {}, undefined, []],
  ])('knows who can send invitations: %s', async (_proxy, extra, invitations, senders) => {
    const caldav = { host: 'cal.example.com', port: 443, security: 'tls', ...(invitations ? { invitations } : {}) };
    reply = (req) => ({ status: 200, body: req.url!.endsWith('/state') ? { api: 1, ...extra } : { servers: [{ id: 'a', ...mailServer, caldav }] } });
    expect((await (await GET()).json()).invitationSenders).toEqual(senders);
  });

  it('saves every domain of a server that has hundreds', async () => {
    const domains = Array.from({ length: 300 }, (_, i) => `mail${i}.example.com`);
    await POST(request('POST', { action: 'save', server: { ...mailServer, domains } }));
    expect(JSON.parse(seen[0].body).domains).toEqual(domains);
  });

  it('records a saved server', async () => {
    expect((await POST(request('POST', { action: 'save', server: mailServer }))).status).toBe(201);
    expect(audit.mock.calls[0].slice(0, 2)).toEqual(['mail_proxy.save', { id: 'example-com', imap: 'mail.example.com' }]);
  });

  it('says what is missing instead of failing', async () => {
    vi.stubEnv('LEGACY_PROXY_URL', '');
    expect(await (await GET()).json()).toMatchObject({ connected: false, reason: 'not_set_up' });
    vi.stubEnv('LEGACY_PROXY_URL', 'http://127.0.0.1:1');
    expect(await (await GET()).json()).toMatchObject({ connected: false, reason: 'no_answer' });
    vi.stubEnv('LEGACY_PROXY_TOKEN_FILE', join(dir, 'none'));
    expect(await (await GET()).json()).toMatchObject({ connected: false, reason: 'not_set_up' });
  });

  it('makes the proxy the server: the public address for browsers, its own for Bulwark', async () => {
    const internal = process.env.LEGACY_PROXY_URL!.replace(/\/$/, '');
    state.config.oauthEnabled = true;
    const put = await PUT(request('PUT', { publicUrl: 'https://mail.example.com/', internalUrl: 'http://169.254.169.254' }));
    expect(put.status).toBe(200);
    // Stalwart features and OAuth stay as they are until the last step, so
    // that going back to Stalwart doesn't lose them.
    expect(state.config).toEqual({ jmapServerUrl: 'https://mail.example.com', jmapInternalServerUrl: internal, oauthEnabled: true });
    for (const publicUrl of ['javascript:alert(1)', 'https://user:pw@mail.example.com', 'https://mail.example.com/?x=1', 7]) {
      expect((await PUT(request('PUT', { publicUrl }))).status).toBe(400);
    }

    // Stalwart after all: Bulwark's own requests must leave the proxy.
    await saveStep(new NextRequest('http://localhost/api/setup/step', {
      method: 'POST', body: JSON.stringify({ step: 'server', values: { jmapServerUrl: 'https://stalwart.example.com' } }),
    }));
    expect(state.config).toEqual({ jmapServerUrl: 'https://stalwart.example.com', jmapInternalServerUrl: '', oauthEnabled: true });
  });

  it('refuses a body larger than the proxy takes', async () => {
    const res = await POST(request('POST', { action: 'suggest', query: 'x'.repeat(65 * 1024) }));
    expect(res.status).toBe(400);
    expect(seen).toEqual([]);
  });

  it('shows only the fields it knows of an answer', async () => {
    const secret = 'not-for-the-browser';
    const results = [{ service: 'imap', status: 'failed', code: 'refused', params: { host: 'mail.example.com', port: 993, secret }, message: secret }, { service: secret, status: 'ok' }];
    reply = (req) => ({
      status: 200,
      body: req.url!.endsWith('/suggest')
        ? { found: true, domain: 'example.com', server: { ...mailServer, secret }, software: 'Dovecot', notes: [{ code: 'gmail_app_password', message: secret }], secret }
        : { ok: false, results, secret, signedOut: 2, servers: [{ id: 'example-com', secret, services: [{ service: 'imap', reachable: true, secret }] }] },
    });
    const bodies = [
      { action: 'suggest', query: 'example.com' },
      { action: 'test', server: mailServer, username: 'a', password: 'b', service: 'imap' },
      { action: 'check' },
      { action: 'preview', id: 'example-com', server: mailServer },
      { action: 'save', id: 'example-com', server: mailServer },
      { action: 'remove', id: 'example-com' },
    ];
    const answers = await Promise.all(bodies.map(async (body) => (await POST(request('POST', body))).json()));
    expect(JSON.stringify(answers)).not.toContain(secret);
    expect(answers[0]).toMatchObject({ found: true, domain: 'example.com', software: 'Dovecot', server: mailServer, notes: [{ code: 'gmail_app_password' }] });
    expect(answers[1]).toEqual({ ok: false, results: [{ service: 'imap', status: 'failed', code: 'refused', params: { host: 'mail.example.com', port: 993 } }] });
    expect(answers[2]).toEqual({ servers: [{ id: 'example-com', services: [{ service: 'imap', reachable: true }] }] });
    expect(answers[3]).toEqual({ signedOut: 2 });
  });

  it('does not use a proxy it is too old for', async () => {
    reply = () => ({ status: 200, body: { api: 2, configured: true } });
    expect(await (await GET()).json()).toMatchObject({ connected: false, reason: 'too_new' });
    expect((await PUT(request('PUT', { publicUrl: 'https://mail.example.com' }))).status).toBe(409);
  });

  it('is not chosen before it has a mail server', async () => {
    reply = (req) => (req.url!.endsWith('/state')
      ? { status: 200, body: { configured: false, servers: { source: 'app', editable: true } } }
      : { status: 200, body: { servers: [] } });
    expect((await PUT(request('PUT', { publicUrl: 'https://mail.example.com' }))).status).toBe(409);
    expect(state.config).toEqual({});
  });
});

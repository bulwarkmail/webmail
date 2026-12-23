// @vitest-environment node
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A stored login is checked with the same session request as the sign-in was.
// Wherever the sign-in check follows the mail server's redirect, the later
// check follows it too: a login that was let in stays confirmed.

const config = vi.hoisted(() => new Map<string, unknown>());
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: { ensureLoaded: async () => {}, get: (key: string, fallback: unknown) => config.get(key) ?? fallback },
}));
vi.mock('@/lib/logger', () => ({ logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} } }));

import { fetchJmapSessionIdentity } from '@/lib/auth/verify-jmap-auth';
import { resetCredentialLivenessForTests, storedCredentialLiveness } from '@/lib/stalwart/credential-liveness';
import { resetStoredCredentialBudgetForTests } from '@/lib/stalwart/stored-credential-budget';

const AUTH = `Basic ${Buffer.from('user@example.org:pw').toString('base64')}`;
const PUBLIC = 'https://mail.example.org';
const servers: http.Server[] = [];
let accepts = true;

async function host(answer: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<number> {
  const server = http.createServer(answer);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

function session(req: http.IncomingMessage, res: http.ServerResponse) {
  const ok = accepts && req.headers.authorization === AUTH;
  res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
  res.end(ok ? JSON.stringify({ apiUrl: '/jmap/', username: 'user@example.org', accounts: {} }) : '');
}

/** A mail server that sends its discovery address on to `location`, and takes the login there. */
const mailServer = (location: (req: http.IncomingMessage) => string) => host((req, res) => {
  if (req.url !== '/.well-known/jmap') return session(req, res);
  res.writeHead(307, { location: location(req) });
  res.end();
});

beforeEach(() => {
  accepts = true;
  config.set('jmapServerUrl', PUBLIC);
  resetStoredCredentialBudgetForTests();
  resetCredentialLivenessForTests();
});
afterEach(async () => {
  config.clear();
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

async function bothChecks(url: string) {
  const signIn = await fetchJmapSessionIdentity(url, AUTH, { trusted: true }).then(() => 'valid', (error: { status: number }) => error.status);
  return { signIn, stored: await storedCredentialLiveness(url, AUTH) };
}

describe('a stored login is confirmed where the sign-in was', () => {
  it.each([
    ['a path', () => '/jmap/session'],
    ['its internal address', (req: http.IncomingMessage) => `http://${req.headers.host}/jmap/session`],
    ['its public address', () => `${PUBLIC}/jmap/session`],
  ])('by a server at an internal address that redirects to %s', async (_what, location) => {
    config.set('jmapInternalServerUrl', `http://127.0.0.1:${await mailServer(location)}`);
    expect(await bothChecks(PUBLIC)).toEqual({ signIn: 'valid', stored: 'valid' });
    resetCredentialLivenessForTests();
    resetStoredCredentialBudgetForTests();
    accepts = false;
    expect(await bothChecks(PUBLIC)).toEqual({ signIn: 401, stored: 'refused' });
  });

  it('by a configured address that sends people on to another host', async () => {
    const mail = await host(session);
    const url = `http://localhost:${await mailServer(() => `http://127.0.0.1:${mail}/jmap/session`)}`;
    config.set('jmapServerUrl', url);
    expect(await bothChecks(url)).toEqual({ signIn: 'valid', stored: 'valid' });
  });
});

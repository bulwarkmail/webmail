import { afterEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '@/lib/jmap/client';
import { isUnsupportedStalwart, STALWART_TOO_OLD } from '@/lib/jmap/core/server-floor';
import { discoveredStalwartFloor } from '@/lib/oauth/stalwart-floor';
import { classifyLoginError } from '@/stores/auth/login-errors';
import en from '@/locales/en/common.json';

// Bulwark needs Stalwart 1.0.3 or later. A 0.16 session marks its accounts
// with urn:stalwart:jmap but lists no principals:owner, which 1.0 lists in
// every account; signing in there says so instead of failing further on.

const SERVER = 'https://mail.example.com';
const OWNER = { 'urn:ietf:params:jmap:principals:owner': { accountIdForPrincipal: 'a', principalId: 'a' } };

function session(accountCapabilities: Record<string, unknown>) {
  return {
    capabilities: { 'urn:ietf:params:jmap:core': {}, 'urn:ietf:params:jmap:mail': {} },
    accounts: { a: { name: 'alice@example.com', isPersonal: true, accountCapabilities: { 'urn:ietf:params:jmap:mail': {}, ...accountCapabilities } } },
    primaryAccounts: { 'urn:ietf:params:jmap:mail': 'a' },
    apiUrl: `${SERVER}/jmap/`,
    downloadUrl: `${SERVER}/jmap/download/{accountId}/{blobId}/{name}`,
  };
}

function serve(body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a Stalwart older than Bulwark supports', () => {
  it('is told apart by its session', () => {
    expect(isUnsupportedStalwart(session({ 'urn:stalwart:jmap': {} }))).toBe(true);
    expect(isUnsupportedStalwart(session({ 'urn:stalwart:jmap': {}, ...OWNER }))).toBe(false);
    // Another JMAP server (the legacy-proxy) has neither.
    expect(isUnsupportedStalwart(session({}))).toBe(false);
  });

  it('stops the sign-in with its own message', async () => {
    serve(session({ 'urn:stalwart:jmap': {} }));
    const client = new JMAPClient(SERVER, 'alice', 'pw');
    const error = await client.connect().then(() => null, (e: unknown) => e);
    client.disconnect();

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(STALWART_TOO_OLD);
    expect(classifyLoginError(error)).toBe('server_too_old');
    expect(en.login.error.server_too_old).toBe(
      'This server runs a Stalwart older than 1.0.3. Bulwark needs Stalwart 1.0.3 or later. Update Stalwart, or use Bulwark 1.22 until then.',
    );
  });

  it('signs in on Stalwart 1.x', async () => {
    serve(session({ 'urn:stalwart:jmap': {}, ...OWNER }));
    const client = new JMAPClient(SERVER, 'alice', 'pw');
    await expect(client.connect()).resolves.toBeUndefined();
    client.disconnect();
  });
});

describe('discoveredStalwartFloor', () => {
  const stalwart = (scopes: string[], issuer = 'https://mail.example.com') => ({ issuer, token_endpoint: `${issuer.replace(/\/+$/, '')}/auth/token`, scopes_supported: scopes });

  it('reads Stalwart\'s own document, under an issuer that may be another host', () => {
    expect(discoveredStalwartFloor(stalwart(['openid', 'urn:stalwart:oauth:scope:full']))).toBe('supported');
    expect(discoveredStalwartFloor(stalwart(['openid']))).toBe('too_old');
    expect(discoveredStalwartFloor(stalwart(['openid'], 'https://auth.example.com/'))).toBe('too_old');
  });

  it('says nothing about another provider\'s document or one it cannot read', () => {
    expect(discoveredStalwartFloor({ issuer: 'https://idp.example.com/realms/x', token_endpoint: 'https://idp.example.com/realms/x/protocol/openid-connect/token', scopes_supported: ['openid'] })).toBe('unknown');
    expect(discoveredStalwartFloor({ issuer: 'https://mail.example.com', token_endpoint: 'https://mail.example.com/auth/token' })).toBe('unknown');
    expect(discoveredStalwartFloor(null)).toBe('unknown');
  });
});

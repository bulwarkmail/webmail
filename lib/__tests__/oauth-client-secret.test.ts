// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** Which client secret belongs to a server of the list (lib/oauth/token-exchange.ts). */

const warn = vi.hoisted(() => vi.fn());
vi.mock('@/lib/logger', () => ({ logger: { warn, error: vi.fn(), debug: vi.fn(), info: vi.fn() } }));

let config: Record<string, unknown> = {};
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: { get: (key: string, fallback: unknown) => (key in config ? config[key] : fallback) },
}));

import { clientSecretMethod, getClientSecret, hasClientSecret, reportServersWithoutClientSecret } from '@/lib/oauth/token-exchange';

const dir = mkdtempSync(path.join(tmpdir(), 'bw-client-secret-'));
const file = path.join(dir, 'secret');
writeFileSync(file, 'from-file\n');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const list = (oauth?: Record<string, string>) => { config.jmapServers = [{ id: 'b', label: 'B', url: 'https://mail.b.example', oauth }]; };

beforeEach(() => {
  warn.mockClear();
  config = {
    jmapServerUrl: 'https://mail.example',
    oauthIssuerUrl: 'https://login.example/realms/mail',
    oauthClientId: 'webmail',
    oauthClientSecret: 'global',
    oauthTokenAuthMethod: 'client_secret_basic',
  };
});

describe('the client secret of a listed server', () => {
  it.each([
    ['names neither client nor issuer', undefined],
    ['names the global client', { clientId: 'webmail' }],
    ['names the global issuer', { issuerUrl: 'https://login.example/realms/mail' }],
    ['writes the global issuer differently', { clientId: 'webmail', issuerUrl: 'https://LOGIN.example:443/realms/mail/' }],
  ])('is the global one when it %s', (_name, oauth) => {
    list(oauth);
    expect(getClientSecret('b')).toBe('global');
    expect(clientSecretMethod(undefined, 'b')).toBe('client_secret_basic');
    reportServersWithoutClientSecret();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['a client id of its own', { clientId: 'webmail-b' }],
    ['a client id of its own at the global issuer', { clientId: 'webmail-b', issuerUrl: 'https://login.example/realms/mail' }],
    ['an issuer of its own', { issuerUrl: 'https://login.b.example' }],
    ['the global client id at an issuer of its own', { clientId: 'webmail', issuerUrl: 'https://login.b.example' }],
    ['another path on the global issuer', { clientId: 'webmail', issuerUrl: 'https://login.example/realms/other' }],
  ])('is none with %s, and the log names the server', (_name, oauth) => {
    list(oauth);
    expect(getClientSecret('b')).toBe('');
    expect(hasClientSecret('b')).toBe(false);
    reportServersWithoutClientSecret();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/"b".*clientSecretFile/);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('"global"');
  });

  it('is its own from a file, sent by its own setting', () => {
    list({ clientId: 'webmail-b', clientSecretFile: file });
    expect(getClientSecret('b')).toBe('from-file');
    expect(clientSecretMethod(undefined, 'b')).toBe('client_secret_post');
    reportServersWithoutClientSecret();
    expect(warn).not.toHaveBeenCalled();
  });

  it('is reported when its file cannot be read, with or without a global one', () => {
    list({ clientId: 'webmail-b', clientSecretFile: path.join(dir, 'missing') });
    delete config.oauthClientSecret;
    expect(getClientSecret('b')).toBe('');
    reportServersWithoutClientSecret();
    expect(warn.mock.calls[0][0]).toContain("can't be read");
  });

  it('is none, not the global one, while the file named for it cannot be read', () => {
    list({ clientSecretFile: path.join(dir, 'missing') });
    expect(getClientSecret('b')).toBe('');
    reportServersWithoutClientSecret();
    expect(warn.mock.calls[0][0]).toContain("can't be read");
  });

  it('is not missed while there is no global one', () => {
    delete config.oauthClientSecret;
    list({ clientId: 'webmail-b' });
    reportServersWithoutClientSecret();
    expect(warn).not.toHaveBeenCalled();
  });

  it('compares with the configured mail server as provider when no global issuer is set', () => {
    delete config.oauthIssuerUrl;
    list({ issuerUrl: 'https://mail.example/' });
    expect(getClientSecret('b')).toBe('global');
    list({ issuerUrl: 'https://mail.b.example' });
    expect(getClientSecret('b')).toBe('');
  });
});

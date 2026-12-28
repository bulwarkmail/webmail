/**
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { cookieJar } from './helpers/mail-admin-rig';

// A window goes on with the account it loaded, while another window signs that one out and
// somebody else in to its cookie slot. Its requests must not run as the new one.

vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: vi.fn(async () => {}),
    get: vi.fn((key: string, fallback: unknown) => (key === 'jmapServerUrl' ? 'https://Mail.example.org/' : fallback)),
    getPolicy: vi.fn(() => ({ features: {} })),
  },
}));
vi.mock('@/lib/setup/state', () => ({ detectSetupState: () => 'configured' }));

vi.mock('next-intl/middleware', async () => {
  const { NextResponse } = await import('next/server');
  return { default: () => () => NextResponse.next() };
});

import { proxy } from '@/proxy';
import { SLOT_ACCOUNT_HEADER, SLOT_HEADER, SLOT_REFUSED_HEADER } from '@/lib/auth/slot-account';
import { setStalwartAuthContextInStore } from '@/lib/stalwart/auth-context';

const MAIL = 'https://mail.example.org';
const jar = new Map<string, string>();

function signIn(slot: number, username: string, accountName?: string) {
  setStalwartAuthContextInStore(cookieJar(jar) as never, slot, { serverUrl: MAIL, username, authHeader: 'Basic x', ...(accountName ? { accountName } : {}) });
}

function ask(slot: number, account?: [serverUrl: string, username: string]) {
  return proxy(new NextRequest('https://webmail.example.org/api/webdav', {
    headers: {
      cookie: [...jar].map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('; '),
      [SLOT_HEADER]: String(slot),
      ...(account ? { [SLOT_ACCOUNT_HEADER]: encodeURIComponent(JSON.stringify(account)) } : {}),
    },
  }));
}

beforeEach(() => {
  jar.clear();
  vi.stubEnv('SESSION_SECRET', 'a'.repeat(64));
  signIn(0, 'carol@example.org');
});
afterEach(() => vi.unstubAllEnvs());

describe('a request for the account in a cookie slot', () => {
  it.each([
    ['another account', 'alice@example.org', MAIL],
    ['the same name on another server', 'carol@example.org', 'https://mail.example.net'],
  ])('is refused while the slot holds %s', async (_who, username, server) => {
    const response = await ask(0, [server, username]);
    expect(response.status).toBe(409);
    expect(response.headers.has(SLOT_REFUSED_HEADER)).toBe(true);
    expect(await response.json()).toEqual({ error: 'slot_of_other_account' });
  });

  it('goes on for its own account, however the name and the server are written', async () => {
    signIn(1, 'jörg', 'jörg@example.org');
    expect((await ask(0, ['https://mail.example.org/', 'Carol@example.org'])).status).toBe(200);
    expect((await ask(1, [MAIL, 'jörg'])).status).toBe(200);
    expect((await ask(1, [MAIL, 'jörg@example.org'])).status).toBe(200);
  });

  it('is the route\'s to answer when the slot is empty', async () => {
    expect((await ask(3, [MAIL, 'alice@example.org'])).status).toBe(200);
  });

  it('goes by the slot alone in a window of an older version, which names no account', async () => {
    expect((await ask(0)).status).toBe(200);
  });
});

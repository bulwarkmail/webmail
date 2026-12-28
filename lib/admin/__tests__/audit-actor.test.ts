// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Who an audit entry is by. Every admin used to be the same anonymous
// "admin": the session carried no name and the log only an address. A
// session a mail account opens now carries that account's name, and each
// entry written in it says so.

const jar = new Map<string, string>();
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => { jar.set(name, value); },
    delete: (name: string) => { jar.delete(name); },
  }),
}));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import { auditLog, readAuditLog } from '../audit';
import { adminActor, createAdminSession, currentAdminActor, decodeSession } from '../session';
import { formatAuditActor } from '../audit-format';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';

let dir: string;
const lastEntry = async () => {
  const lines = (await readFile(path.join(dir, 'state', 'audit.log'), 'utf-8')).split('\n').filter(Boolean);
  return JSON.parse(lines[lines.length - 1]) as Record<string, unknown>;
};

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'bw-audit-actor-'));
  vi.stubEnv('ADMIN_STATE_DIR', path.join(dir, 'state'));
  vi.stubEnv('SESSION_SECRET', 'a'.repeat(64));
  resetLocalStoreForTests();
  jar.clear();
});

afterEach(async () => {
  resetLocalStoreForTests();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe('the admin session names who opened it', () => {
  it('keeps the account and the route it came in by', () => {
    const payload = decodeSession(createAdminSession(0, { slot: 2, name: 'alice@example.com', via: 'group' }), false);
    expect(payload).toMatchObject({ slot: 2, name: 'alice@example.com', via: 'group' });
    expect(adminActor(payload!)).toEqual({ via: 'group', name: 'alice@example.com' });
  });

  it('names no one for the admin password', () => {
    const payload = decodeSession(createAdminSession(0), false);
    expect(payload).not.toHaveProperty('name');
    expect(adminActor(payload!)).toEqual({ via: 'password' });
  });

  it('does not call a mail login without a recorded route the admin password', () => {
    // A session a mail login opened before sessions carried a name.
    const payload = decodeSession(createAdminSession(0, { slot: 0 }), false);
    expect(adminActor(payload!)).toBeUndefined();
  });

  it('trims the name and cuts one that is too long', () => {
    const payload = decodeSession(createAdminSession(0, { slot: 0, name: `  ${'a'.repeat(400)}  `, via: 'superuser' }), false);
    expect(payload!.name).toBe('a'.repeat(256));
  });

  it('reads the actor of the request from its cookie, and none from a cookie that is no session', async () => {
    expect(await currentAdminActor()).toBeUndefined();
    jar.set('admin_session', 'made-up');
    expect(await currentAdminActor()).toBeUndefined();
    jar.set('admin_session', createAdminSession(0, { slot: 0, name: 'bob@example.com', via: 'account_list' }));
    expect(await currentAdminActor()).toEqual({ via: 'account_list', name: 'bob@example.com' });
  });
});

describe('audit entries say who they are by', () => {
  it('names the account of the session the entry is written in', async () => {
    jar.set('admin_session', createAdminSession(0, { slot: 0, name: 'alice@example.com', via: 'superuser' }));
    await auditLog('config.update', { changes: [] }, '203.0.113.1');
    expect((await lastEntry()).actor).toEqual({ via: 'superuser', name: 'alice@example.com' });
    expect(formatAuditActor((await readAuditLog()).entries[0].actor)).toBe('alice@example.com');
  });

  it('says "admin password" for a session opened with it', async () => {
    jar.set('admin_session', createAdminSession(0));
    await auditLog('policy.update', {}, '203.0.113.1');
    expect((await lastEntry()).actor).toEqual({ via: 'password' });
    expect(formatAuditActor({ via: 'password' })).toBe('Admin password');
  });

  it('takes the actor it is handed over the one in the cookies', async () => {
    // A sign-in: the cookie still holds the session it replaces.
    jar.set('admin_session', createAdminSession(0));
    await auditLog('admin.login', { method: 'stalwart' }, '203.0.113.1', { via: 'group', name: 'carol@example.com' });
    expect((await lastEntry()).actor).toEqual({ via: 'group', name: 'carol@example.com' });
  });

  it('names no one when told the entry is nobody\'s', async () => {
    jar.set('admin_session', createAdminSession(0, { slot: 0, name: 'alice@example.com', via: 'superuser' }));
    await auditLog('admin.login_failed', {}, '203.0.113.1', null);
    expect(await lastEntry()).not.toHaveProperty('actor');
  });

  it('names no one without an admin session', async () => {
    await auditLog('device.wipe_confirm', {}, '203.0.113.1');
    expect(await lastEntry()).not.toHaveProperty('actor');
    expect(formatAuditActor(undefined)).toBe('');
  });
});

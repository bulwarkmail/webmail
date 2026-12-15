// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setStoreForTests } from '@/lib/shared-store';
import { separateFakeStore } from './shared-store-fake';
import { isAdminSessionRevoked, resetAdminCacheForTests, revokeAdminSession } from '../password';
import { recordSession, listSessions, revokeSelectedSessions } from '../session-inventory';
import type { AdminSessionPayload } from '../types';

const session = (sid: string): AdminSessionPayload => ({
  sid, gen: 0, role: 'admin', iat: 100, exp: 500, slot: 1, via: 'group', name: 'Jo',
});

describe.each(['local', 'shared'])('admin sessions in %s storage', mode => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'bw-sessions-'));
    vi.stubEnv('ADMIN_STATE_DIR', dir);
    vi.stubEnv('ADMIN_SESSION_INVENTORY', 'true');
    vi.spyOn(Date, 'now').mockReturnValue(120000);
    if (mode === 'shared') setStoreForTests(separateFakeStore(dir));
  });
  afterEach(() => {
    resetAdminCacheForTests();
    setStoreForTests(null);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('survives restart, hides internal identifiers and revokes just the selected sessions', async () => {
    const current = session('private-current');
    const others = ['private-one', 'private-two'].map(session);
    await Promise.all([current, ...others].map(s => recordSession(s, 'Firefox')));
    resetAdminCacheForTests();
    const rows = await listSessions(current, true);
    expect(rows).toHaveLength(3);
    expect(JSON.stringify(rows)).not.toContain('private-');
    const selected = rows.filter(r => !r.current).map(r => r.id);
    expect((await revokeSelectedSessions(current, rows.map(r => r.id))).map(r => r.id)).toEqual(selected);
    resetAdminCacheForTests();
    expect(await isAdminSessionRevoked(current.sid)).toBe(false);
    for (const other of others) expect(await isAdminSessionRevoked(other.sid)).toBe(true);
    expect((await revokeSelectedSessions(current, selected)).map(r => r.id)).toEqual([]);
    expect(await listSessions(current, true)).toHaveLength(1);
  });

  it('excludes expired, signed-out, previous generation and disabled password sessions', async () => {
    const current = session('current');
    await recordSession(current, 'Firefox');
    await recordSession({ ...session('pw'), slot: undefined, via: undefined, name: undefined }, '');
    expect(await listSessions(current, false)).toHaveLength(1);
    expect(await listSessions({ ...current, gen: 1 }, true)).toEqual([]);
    await revokeAdminSession(current.sid, current.exp);
    await recordSession(current, '');
    expect(await listSessions(current, true)).toHaveLength(1);
    vi.mocked(Date.now).mockReturnValue(501000);
    expect(await listSessions(current, true)).toEqual([]);
  });
});

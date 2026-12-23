// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getLoginCounts, MAX_LOGIN_RECORDS, recordLogin } from '@/lib/telemetry/login-tracker';
import { telemetryDocs } from '@/lib/telemetry/state';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';

const MAIL = 'https://mail.example';
const HOUR = 60 * 60 * 1000;
let dir: string;
let now: number;

const stored = async () => {
  const doc = await telemetryDocs().get('logins.json');
  return doc ? (JSON.parse(doc.data.toString('utf8')) as { records: Array<{ id: string; lastLoginAt: string }> }).records : [];
};
const version = async () => (await telemetryDocs().get('logins.json'))?.version;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'login-tracker-'));
  vi.stubEnv('TELEMETRY_DATA_DIR', dir);
  vi.stubEnv('ADMIN_STATE_DIR', dir);
  resetLocalStoreForTests();
  now = Date.UTC(2026, 11, 1);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
});
afterEach(() => {
  vi.useRealTimers();
  resetLocalStoreForTests();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('the list of accounts that signed in', () => {
  it('counts an account once, and those of the last week', async () => {
    await recordLogin('ann', MAIL);
    vi.setSystemTime(now + 30 * 24 * HOUR);
    await recordLogin('ben', MAIL);
    await recordLogin('Ben ', `${MAIL}/`);
    expect(await getLoginCounts()).toEqual({ total: 2, active7d: 1 });
    vi.setSystemTime(now + 31 * 24 * HOUR);
    await recordLogin('ann', MAIL);
    expect(await getLoginCounts()).toEqual({ total: 2, active7d: 2 });
  });

  it('is written at most once an hour for the same account', async () => {
    await recordLogin('ann', MAIL);
    const first = await version();
    vi.setSystemTime(now + HOUR - 1);
    await recordLogin('ann', MAIL);
    expect(await stored()).toEqual([expect.objectContaining({ lastLoginAt: new Date(now).toISOString() })]);
    expect(await version()).toBe(first);
    vi.setSystemTime(now + HOUR);
    await recordLogin('ann', MAIL);
    expect(await stored()).toEqual([expect.objectContaining({ lastLoginAt: new Date(now + HOUR).toISOString() })]);
  });

  it('keeps the latest accounts when there are more than it holds', async () => {
    // The newest first, as a list from an earlier version may be.
    const records = Array.from({ length: MAX_LOGIN_RECORDS }, (_, i) => ({ id: `r${i}`, lastLoginAt: new Date(now - i * 1000).toISOString() }));
    await telemetryDocs().put('logins.json', JSON.stringify({ records }));
    await recordLogin('ann', MAIL);
    const ids = (await stored()).map((rec) => rec.id);
    expect(ids).toHaveLength(MAX_LOGIN_RECORDS);
    expect(ids).toContain('r0');
    expect(ids).not.toContain(`r${MAX_LOGIN_RECORDS - 1}`);
    expect(ids.at(-1)).not.toMatch(/^r/);
  });
});

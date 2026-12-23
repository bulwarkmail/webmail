/**
 * @vitest-environment node
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decryptSession, encryptSession } from '@/lib/auth/crypto';
import { openEnvelope, sealEnvelope, sessionKey } from '@/lib/auth/envelope';
import { loadUserSettings, saveUserSettings, settingsId, updateUserSettings } from '@/lib/settings-sync';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';

// Remembered sign-ins (a cookie) and synced settings (a stored file) are
// sealed the same way. Each says which it is, so one is never read as the
// other, and what earlier versions sealed keeps opening.

const SERVER = 'https://mail.example.org';
const SESSION_SHAPED = { v: 1, serverUrl: SERVER, username: 'boss@example.org', password: 'x', signedInAt: 4070908800000, accountName: 'boss@example.org', remember: true };
let dir: string;

const file = () => path.join(dir, `${settingsId('user@example.org', SERVER)}.enc`);
const seal = (value: unknown) => sealEnvelope(sessionKey(), JSON.stringify(value));

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'bw-kept-apart-'));
  vi.stubEnv('SESSION_SECRET', 'k'.repeat(64));
  vi.stubEnv('SETTINGS_DATA_DIR', dir);
  resetLocalStoreForTests();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('stored settings as a session cookie', () => {
  it.each([
    ['shaped like a session', SESSION_SHAPED],
    ['naming themselves a session', { ...SESSION_SHAPED, p: 'mail-session' }],
  ])('do not open, %s', async (_label, settings) => {
    await saveUserSettings('user@example.org', SERVER, settings);
    expect(decryptSession(readFileSync(file()).toString('base64'))).toBeNull();
    await updateUserSettings('user@example.org', SERVER, () => settings);
    expect(decryptSession(readFileSync(file()).toString('base64'))).toBeNull();
  });

  it('do not open when an earlier version stored them with any setting of their own', () => {
    expect(decryptSession(seal({ ...SESSION_SHAPED, theme: 'dark' }).toString('base64'))).toBeNull();
    expect(decryptSession(seal({ ...SESSION_SHAPED, remember: 'yes' }).toString('base64'))).toBeNull();
  });
});

describe('a session as stored settings', () => {
  it('reads as no settings', async () => {
    writeFileSync(file(), Buffer.from(encryptSession(SERVER, 'boss@example.org', 'pw'), 'base64'));
    expect(await loadUserSettings('user@example.org', SERVER)).toBeNull();
    writeFileSync(file(), seal(SESSION_SHAPED));
    expect(await loadUserSettings('user@example.org', SERVER)).toBeNull();
  });
});

describe('what is in use', () => {
  it('keeps opening: a cookie and settings from before they said what they are', async () => {
    expect(decryptSession(seal(SESSION_SHAPED).toString('base64'))).toMatchObject({ username: 'boss@example.org', password: 'x', remember: true });
    writeFileSync(file(), seal({ theme: 'dark', v: 1 }));
    expect(await loadUserSettings('user@example.org', SERVER)).toEqual({ theme: 'dark', v: 1 });
  });

  it('comes back as it was saved', async () => {
    const settings = { theme: 'dark', templates: [{ id: 'a' }] };
    await saveUserSettings('user@example.org', SERVER, settings);
    expect(await loadUserSettings('user@example.org', SERVER)).toEqual(settings);
    const seen: unknown[] = [];
    await updateUserSettings('user@example.org', SERVER, (stored) => { seen.push(stored); return { ...stored, theme: 'light' }; });
    expect(seen).toEqual([settings]);
    expect(await loadUserSettings('user@example.org', SERVER)).toEqual({ ...settings, theme: 'light' });

    expect(decryptSession(encryptSession(SERVER, 'user@example.org', { token: 'tok' }, 5, undefined, false)))
      .toEqual({ serverUrl: SERVER, username: 'user@example.org', token: 'tok', signedInAt: 5, remember: false });
  });

  it('can be read by an instance of an earlier version on the same store', async () => {
    await saveUserSettings('user@example.org', SERVER, { theme: 'dark' });
    expect(JSON.parse(openEnvelope(sessionKey(), readFileSync(file())))).toMatchObject({ theme: 'dark' });
    const cookie = Buffer.from(encryptSession(SERVER, 'user@example.org', 'pw'), 'base64');
    expect(JSON.parse(openEnvelope(sessionKey(), cookie))).toMatchObject({ v: 1, serverUrl: SERVER, username: 'user@example.org', password: 'pw' });
  });
});

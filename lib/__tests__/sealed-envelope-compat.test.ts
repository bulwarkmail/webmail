/**
 * @vitest-environment node
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decryptPayload, decryptSession } from '@/lib/auth/crypto';
import { verifyAdminDeviceToken, verifyAdminSession } from '@/lib/admin/session';
import { loadUserSettings, settingsId } from '@/lib/settings-sync';

// Values sealed by the webmail as it shipped, under SECRET. Session cookies,
// admin cookies and synced settings sealed before an upgrade must still open
// after it: a change to the envelope that breaks one of these signs every
// user out or loses their settings.
const SECRET = 'fixture-secret-'.repeat(4);

const SEALED = {
  session: 'oqq62ZyE4SSXHX351o4wBoDx+rQxRQFlcoY40lYwHKexWXOzr8gQGo111+BkYEYKS3eKVxMVgLYCgLLd2P3MLnTeJPo9nbpA5l9+Dh6RNuqJhvGYReuanPTE25eQpK43Z3pU5lTBU3Lw+ip5RzNoBF1Yq55rCtiY1is2lNxFm//H/07qBDEzZut/MxRtSFNGZsC+uA5Lt1SghDw3g9V+nMTviKapyH9EEfOSpC7DhVehjG60sC6XRpPRDfKi7Q==',
  tokenSession: 'pFCDpuLq5AKYSOfKv4eqcwks1PztpQ5/BdHpuWUuawa2GVcbTREziXR25MnfEkJsSJid4FM9BVD/KZPozXOaUlIgnskf2HrJ+APx4I6K5m2bKK43ph6rKpsbsgPvpaDrQpQ3bnibTc8vFeagsRudu6Ic6vPGGOmKJ70CN5BmMZ31uhhV',
  payload: 'TWhtFDW+tZ1eNX2DKAjjJIsIHXxC9YeUEnu1wvy6djCwylekJwK6wQYRegjiDDO0ae2wqTyRx0mInYvUrmjx9asf',
  // Sealed without a purpose, the way payloads were before purposes were bound.
  legacyPayload: 'K94eCAysOUF/RKHuj5XS/G2a237R2rjzj7YxRSxmLOa6WEp7lymvC612CQl3djlGTJSlrA==',
  admin: 'WnyWUDMVjJHZan0HfCZ+Csm3TrjnyJfiC0tj3Yi5LWDNm7cH87Wl5U2fUQvDju8Kn9T1ghWnt98pSsw6QwEDtHAP38R7G38WJML8N1DvOvb7seyR4tmTdb7BbDv/86L9eCQff/L+7ErVAOZZA+3S7Sk3H8iZu9prsfEFunS9',
  device: 'QrCLcozqJIVWtQDHvdJoREmGSmihuQ5/RbmYpUyrvW4ZioWk12IC0SXJSoovVO1yhOEfNk6HU8xOeuEqt4fCU6Ml8x9rjCdKPr086QdbajFT2Adccq9PJWhEiE+GDapEXA==',
  settings: '9UuyDu46VrmvjY4jG0HDrPwStpbYCS4LfQ8tBN1rr7zDJJHnfQB4qWUHeOmw29tB070=',
};

describe('values sealed by earlier versions', () => {
  let settingsDir: string;

  beforeEach(() => {
    settingsDir = mkdtempSync(path.join(tmpdir(), 'bw-envelope-compat-'));
    vi.stubEnv('SESSION_SECRET', SECRET);
    vi.stubEnv('SETTINGS_DATA_DIR', settingsDir);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(settingsDir, { recursive: true, force: true });
  });

  it('opens a remembered password sign-in', () => {
    expect(decryptSession(SEALED.session)).toEqual({
      serverUrl: 'https://mail.example.org',
      username: 'alice',
      password: 's3cret',
      signedInAt: 4070908800000,
      accountName: 'alice@example.org',
      remember: true,
    });
  });

  it('opens a remembered token sign-in', () => {
    expect(decryptSession(SEALED.tokenSession)).toEqual({
      serverUrl: 'https://mail.example.org',
      username: 'bob',
      token: 'tok',
      signedInAt: 4070908800000,
    });
  });

  it('opens a payload for its purpose only', () => {
    expect(decryptPayload(SEALED.payload, 'sso-pending')).toEqual({ code: 'abc', n: 1, p: 'sso-pending' });
    expect(decryptPayload(SEALED.payload, 'pair-reauth')).toBeNull();
  });

  it('opens a payload sealed before purposes were bound', () => {
    expect(decryptPayload(SEALED.legacyPayload, 'wopi-token')).toEqual({ t: 'wopi', file: 'f1' });
    expect(decryptPayload(SEALED.legacyPayload, 'session-context')).toBeNull();
  });

  it('opens an admin session and an admin device token', () => {
    expect(verifyAdminSession(SEALED.admin)).toMatchObject({ role: 'admin', gen: 3, slot: 2 });
    expect(verifyAdminDeviceToken(SEALED.device)).toEqual(expect.any(String));
    // Each is bound to its own associated data.
    expect(verifyAdminSession(SEALED.device)).toBeNull();
    expect(verifyAdminSession(SEALED.session)).toBeNull();
    // Nor does an admin token pass as a mailbox session cookie.
    expect(decryptSession(SEALED.admin)).toBeNull();
    expect(decryptSession(SEALED.device)).toBeNull();
  });

  it('opens synced settings', async () => {
    const id = settingsId('alice', 'https://mail.example.org');
    writeFileSync(path.join(settingsDir, `${id}.enc`), Buffer.from(SEALED.settings, 'base64'));
    expect(await loadUserSettings('alice', 'https://mail.example.org')).toEqual({ theme: 'dark', n: 2 });
  });
});

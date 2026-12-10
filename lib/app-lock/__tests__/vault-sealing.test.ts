/**
 * App lock's sealing keys: X-Wing next to the P-256 key every vault keeps, rows in two
 * databases, and every way an older build, a PIN change or a missing chunk could lose a row or
 * seal to a key nobody can open. "Older build" is the code as it was before X-Wing, unchanged:
 * fixtures/vault-before-xwing.ts and lib/popout/__tests__/fixtures/sealed-before-xwing.ts.
 */

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { importLockKey } from '../crypto';
import {
  createVault,
  deleteVault,
  openSealedDrafts,
  openSealedLocal,
  openVaultWithPin,
  readVault,
  rotateVaultKey,
  sealDraft,
  sealLocal,
  setVaultPauseForTests,
  takeClassicalSealNotice,
  upgradeVaultSealing,
  VAULT_DB,
} from '../vault';
import * as before from './fixtures/vault-before-xwing';

const PIN = 'correct-pin';
const XWING_DB = `${VAULT_DB}-xwing`;

type Row = { id: number; sealed: Record<string, unknown>; local?: string };

function idb<T>(name: string, store: string, mode: IDBTransactionMode, run: (objects: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const opened = indexedDB.open(name);
    opened.onupgradeneeded = () => {
      if (!opened.result.objectStoreNames.contains(store)) opened.result.createObjectStore(store, { keyPath: 'id', autoIncrement: true });
    };
    opened.onerror = () => reject(opened.error);
    opened.onsuccess = () => {
      const db = opened.result;
      const request = run(db.transaction(store, mode).objectStore(store));
      request.onsuccess = () => {
        db.close();
        resolve(request.result);
      };
      request.onerror = () => reject(request.error);
    };
  });
}

const p256Rows = () => idb<Row[]>(VAULT_DB, 'sealed', 'readonly', (store) => store.getAll());
const xwingRows = () => idb<Row[]>(XWING_DB, 'rows', 'readonly', (store) => store.getAll());
const putRow = (name: string, store: string, row: Omit<Row, 'id'> & { id?: number }) => idb(name, store, 'readwrite', (objects) => objects.put(row));
const putVault = (record: unknown) => idb(VAULT_DB, 'records', 'readwrite', (store) => store.put(record));
const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

beforeEach(async () => {
  await deleteVault();
});

afterEach(() => {
  setVaultPauseForTests(null);
});

describe('a new vault', () => {
  it('has a P-256 key and an X-Wing key bound to it, and X-Wing rows go to their own database', async () => {
    const key = await importLockKey(await createVault(PIN));
    const vault = (await readVault())!;
    expect(vault.sealing?.publicKey.crv).toBe('P-256');
    expect(vault.sealingV2?.alg).toBe('xwing');
    expect(vault.sealingV2?.boundTo).toBe(hex(vault.sealing!.privateKey.iv));

    await sealDraft({ subject: 'Plan' });
    await sealLocal('contact-storage', '{"people":[]}');
    expect(await p256Rows()).toEqual([]);
    const rows = await xwingRows();
    expect(rows.map((row) => `${row.sealed.v}:${row.sealed.alg}`)).toEqual(['2:xwing', '2:xwing']);
    expect(JSON.stringify(rows)).not.toContain('Plan');
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'Plan' }]);
    expect(await openSealedLocal(key)).toEqual([['contact-storage', '{"people":[]}']]);
    expect(await xwingRows()).toEqual([]);
  });
});

describe('a vault an older build made', () => {
  it('stays locked across the upgrade, opens the old rows at unlock, gets an X-Wing key and keeps P-256', async () => {
    const raw = await before.createVault(PIN);
    await before.sealDraft({ subject: 'Written by the older build' });
    await before.sealLocal('contact-storage', '{"names":["Ada"]}');
    // Still locked on this build: only the P-256 key is there, and the unlock will say so.
    await sealDraft({ subject: 'Written on this build, still locked' });
    expect((await p256Rows()).map((row) => row.sealed.alg ?? 'none')).toEqual(['none', 'none', 'p256-aesgcm']);

    const key = await importLockKey(raw);
    expect(await upgradeVaultSealing(key)).toBe('created');
    expect(await takeClassicalSealNotice()).toBe(true);
    expect(await takeClassicalSealNotice()).toBe(false);
    expect(await openSealedLocal(key)).toEqual([['contact-storage', '{"names":["Ada"]}']]);
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'Written by the older build' }, { subject: 'Written on this build, still locked' }]);

    await sealDraft({ subject: 'After the upgrade' });
    expect((await xwingRows()).length).toBe(1);
    expect(await upgradeVaultSealing(key)).toBe('unchanged');
    expect((await readVault())!.sealing).toBeDefined();
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'After the upgrade' }]);
  });
});

describe('an older build on a vault this build made (going back a release)', () => {
  it('can seal there, and this build opens what it sealed', async () => {
    const key = await importLockKey(await createVault(PIN));
    expect(await before.sealDraft({ subject: 'From the older build' })).toBe(true);
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'From the older build' }]);
  });

  it('never sees, so never deletes, the X-Wing rows; this build opens them after', async () => {
    const raw = await createVault(PIN);
    const key = await importLockKey(raw);
    await sealDraft({ subject: 'X-Wing draft' });
    await sealLocal('contact-storage', 'X-Wing contacts');
    await before.sealDraft({ subject: 'P-256 draft' });
    expect(await before.openSealedDrafts(key)).toEqual([{ subject: 'P-256 draft' }]);
    expect(await before.openSealedLocal(key)).toEqual([]);
    expect((await xwingRows()).length).toBe(2);
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'X-Wing draft' }]);
    expect(await openSealedLocal(key)).toEqual([['contact-storage', 'X-Wing contacts']]);
  });

  it('changes the PIN without stopping halfway; tabs then seal with P-256 until an unlock rewraps the X-Wing key from the one before', async () => {
    const oldRaw = await createVault(PIN);
    await sealDraft({ subject: 'X-Wing, before the PIN change' });
    const publicKey = (await readVault())!.sealingV2!.publicKey;
    const newRaw = await before.rotateVaultKey('older-build-pin', oldRaw);
    // The older build carried the X-Wing key over under the old lock key: a tab with no key sees it.
    await sealDraft({ subject: 'Sealed in a tab after the PIN change' });
    expect((await p256Rows()).map((row) => row.sealed.alg)).toEqual(['p256-aesgcm']);

    const key = await importLockKey(newRaw);
    expect(await upgradeVaultSealing(key)).toBe('repaired');
    const repaired = (await readVault())!;
    expect(repaired.sealingV2!.publicKey).toBe(publicKey);
    expect(repaired.sealingV2!.boundTo).toBe(hex(repaired.sealing!.privateKey.iv));
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'Sealed in a tab after the PIN change' }, { subject: 'X-Wing, before the PIN change' }]);
    await sealDraft({ subject: 'X-Wing again' });
    expect((await xwingRows()).length).toBe(1);
  });

  it('a PIN change it finished all the way (the key before is gone): the X-Wing key is replaced, nothing was sealed to the lost one after', async () => {
    const oldRaw = await createVault(PIN);
    await sealDraft({ subject: 'Pending through the downgrade' });
    const lost = (await readVault())!.sealingV2!.publicKey;
    const newRaw = await before.rotateVaultKey('older-build-pin', oldRaw);
    await before.clearVaultPrevious();
    await sealDraft({ subject: 'After the older build\'s PIN change' });
    expect((await xwingRows()).length).toBe(1);

    const key = await importLockKey(newRaw);
    expect(await upgradeVaultSealing(key)).toBe('replaced');
    expect((await readVault())!.sealingV2!.publicKey).not.toBe(lost);
    // The pending X-Wing row can't open under any key there is; it goes, the P-256 one opens.
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'After the older build\'s PIN change' }]);
    expect(await xwingRows()).toEqual([]);
  });
});

describe('a PIN change and an unlock at the same time', () => {
  it('an upgrade that read the vault before a PIN change doesn\'t write a key under the old lock key', async () => {
    const oldRaw = await before.createVault(PIN);
    const oldKey = await importLockKey(oldRaw);
    let newRaw: Uint8Array | null = null;
    setVaultPauseForTests(async (step) => {
      if (step !== 'upgrade' || newRaw) return;
      newRaw = await rotateVaultKey('another-pin', oldRaw);
    });
    expect(await upgradeVaultSealing(oldKey)).toBe('unchanged');
    setVaultPauseForTests(null);
    expect((await readVault())!.sealingV2).toBeUndefined();
    // The next unlock, with the new lock key, makes one that opens under it.
    const newKey = await importLockKey(newRaw!);
    expect(await upgradeVaultSealing(newKey)).toBe('created');
    await sealDraft({ subject: 'x' });
    expect(await openSealedDrafts(newKey)).toEqual([{ subject: 'x' }]);
  });

  it('a PIN change that read the vault before an upgrade wrote starts over and keeps that key', async () => {
    const oldRaw = await before.createVault(PIN);
    const oldKey = await importLockKey(oldRaw);
    let upgraded = false;
    setVaultPauseForTests(async (step) => {
      if (step !== 'rotate' || upgraded) return;
      upgraded = true;
      expect(await upgradeVaultSealing(oldKey)).toBe('created');
    });
    const newRaw = await rotateVaultKey('another-pin', oldRaw);
    setVaultPauseForTests(null);
    const vault = (await readVault())!;
    expect(vault.sealingV2).toBeDefined();
    expect(vault.sealingV2!.boundTo).toBe(hex(vault.sealing!.privateKey.iv));
    const newKey = await importLockKey(newRaw);
    expect(await upgradeVaultSealing(newKey)).toBe('unchanged');
    await sealDraft({ subject: 'y' });
    expect(await openSealedDrafts(newKey)).toEqual([{ subject: 'y' }]);
  });

  it('an unlock still holding the lock key from before a PIN change changes nothing', async () => {
    const oldRaw = await createVault(PIN);
    const oldKey = await importLockKey(oldRaw);
    const newRaw = await rotateVaultKey('another-pin', oldRaw);
    const vault = await readVault();
    expect(await upgradeVaultSealing(oldKey)).toBe('unchanged');
    expect(await readVault()).toEqual(vault);
    expect(await upgradeVaultSealing(await importLockKey(newRaw))).toBe('unchanged');
  });
});

describe('an X-Wing key that doesn\'t open', () => {
  it('is replaced at the next unlock, and the P-256 key stays', async () => {
    const key = await importLockKey(await createVault(PIN));
    const vault = (await readVault())!;
    await putVault({ ...vault, sealingV2: { ...vault.sealingV2!, privateKey: { iv: vault.sealingV2!.privateKey.iv, data: new Uint8Array(48) } } });
    expect(await upgradeVaultSealing(key)).toBe('replaced');
    const after = (await readVault())!;
    expect(after.sealing).toEqual(vault.sealing);
    await sealDraft({ subject: 'z' });
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'z' }]);
  });
});

describe('a row this build can\'t read stays where it is', () => {
  it('an unknown version or algorithm in either database, and X-Wing rows while the vault has no X-Wing key', async () => {
    const key = await importLockKey(await createVault(PIN));
    await sealDraft({ subject: 'known' });
    const [known] = await xwingRows();
    await putRow(XWING_DB, 'rows', { sealed: { ...known.sealed, v: 3 } });
    await putRow(XWING_DB, 'rows', { sealed: { ...known.sealed, alg: 'xwing2' } });
    await putRow(VAULT_DB, 'sealed', { sealed: { v: 3, alg: 'p384-later', iv: 'AA==', data: 'AA==' } });
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'known' }]);
    expect((await xwingRows()).map((row) => `${row.sealed.v}:${row.sealed.alg}`)).toEqual(['3:xwing', '2:xwing2']);
    expect((await p256Rows()).length).toBe(1);

    await sealDraft({ subject: 'kept for a key this vault lost' });
    const { sealingV2: _gone, ...vault } = (await readVault())!;
    await putVault(vault);
    await before.sealDraft({ subject: 'P-256' });
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'P-256' }]);
    expect((await xwingRows()).length).toBe(3);
  });

  it('a wrong lock key opens nothing and leaves every row in both databases', async () => {
    await createVault(PIN);
    await sealDraft({ subject: 'x' });
    await before.sealDraft({ subject: 'p' });
    await expect(openSealedDrafts(await importLockKey(new Uint8Array(32).fill(1)))).rejects.toBeDefined();
    expect((await xwingRows()).length + (await p256Rows()).length).toBe(2);
  });
});

describe('a lock when the X-Wing code can\'t load', () => {
  it('seals with P-256, so nothing is lost or left readable, and the unlock says so', async () => {
    const key = await importLockKey(await createVault(PIN));
    vi.resetModules();
    vi.doMock('@/lib/pqc/seal', () => {
      throw new Error('Loading chunk failed');
    });
    try {
      const offline = await import('../vault');
      expect(await offline.sealDraft({ subject: 'Unsaved' })).toBe(true);
      expect(await offline.sealLocal('contact-storage', 'Ada')).toBe(true);
    } finally {
      vi.doUnmock('@/lib/pqc/seal');
      vi.resetModules();
    }
    const rows = await p256Rows();
    expect(rows.map((row) => row.sealed.alg)).toEqual(['p256-aesgcm', 'p256-aesgcm']);
    expect(JSON.stringify(rows)).not.toContain('Unsaved');
    expect(await takeClassicalSealNotice()).toBe(true);
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'Unsaved' }]);
    expect(await openSealedLocal(key)).toEqual([['contact-storage', 'Ada']]);
  });
});

describe('a changed PIN', () => {
  it('rewraps both keys and rebinds X-Wing: rows of both kinds open under the new lock key only', async () => {
    const oldRaw = await createVault(PIN);
    await before.sealDraft({ subject: 'P-256 row' });
    await sealDraft({ subject: 'X-Wing row' });
    const vault = (await readVault())!;
    const newRaw = await rotateVaultKey('another-pin', oldRaw);
    const after = (await readVault())!;
    expect(after.sealing!.publicKey).toEqual(vault.sealing!.publicKey);
    expect(after.sealingV2!.publicKey).toBe(vault.sealingV2!.publicKey);
    expect(after.sealingV2!.boundTo).toBe(hex(after.sealing!.privateKey.iv));
    await expect(openSealedDrafts(await importLockKey(oldRaw))).rejects.toBeDefined();
    expect(await openSealedDrafts(await importLockKey(newRaw))).toEqual([{ subject: 'P-256 row' }, { subject: 'X-Wing row' }]);
    expect(await openVaultWithPin('another-pin')).toHaveLength(32);
  });

  it('an older build changes the PIN on a vault this build made, and the old lock key opens nothing', async () => {
    const oldRaw = await createVault(PIN);
    const newRaw = await before.rotateVaultKey('older-build-pin', oldRaw);
    expect(Array.from(await openVaultWithPin('older-build-pin'))).toEqual(Array.from(newRaw));
    await before.sealDraft({ subject: 'p' });
    expect(await openSealedDrafts(await importLockKey(newRaw))).toEqual([{ subject: 'p' }]);
  });
});

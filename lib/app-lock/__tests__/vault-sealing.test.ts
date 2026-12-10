/**
 * App lock's sealing keys: a P-256 key and an X-Wing key whose seed rides inside the P-256 wrap,
 * rows in two databases, new keys at every PIN change, and every way an older build, a PIN change
 * elsewhere or a missing chunk could lose a row, keep it readable or seal to a key nobody can
 * open. "Older build" is the code as it was before X-Wing, unchanged:
 * fixtures/vault-before-xwing.ts and lib/popout/__tests__/fixtures/sealed-before-xwing.ts.
 */

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { importLockKey, open } from '../crypto';
import {
  addVaultHello,
  addVaultPrf,
  classicalSealNoticeDue,
  clearClassicalSeal,
  clearVaultPrevious,
  createVault,
  deleteVault,
  openSealedDrafts,
  openSealedLocal,
  openVaultPrevious,
  preloadSealing,
  readVault,
  resetSealingCodeForTests,
  rotateVaultKey,
  sealDraft,
  xwingRowsLeft,
  sealLocal,
  setVaultPauseForTests,
  upgradeVaultSealing,
  VAULT_DB,
  VaultChangedError,
} from '../vault';
import * as before from './fixtures/vault-before-xwing';

const PIN = 'correct-pin';
const XWING_DB = `${VAULT_DB}-xwing`;

type Row = { id: number; sealed: Record<string, unknown>; local?: string; at?: number };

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

/** What's inside the P-256 wrap: the private JWK and this build's members. */
async function secrets(raw: Uint8Array): Promise<Record<string, unknown>> {
  const vault = (await readVault())!;
  return JSON.parse(new TextDecoder().decode(await open(await importLockKey(raw), vault.sealing!.privateKey)));
}

async function databaseNames(): Promise<string[]> {
  return (await indexedDB.databases()).map((db) => db.name ?? '');
}

beforeEach(async () => {
  await deleteVault();
  await preloadSealing();
});

afterEach(() => {
  setVaultPauseForTests(null);
  vi.restoreAllMocks();
});

describe('a new vault', () => {
  it('has a P-256 key, and an X-Wing key whose seed is inside the P-256 wrap; X-Wing rows go to their own database', async () => {
    const raw = await createVault(PIN);
    const key = await importLockKey(raw);
    const vault = (await readVault())!;
    expect(vault.sealing?.publicKey.crv).toBe('P-256');
    expect(vault.sealingV2).toEqual({ alg: 'xwing', publicKey: expect.any(String) });
    const inside = await secrets(raw);
    expect(atob(inside.bxw as string).length).toBe(32);
    expect(inside.d).toEqual(expect.any(String));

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

  it('made without the X-Wing code here, it gets its key once the code has loaded', async () => {
    resetSealingCodeForTests();
    const raw = await createVault(PIN);
    expect((await readVault())!.sealingV2).toBeUndefined();
    expect(await upgradeVaultSealing(await importLockKey(raw))).toBe('unchanged');
    await preloadSealing();
    expect(await upgradeVaultSealing(await importLockKey(raw))).toBe('created');
    expect((await secrets(raw)).bxw).toEqual(expect.any(String));
  });

  it('clears X-Wing rows an older build\'s sign-out left behind', async () => {
    await putRow(XWING_DB, 'rows', { sealed: { v: 2, alg: 'xwing', ct: 'AA==', iv: 'AA==', data: 'AA==' } });
    await createVault(PIN);
    expect(await xwingRows()).toEqual([]);
  });

  it('goes with both its databases', async () => {
    await createVault(PIN);
    await sealDraft({ subject: 'x' });
    expect(await databaseNames()).toEqual(expect.arrayContaining([VAULT_DB, XWING_DB]));
    await deleteVault();
    const left = await databaseNames();
    expect(left).not.toContain(VAULT_DB);
    expect(left).not.toContain(XWING_DB);
  });
});

describe('a vault an older build made', () => {
  it('stays locked across the upgrade, opens the old rows at unlock and gets an X-Wing seed inside its P-256 wrap', async () => {
    const raw = await before.createVault(PIN);
    await before.sealDraft({ subject: 'Written by the older build' });
    await before.sealLocal('contact-storage', '{"names":["Ada"]}');
    // Still locked on this build: no X-Wing key yet, which isn't worth telling anyone.
    await sealDraft({ subject: 'Written on this build, still locked' });
    expect((await p256Rows()).map((row) => row.sealed.alg ?? 'none')).toEqual(['none', 'none', 'p256-aesgcm']);
    expect(await classicalSealNoticeDue()).toBe(false);

    const key = await importLockKey(raw);
    const publicKey = (await readVault())!.sealing!.publicKey;
    expect(await upgradeVaultSealing(key)).toBe('created');
    expect((await readVault())!.sealing!.publicKey).toEqual(publicKey);
    expect(await openSealedLocal(key)).toEqual([['contact-storage', '{"names":["Ada"]}']]);
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'Written by the older build' }, { subject: 'Written on this build, still locked' }]);
    await sealDraft({ subject: 'After the upgrade' });
    expect((await xwingRows()).length).toBe(1);
    expect(await upgradeVaultSealing(key)).toBe('unchanged');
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

  it('its whole PIN change (rotation, moving the store keys, clearing the key before) keeps the X-Wing seed: nothing waiting is lost', async () => {
    const oldRaw = await createVault(PIN);
    await sealDraft({ subject: 'X-Wing, waiting through the downgrade' });
    await sealLocal('contact-storage', 'X-Wing contacts');
    const seed = (await secrets(oldRaw)).bxw;
    const publicKey = (await readVault())!.sealingV2!.publicKey;

    // The older build: unlock, PIN change as its changeAppLockPin does it, a lock, an unlock.
    const unlocked = await before.openVaultWithPin(PIN);
    expect(await before.openSealedDrafts(await importLockKey(unlocked))).toEqual([]);
    const newRaw = await before.rotateVaultKey('older-build-pin', unlocked);
    const newKey = await importLockKey(newRaw);
    expect(await before.openVaultPrevious(newKey)).toHaveLength(32);
    await before.clearVaultPrevious();
    await before.sealDraft({ subject: 'P-256, from the older build' });
    expect(await before.openSealedDrafts(newKey)).toEqual([{ subject: 'P-256, from the older build' }]);
    await before.sealDraft({ subject: 'P-256, waiting for the upgrade' });

    // Back on this build: the seed is still inside the wrap, under the new lock key.
    expect((await secrets(newRaw)).bxw).toBe(seed);
    expect(await upgradeVaultSealing(newKey)).toBe('unchanged');
    expect((await readVault())!.sealingV2!.publicKey).toBe(publicKey);
    expect(await openSealedLocal(newKey)).toEqual([['contact-storage', 'X-Wing contacts']]);
    // Rows from the older build carry no time and come first.
    expect(await openSealedDrafts(newKey)).toEqual([{ subject: 'P-256, waiting for the upgrade' }, { subject: 'X-Wing, waiting through the downgrade' }]);
  });

  it('its PIN change on a vault this build made leaves the old lock key opening nothing', async () => {
    const oldRaw = await createVault(PIN);
    const copy = await readVault();
    const newRaw = await before.rotateVaultKey('older-build-pin', oldRaw);
    await before.sealDraft({ subject: 'p' });
    await expect(openSealedDrafts(await importLockKey(oldRaw))).rejects.toBeDefined();
    expect(await openSealedDrafts(await importLockKey(newRaw))).toEqual([{ subject: 'p' }]);
    expect(copy).toBeDefined();
  });
});

describe('a PIN change on this build', () => {
  it('makes new sealing keys: the old PIN and an old copy of the record open nothing sealed after it', async () => {
    const oldRaw = await createVault(PIN);
    const oldCopy = (await readVault())!;
    const oldSeed = (await secrets(oldRaw)).bxw;
    await before.sealDraft({ subject: 'P-256 row before' });
    await sealDraft({ subject: 'X-Wing row before' });

    const newRaw = await rotateVaultKey('another-pin', oldRaw);
    const after = (await readVault())!;
    expect(after.sealing!.publicKey).not.toEqual(oldCopy.sealing!.publicKey);
    expect(after.sealingV2!.publicKey).not.toBe(oldCopy.sealingV2!.publicKey);
    expect((await secrets(newRaw)).bxw).not.toBe(oldSeed);

    await sealDraft({ subject: 'X-Wing row after' });
    await before.sealDraft({ subject: 'P-256 row after' });
    // The old copy of the record and the old lock key: the keys inside open none of the new rows.
    const oldInside = JSON.parse(new TextDecoder().decode(await open(await importLockKey(oldRaw), oldCopy.sealing!.privateKey)));
    const pqc = (await preloadSealing())!;
    const oldRecipient = await pqc.recipientFromSeed(Uint8Array.from(atob(oldInside.bxw), (c) => c.charCodeAt(0)));
    const [, xwingAfter] = await xwingRows();
    await expect(oldRecipient.open(xwingAfter.sealed as never, 'bulwark-app-lock-seal-v2')).rejects.toBeDefined();
    const { importLegacyPrivateKey, openLegacySealed } = await import('@/lib/popout/sealed');
    const oldP256 = await importLegacyPrivateKey({ ...oldInside, bxw: undefined, bret: undefined });
    const p256After = (await p256Rows()).at(-1)!;
    await expect(openLegacySealed(oldP256, p256After.sealed as never)).rejects.toBeDefined();

    // Under the new lock key everything opens, the rows from before with the retired keys.
    const drafts = await openSealedDrafts(await importLockKey(newRaw));
    expect(drafts).toEqual(expect.arrayContaining([{ subject: 'P-256 row before' }, { subject: 'X-Wing row before' }, { subject: 'X-Wing row after' }, { subject: 'P-256 row after' }]));
    expect(drafts).toHaveLength(4);
    // Nothing left for them: the retired keys go.
    expect((await secrets(newRaw)).bret).toBeUndefined();
  });

  it('moves the P-256 rows waiting through it to the new P-256 key, so an older build opens them after', async () => {
    const oldRaw = await createVault(PIN);
    await before.sealDraft({ subject: 'waiting' });
    const newRaw = await rotateVaultKey('another-pin', oldRaw);
    expect(await before.openSealedDrafts(await importLockKey(newRaw))).toEqual([{ subject: 'waiting' }]);
  });

  it('without the X-Wing code here, retires the X-Wing key and leaves the new one to the next unlock', async () => {
    const oldRaw = await createVault(PIN);
    await sealDraft({ subject: 'X-Wing, before' });
    vi.resetModules();
    vi.doMock('@/lib/pqc/seal', () => {
      throw new Error('Loading chunk failed');
    });
    let newRaw: Uint8Array;
    try {
      const offline = await import('../vault');
      newRaw = await offline.rotateVaultKey('another-pin', oldRaw);
    } finally {
      vi.doUnmock('@/lib/pqc/seal');
      vi.resetModules();
    }
    expect((await readVault())!.sealingV2).toBeUndefined();
    const key = await importLockKey(newRaw);
    expect(await upgradeVaultSealing(key)).toBe('created');
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'X-Wing, before' }]);
  });
});

describe('writes that cross a PIN change', () => {
  it('an upgrade that read the vault before a PIN change writes nothing', async () => {
    const oldRaw = await before.createVault(PIN);
    let newRaw: Uint8Array | null = null;
    setVaultPauseForTests(async (step) => {
      if (step !== 'upgrade' || newRaw) return;
      newRaw = await rotateVaultKey('another-pin', oldRaw);
    });
    expect(await upgradeVaultSealing(await importLockKey(oldRaw))).toBe('unchanged');
    setVaultPauseForTests(null);
    const newKey = await importLockKey(newRaw!);
    expect(await upgradeVaultSealing(newKey)).toBe('unchanged');
    await sealDraft({ subject: 'x' });
    expect(await openSealedDrafts(newKey)).toEqual([{ subject: 'x' }]);
  });

  it('a PIN change that read the vault before an upgrade wrote starts over from what it wrote', async () => {
    const oldRaw = await before.createVault(PIN);
    let upgraded = false;
    setVaultPauseForTests(async (step) => {
      if (step !== 'rotate' || upgraded) return;
      upgraded = true;
      expect(await upgradeVaultSealing(await importLockKey(oldRaw))).toBe('created');
      // A tab with no key seals to the X-Wing key the upgrade just wrote.
      await sealDraft({ subject: 'sealed in between' });
    });
    const newRaw = await rotateVaultKey('another-pin', oldRaw);
    setVaultPauseForTests(null);
    const newKey = await importLockKey(newRaw);
    expect(await upgradeVaultSealing(newKey)).toBe('unchanged');
    await sealDraft({ subject: 'y' });
    expect(await openSealedDrafts(newKey)).toEqual([{ subject: 'sealed in between' }, { subject: 'y' }]);
  });

  it('an unlock still holding the lock key from before a PIN change changes nothing', async () => {
    const oldRaw = await createVault(PIN);
    const newRaw = await rotateVaultKey('another-pin', oldRaw);
    const vault = await readVault();
    expect(await upgradeVaultSealing(await importLockKey(oldRaw))).toBe('unchanged');
    expect(await readVault()).toEqual(vault);
    expect(await upgradeVaultSealing(await importLockKey(newRaw))).toBe('unchanged');
  });

  it('a passkey or Windows Hello enrolled with the old lock key is refused, and the PIN change stays', async () => {
    const oldRaw = await createVault(PIN);
    const newRaw = await rotateVaultKey('another-pin', oldRaw);
    const vault = await readVault();
    await expect(addVaultHello(oldRaw, new Uint8Array(32).fill(1), new Uint8Array(64).fill(2))).rejects.toBeInstanceOf(VaultChangedError);
    await expect(addVaultPrf(oldRaw, new Uint8Array(16), new Uint8Array(32), new Uint8Array(32).fill(3))).rejects.toBeInstanceOf(VaultChangedError);
    expect(await readVault()).toEqual(vault);
    await addVaultHello(newRaw, new Uint8Array(32).fill(1), new Uint8Array(64).fill(2));
    expect((await readVault())!.hello).toBeDefined();
  });

  it('an enrolment that read the vault before a PIN change elsewhere doesn\'t undo it', async () => {
    const oldRaw = await createVault(PIN);
    let newRaw: Uint8Array | null = null;
    setVaultPauseForTests(async (step) => {
      if (step !== 'enrol' || newRaw) return;
      newRaw = await rotateVaultKey('another-pin', oldRaw);
    });
    await expect(addVaultHello(oldRaw, new Uint8Array(32).fill(1), new Uint8Array(64).fill(2))).rejects.toBeInstanceOf(VaultChangedError);
    setVaultPauseForTests(null);
    expect((await readVault())!.hello).toBeUndefined();
    await sealDraft({ subject: 'z' });
    expect(await openSealedDrafts(await importLockKey(newRaw!))).toEqual([{ subject: 'z' }]);
  });

  it('clearing the key before a PIN change clears only the one that was moved from', async () => {
    const firstRaw = await createVault(PIN);
    const secondRaw = await rotateVaultKey('second-pin', firstRaw);
    const moved = (await openVaultPrevious(await importLockKey(secondRaw)))!;
    const thirdRaw = await rotateVaultKey('third-pin', secondRaw);
    await clearVaultPrevious(moved.tag);
    expect((await openVaultPrevious(await importLockKey(thirdRaw)))?.raw).toEqual(secondRaw);
  });
});

describe('an X-Wing public key that doesn\'t belong to the seed', () => {
  it('is replaced at the next unlock: nothing is sealed to a key nobody can open', async () => {
    const raw = await createVault(PIN);
    const key = await importLockKey(raw);
    const vault = (await readVault())!;
    const stranger = await (await preloadSealing())!.generateSealingKey();
    await putVault({ ...vault, sealingV2: { alg: 'xwing', publicKey: btoa(String.fromCharCode(...stranger.publicKey)) } });
    expect(await upgradeVaultSealing(key)).toBe('replaced');
    await sealDraft({ subject: 'opens' });
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'opens' }]);
  });
});

describe('rows this build can\'t read', () => {
  it('an unknown version or algorithm stays; a known one that lacks a member goes', async () => {
    const key = await importLockKey(await createVault(PIN));
    await sealDraft({ subject: 'known' });
    const [known] = await xwingRows();
    await putRow(XWING_DB, 'rows', { sealed: { ...known.sealed, v: 3 } });
    await putRow(XWING_DB, 'rows', { sealed: { ...known.sealed, alg: 'xwing2' } });
    await putRow(XWING_DB, 'rows', { sealed: { v: 2, alg: 'xwing', iv: 'AA==' } });
    await putRow(VAULT_DB, 'sealed', { sealed: { v: 3, alg: 'p384-later', iv: 'AA==', data: 'AA==' } });
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'known' }]);
    expect((await xwingRows()).map((row) => `${row.sealed.v}:${row.sealed.alg}`)).toEqual(['3:xwing', '2:xwing2']);
    expect((await p256Rows()).length).toBe(1);
  });

  it('a wrong lock key opens nothing and leaves every row in both databases', async () => {
    await createVault(PIN);
    await sealDraft({ subject: 'x' });
    await before.sealDraft({ subject: 'p' });
    await expect(openSealedDrafts(await importLockKey(new Uint8Array(32).fill(1)))).rejects.toBeDefined();
    expect((await xwingRows()).length + (await p256Rows()).length).toBe(2);
  });
});

describe('a lock and an unlock without the X-Wing code', () => {
  it('the lock seals with P-256 at once, nothing readable is left, and the unlock is told', async () => {
    const key = await importLockKey(await createVault(PIN));
    vi.resetModules();
    vi.doMock('@/lib/pqc/seal', () => {
      throw new Error('Loading chunk failed');
    });
    try {
      const offline = await import('../vault');
      const started = performance.now();
      expect(await offline.sealDraft({ subject: 'Unsaved' })).toBe(true);
      expect(await offline.sealLocal('contact-storage', 'Ada')).toBe(true);
      expect(performance.now() - started).toBeLessThan(1_000);
    } finally {
      vi.doUnmock('@/lib/pqc/seal');
      vi.resetModules();
    }
    const rows = await p256Rows();
    expect(rows.map((row) => row.sealed.alg)).toEqual(['p256-aesgcm', 'p256-aesgcm']);
    expect(JSON.stringify(rows)).not.toContain('Unsaved');
    expect(await classicalSealNoticeDue()).toBe(true);
    await clearClassicalSeal();
    expect(await classicalSealNoticeDue()).toBe(false);
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'Unsaved' }]);
    expect(await openSealedLocal(key)).toEqual([['contact-storage', 'Ada']]);
  });

  it('the unlock opens the P-256 rows at once and the X-Wing rows once the code is here', async () => {
    const key = await importLockKey(await createVault(PIN));
    await sealDraft({ subject: 'X-Wing' });
    await before.sealDraft({ subject: 'P-256' });
    resetSealingCodeForTests();
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'P-256' }]);
    expect(await xwingRowsLeft()).toBe(true);
    await preloadSealing();
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'X-Wing' }]);
    expect(await xwingRowsLeft()).toBe(false);
  });

  it('a chunk request that never answers holds up neither the lock nor the unlock', async () => {
    const raw = await createVault(PIN);
    await sealDraft({ subject: 'X-Wing, before' });
    vi.resetModules();
    vi.doMock('@/lib/pqc/seal', () => new Promise(() => {}));
    try {
      const hanging = await import('../vault');
      void hanging.preloadSealing();
      const started = performance.now();
      for (const subject of ['a', 'b', 'c']) await hanging.sealDraft({ subject });
      await hanging.sealLocal('contact-storage', 'Ada');
      await hanging.sealLocal('notification-center', '[]');
      const lockMs = performance.now() - started;
      const unlockStarted = performance.now();
      const drafts = await hanging.openSealedDrafts(await importLockKey(raw));
      const unlockMs = performance.now() - unlockStarted;
      expect(drafts).toEqual([{ subject: 'a' }, { subject: 'b' }, { subject: 'c' }]);
      expect(lockMs).toBeLessThan(1_000);
      expect(unlockMs).toBeLessThan(1_000);
    } finally {
      vi.doUnmock('@/lib/pqc/seal');
      vi.resetModules();
    }
    expect(await openSealedDrafts(await importLockKey(raw))).toEqual([{ subject: 'X-Wing, before' }]);
  });
});

describe('opening rows', () => {
  it('hands every value over before deleting a row; a failed hand-over deletes nothing', async () => {
    const key = await importLockKey(await createVault(PIN));
    await sealDraft({ subject: 'x' });
    await before.sealDraft({ subject: 'p' });
    await expect(openSealedDrafts(key, () => {
      throw new Error('storage full');
    })).rejects.toThrow('storage full');
    expect((await xwingRows()).length + (await p256Rows()).length).toBe(2);
    const seen: unknown[] = [];
    await openSealedDrafts(key, (drafts) => {
      seen.push(...drafts);
    });
    expect(seen).toEqual(expect.arrayContaining([{ subject: 'x' }, { subject: 'p' }]));
  });

  it('a delete that fails in one database loses nothing: the next opening finishes', async () => {
    const key = await importLockKey(await createVault(PIN));
    await sealDraft({ subject: 'x' });
    await before.sealDraft({ subject: 'p' });
    const original = IDBObjectStore.prototype.delete;
    vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (this: IDBObjectStore, id: IDBValidKey | IDBKeyRange) {
      if (this.transaction.db.name === XWING_DB) throw new DOMException('Quota', 'QuotaExceededError');
      return original.call(this, id);
    });
    const first: unknown[] = [];
    await openSealedDrafts(key, (drafts) => {
      first.push(...drafts);
    });
    vi.restoreAllMocks();
    expect(first).toEqual(expect.arrayContaining([{ subject: 'x' }, { subject: 'p' }]));
    expect(await p256Rows()).toEqual([]);
    expect((await xwingRows()).length).toBe(1);
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'x' }]);
    expect(await xwingRows()).toEqual([]);
  });

  it('puts the newest copy of a stored value back last', async () => {
    const key = await importLockKey(await createVault(PIN));
    const pqc = (await preloadSealing())!;
    const publicKey = Uint8Array.from(atob((await readVault())!.sealingV2!.publicKey), (c) => c.charCodeAt(0));
    const now = Date.now();
    // Two copies, as a stop between adding the new one and deleting the old leaves them; the newer first.
    await putRow(XWING_DB, 'rows', { sealed: await pqc.sealJson(publicKey, 'bulwark-app-lock-seal-v2', 'newer') as never, local: 'contact-storage', at: now });
    await putRow(XWING_DB, 'rows', { sealed: await pqc.sealJson(publicKey, 'bulwark-app-lock-seal-v2', 'older') as never, local: 'contact-storage', at: now - 500 });
    const restored = new Map<string, string>();
    await openSealedLocal(key, (entries) => {
      for (const [name, value] of entries) restored.set(name, value);
    });
    expect(restored.get('contact-storage')).toBe('newer');
  });
});

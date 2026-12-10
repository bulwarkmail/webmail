/**
 * App lock's sealing key moves from P-256 to X-Wing: at the next unlock, with
 * rows sealed the old way still opening, and the old key gone once nothing
 * needs it. "Before" is the code as it was: the P-256 sealing of
 * lib/popout/__tests__/fixtures/sealed-before-xwing.ts and a vault record made
 * the way createVault made it then.
 */

import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { importLockKey, seal } from '../crypto';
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
  upgradeVaultSealing,
  VAULT_DB,
  type VaultRecord,
} from '../vault';
import { sealFor as sealBeforeXWing } from '@/lib/popout/__tests__/fixtures/sealed-before-xwing';

const PIN = 'correct-pin';

function idb<T>(store: string, mode: IDBTransactionMode, run: (objects: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const opened = indexedDB.open(VAULT_DB);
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

/** A vault as createVault made it before X-Wing: a P-256 key, its JWK wrapped under the lock key. */
async function vaultFromBeforeXWing(): Promise<Uint8Array> {
  const raw = await createVault(PIN);
  const lockKey = await importLockKey(raw);
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
  const privateJwk = new TextEncoder().encode(JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)));
  const { sealingV2: _none, ...record } = (await readVault())!;
  const old = { ...record, sealing: { publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey), privateKey: await seal(lockKey, privateJwk) } };
  await idb('records', 'readwrite', (store) => store.put(old));
  return raw;
}

/** A row as a tab running the code from before X-Wing writes it: sealed with the vault's P-256 key. */
async function rowFromBeforeXWing(value: unknown, local?: string): Promise<void> {
  const vault = (await readVault())!;
  const sealed = await sealBeforeXWing(vault.sealing!.publicKey, value);
  await idb('sealed', 'readwrite', (store) => store.add(local ? { sealed, local } : { sealed }));
}

async function rows(): Promise<Array<{ sealed: Record<string, unknown>; local?: string }>> {
  return idb('sealed', 'readonly', (store) => store.getAll());
}

beforeEach(async () => {
  await deleteVault();
});

describe('a new vault', () => {
  it('has an X-Wing key and no P-256 key, and seals rows with X-Wing', async () => {
    const raw = await createVault(PIN);
    const vault = (await readVault())!;
    expect(vault.sealing).toBeUndefined();
    expect(vault.sealingV2?.alg).toBe('xwing');
    expect(atob(vault.sealingV2!.publicKey).length).toBe(1216);
    // The seed is stored wrapped, never in plain.
    expect(vault.sealingV2!.privateKey.data.length).toBe(32 + 16);

    await sealDraft({ subject: 'Plan' });
    await sealLocal('contact-storage', '{"people":[]}');
    for (const row of await rows()) {
      expect(row.sealed.v).toBe(2);
      expect(row.sealed.alg).toBe('xwing');
      expect(atob(row.sealed.ct as string).length).toBe(1120);
      expect(JSON.stringify(row)).not.toContain('Plan');
    }
    const key = await importLockKey(raw);
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'Plan' }]);
    expect(await openSealedLocal(key)).toEqual([['contact-storage', '{"people":[]}']]);
  });
});

describe('a vault from before X-Wing', () => {
  it('stays locked across the upgrade, then opens its old rows, gets an X-Wing key, and drops P-256 at a later unlock', async () => {
    const raw = await vaultFromBeforeXWing();
    await rowFromBeforeXWing({ subject: 'Written before the upgrade' });
    await rowFromBeforeXWing('{"names":["Ada"]}', 'contact-storage');

    // Still locked after the upgrade: the new code can only seal with the key the vault has.
    await sealDraft({ subject: 'Written after the upgrade, still locked' });
    const pending = await rows();
    expect(pending.every((row) => row.sealed.v === undefined)).toBe(true);
    expect(pending[2].sealed.alg).toBe('p256-aesgcm');

    // The unlock, much later.
    const key = await importLockKey(await openVaultWithPin(PIN));
    expect(Array.from(await openVaultWithPin(PIN))).toEqual(Array.from(raw));
    expect(await openSealedLocal(key)).toEqual([['contact-storage', '{"names":["Ada"]}']]);
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'Written before the upgrade' }, { subject: 'Written after the upgrade, still locked' }]);
    expect(await upgradeVaultSealing(key)).toBe('created');
    const migrated = (await readVault())!;
    expect(migrated.sealingV2?.alg).toBe('xwing');
    // Kept for now: a tab running the older build reads only this key.
    expect(migrated.sealing).toBeDefined();

    // A tab still on the older build locks and seals with P-256; this build seals with X-Wing.
    await rowFromBeforeXWing({ subject: 'From a tab on the older build' });
    await sealDraft({ subject: 'From this build' });
    expect((await rows()).map((row) => row.sealed.v ?? null)).toEqual([null, 2]);
    expect(await upgradeVaultSealing(key)).toBe('unchanged');

    expect(await openSealedDrafts(key)).toEqual([{ subject: 'From a tab on the older build' }, { subject: 'From this build' }]);
    // No row needs P-256 any more: it goes.
    expect(await upgradeVaultSealing(key)).toBe('dropped-legacy');
    expect((await readVault())!.sealing).toBeUndefined();
    expect(await upgradeVaultSealing(key)).toBe('unchanged');

    await sealDraft({ subject: 'After P-256 went' });
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'After P-256 went' }]);
  });

  it('two windows unlocking at once make one X-Wing key, not two', async () => {
    const raw = await vaultFromBeforeXWing();
    const key = await importLockKey(raw);
    const results = await Promise.all([upgradeVaultSealing(key), upgradeVaultSealing(key)]);
    expect(results.filter((result) => result === 'created')).toHaveLength(1);
    const publicKey = (await readVault())!.sealingV2!.publicKey;
    await sealDraft({ subject: 'x' });
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'x' }]);
    expect((await readVault())!.sealingV2!.publicKey).toBe(publicKey);
  });

  it('a wrong lock key opens nothing and leaves every row, old and new, in place', async () => {
    const raw = await vaultFromBeforeXWing();
    const key = await importLockKey(raw);
    await rowFromBeforeXWing({ subject: 'old' });
    await upgradeVaultSealing(key);
    await sealDraft({ subject: 'new' });
    await expect(openSealedDrafts(await importLockKey(new Uint8Array(32).fill(1)))).rejects.toBeDefined();
    expect(await rows()).toHaveLength(2);
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'old' }, { subject: 'new' }]);
  });
});

describe('a row whose header was changed', () => {
  it('an X-Wing row presented as P-256 does not open', async () => {
    const raw = await createVault(PIN);
    const key = await importLockKey(raw);
    await sealDraft({ subject: 'Secret' });
    const [row] = await rows();
    const id = (row as { id?: number }).id!;
    await idb('sealed', 'readwrite', (store) => store.put({ id, sealed: { ...row.sealed, alg: 'p256-aesgcm' } }));
    expect(await openSealedDrafts(key)).toEqual([]);

    await sealDraft({ subject: 'Secret' });
    const [second] = await rows();
    const { v: _v, ...noVersion } = second.sealed;
    await idb('sealed', 'readwrite', (store) => store.put({ id: (second as { id?: number }).id!, sealed: { ...noVersion, alg: 'p256-aesgcm' } }));
    expect(await openSealedDrafts(key)).toEqual([]);
  });

  it('…in a vault that still has its P-256 key', async () => {
    const raw = await vaultFromBeforeXWing();
    const key = await importLockKey(raw);
    await upgradeVaultSealing(key);
    await sealDraft({ subject: 'Secret' });
    const [row] = await rows();
    const { v: _v, ...noVersion } = row.sealed;
    await idb('sealed', 'readwrite', (store) => store.put({ id: (row as { id?: number }).id!, sealed: { ...noVersion, alg: 'p256-aesgcm' } }));
    expect(await openSealedDrafts(key)).toEqual([]);
  });
});

describe('a changed PIN', () => {
  it('rewraps both keys while both exist: old and new rows open under the new lock key only', async () => {
    const oldRaw = await vaultFromBeforeXWing();
    const oldKey = await importLockKey(oldRaw);
    await rowFromBeforeXWing({ subject: 'P-256 row' });
    await upgradeVaultSealing(oldKey);
    await sealDraft({ subject: 'X-Wing row' });
    const before = (await readVault())!;

    const newRaw = await rotateVaultKey('another-pin', oldRaw);
    const after: VaultRecord = (await readVault())!;
    expect(after.sealing?.publicKey).toEqual(before.sealing?.publicKey);
    expect(after.sealingV2?.publicKey).toBe(before.sealingV2?.publicKey);

    await expect(openSealedDrafts(oldKey)).rejects.toBeDefined();
    expect(await openSealedDrafts(await importLockKey(newRaw))).toEqual([{ subject: 'P-256 row' }, { subject: 'X-Wing row' }]);
  });

  it('a vault with only the X-Wing key keeps only that one', async () => {
    const oldRaw = await createVault(PIN);
    await sealDraft({ subject: 'Before the new PIN' });
    const newRaw = await rotateVaultKey('another-pin', oldRaw);
    expect((await readVault())!.sealing).toBeUndefined();
    await sealDraft({ subject: 'After the new PIN' });
    expect(await openSealedDrafts(await importLockKey(newRaw))).toEqual([{ subject: 'Before the new PIN' }, { subject: 'After the new PIN' }]);
  });
});

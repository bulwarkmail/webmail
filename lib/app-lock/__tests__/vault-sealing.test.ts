/**
 * Break table. Each line is a guard in lib/app-lock, lib/pqc, lib/popout or public/sw.js, taken out
 * one at a time, and the test that fails without it (the first one vitest reports; several often do).
 * Reproduce: undo the guard, run lib/app-lock, lib/pqc, lib/popout, components/app-lock,
 * components/popout and lib/__tests__/sw-kept-code.test.ts with --maxWorkers=4: the named test fails. Not listed: the epoch check right after proveToMain and
 * the check before the late restore, which the next check catches the same way (review 4, W5 and W14).
 *
 * PIN change keeps the old P-256 pair: "makes new sealing keys and seals every waiting row to them inside the change: an old copy of the record opens nothing after it"
 * PIN change keeps the old X-Wing seed: "makes new sealing keys and seals every waiting row to them inside the change: an old copy of the record opens nothing after it"
 * PIN change seals nothing again: "makes new sealing keys and seals every waiting row to them inside the change: an old copy of the record opens nothing after it"
 * PIN change skips the P-256 rows: "makes new sealing keys and seals every waiting row to them inside the change: an old copy of the record opens nothing after it"
 * rotation without its compare: "refused because an older build changed the PIN meanwhile: its own new rows go, and the older build's change stands"
 * upgrade (and the retired-key migration) without its compare: "an upgrade that read the vault before an older build's PIN change writes nothing"
 * enrolment without its compare: "an enrolment that read the vault before an older build's PIN change doesn't undo it"
 * clearing previous ignores the tag: "clearing the key before a PIN change clears only the one that was moved from"
 * opening deletes before it delivers: "hands every value over before deleting a row; a failed hand-over deletes nothing"
 * migration drops retired keys without moving the rows on retired seeds: "keeps the retired seed through an unlock without the code, and the first unlock with it moves its rows and drops the retired keys"
 * no classicalSeal record at a fallback: "the lock seals with P-256, nothing readable is left, and the unlock is told"
 * unknown X-Wing rows deleted at opening: "an unknown version or algorithm stays; a known one that lacks a member goes"
 * retired seeds not used for opening: "keeps the retired seed through an unlock without the code, and the first unlock with it moves its rows and drops the retired keys"
 * retired P-256 keys not used for opening: "opens a P-256 row on a retired key at an unlock without the X-Wing code"
 * peppered rewrap ignores the PIN tag: "the rewrap with main's secret at an unlock does not undo a PIN change made meanwhile"
 * upgrade on a mismatched key forgets the old seed's rows: "is replaced at the next unlock: nothing is sealed to a key nobody can open, and rows on the old seed still open"
 * re-seal deletes rows it couldn't open: "makes new sealing keys and seals every waiting row to them inside the change: an old copy of the record opens nothing after it"
 * deleteVault leaves the X-Wing database: "goes with both its databases"
 * createVault keeps rows an older sign-out left: "clears X-Wing rows an older build's sign-out left behind"
 * opening keeps known rows that failed: "a stop before the record is written leaves the old PIN opening everything, and the new rows go at the opening"
 * unknown format decided on members again: "must fail: known v and alg, ct missing"
 * no torsion check on R (small order only): "Ed25519 half: honest public key, R of mixed order (rB plus a point of order 8), cofactored equation holds"
 * notice due for no-key too: "stays locked across the upgrade, opens the old rows at unlock and gets an X-Wing seed inside its P-256 wrap"
 * no vault lock: changes run at once: "runs changes one at a time across tabs, under one name"
 * a lock-time seal waits for the vault lock: "a lock-time seal goes on at once while another change holds it, and takes it when it is free"
 * a stored value's row replaces a newer copy: "leaves the newer copy: an older seal that lands late replaces nothing"
 * a seal drops every copy in the other store, newer ones too: "one with the code and one without, interleaved: the newer copy stays, in whichever store"
 * no check of the keys after a seal: "a lock in another tab that read the keys before a whole PIN change seals again to the new ones"
 * PIN change without its second pass after the write: "a lock in another tab that sealed to the old keys just before the write loses nothing"
 * enable clears X-Wing rows before checking for another window's vault: "an enable that finds another window's vault once it has the lock leaves that vault's rows alone"
 * a lock during an unlock doesn't stop it: "a lock while an unlock is still behind the lock screen stops it: nothing is put back and the key goes"
 * a stopped unlock keeps the key: "a lock while an unlock is still behind the lock screen stops it: nothing is put back and the key goes"
 * a late restore overwrites what the app wrote since: "a late one leaves alone what the open app wrote since, and puts back the rest"
 * a restore ignores a lock meanwhile: "writes nothing and leaves the rows when the app locked again meanwhile"
 * the lock at a start doesn't wait for the code: "waits for the code when it comes within the wait, and seals with X-Wing"
 * the start-up scrub seals although the app was unlocked during the wait: "seals nothing when the app was unlocked during the wait: the values belong to the open app"
 * a PIN change goes on without the code: "is refused without the X-Wing code, and nothing changes"
 * a refused X-Wing write drops the value instead of falling back: "a row the X-Wing database refuses goes to the P-256 store, and the notice stays quiet about it"
 * worker: kept code not awaited at a cold start: "is there for the first request after the worker starts again, before its keys were read"
 * worker: keeps any answer, not only JavaScript: "keeps only JavaScript that came straight from this origin's static files"
 * worker: older builds' kept code stays: "is kept per build: a new build's worker drops an older build's once no tab runs it"
 * page: names chunk requests that started before the import: "with a runtime that takes its script tags off again, names the chunk requests that started during the import"
 * page: no observer, script tags only: "with a runtime that takes its script tags off again, names the chunk requests that started during the import"
 * an unlock doesn't wait for the start's scrub: "an unlock right after a start waits for the start's scrub, so nothing it seals goes missing"
 * another window's unlock opens this tab despite a lock meanwhile: "another window's unlock doesn't open this tab when a lock comes while it checks"
 * worker: fetches again what another worker kept (offline: not kept): "a worker that started before another one kept the code takes it from the cache when named again, without the network"
 * page: doesn't name the chunks to a worker that takes over later: "names them again to a worker that takes over later, as after a deploy"
 * a moved row deletes its original (same stamp) before the record is written: "stopped halfway through sealing the rows again: the PIN in force opens each value once, the other PIN nothing"
 * the re-seal adds without keepEqual: "stopped halfway through sealing the rows again: the PIN in force opens each value once, the other PIN nothing"
 * no deadline on a wait for the vault lock: "gives up waiting after the deadline when another tab holds it and stopped, without running anything"
 * in-tab queue without its deadline: "without Web Locks, a turn behind a change that never ends gives up after the deadline, and the queue goes on after it"
 * a sign-out or disable waits on a stuck vault lock and fails: "a tab that holds the vault lock and stopped running keeps nobody from it"
 * a wipe fails on a stuck vault lock: "a wipe still clears every sealed row"
 * an unlock fails on a stuck vault lock: "a tab that holds the vault lock and stopped running does not keep the user out: the unlock opens, the rows wait"
 * an unlock fails when clearing the key before meets a stuck vault lock: "a tab that holds the vault lock and stopped running does not keep the user out: the unlock opens, the rows wait"
 * PIN dialog: no word for a busy vault: "comes back usable, with nothing to say, when the app locked again while it opened"
 * a stopped unlock returns instead of saying so: "a lock while an unlock is still behind the lock screen stops it: nothing is put back and the key goes"
 * lock screen shows a failure for a stopped unlock: "comes back usable, with nothing to say, when the app locked again while it opened"
 * a seal ignores a wipe meanwhile: "after a wipe nothing sealed remains, and the seal counts as done"
 * a wipe writes no stamp: "after a wipe nothing sealed remains, and the seal counts as done"
 * sealing with no vault makes the databases: "with no vault at all, sealing makes no database"
 * a seal that crossed a disable leaves the databases made again: "after a disable neither database is made again, and the seal says there was no vault"
 * the scrub drops a value although the lock went off: "keeps the values: with no vault there is no lock to keep them from"
 * two rows of one seal both delivered: "a draft whose seal crossed a whole PIN change comes back once"
 * a start scrub ignores a tab that unlocked meanwhile: "leaves alone what the other tab put back once it unlocked"
 * PIN change without the Web Lock: "an upgrade and an opening from other tabs wait for a running PIN change, and then change nothing under the old key"
 * opening rows without the Web Lock: "an upgrade and an opening from other tabs wait for a running PIN change, and then change nothing under the old key"
 * drafts handed over after a lock: "a lock that comes while the unlock hands drafts over keeps them sealed"
 * a seal keeps its stale row after a key change: "a seal whose key check fails takes its stale row off: one row stays, under the new keys"
 * PIN change moves only rows on current keys, not on retired ones: "a vault an earlier beta left: rows on its retired keys move with a PIN change made before the migration ran"
 * page: the sealing chunks not named first: "names the sealing chunks first, however many other chunks the page loads meanwhile"
 * worker: back to 24 per message: "keeps at most 64 chunks of what one page names, the first ones (the page names the sealing code first)"
 * compositeWith takes any context: "names its use: a signature for one context fails under every other, and no context is refused"
 * sealFor throws on a malformed P-256 key: "a request with a malformed P-256 key and no usable X-Wing offer gets null, not a throw"
 * pop-out host answers with nothing sealed: "answers nothing, and throws nothing, to a request whose key seals nothing"
 * a done PIN change fails when clearing the key before meets a stuck vault lock: "a PIN change whose vault lock gets stuck right after it is done: done, the key before waits for the next unlock"
 */

/**
 * App lock's sealing keys: a P-256 key and an X-Wing key whose seed rides inside the P-256 wrap,
 * rows in two databases, new keys at every PIN change with every waiting row sealed again inside
 * it, and every way an older build, a lock in another tab, a stop halfway or a missing chunk could
 * lose a row, keep it readable or seal to a key nobody can open. "Older build" is the code as it
 * was before X-Wing, unchanged: fixtures/vault-before-xwing.ts and
 * scripts/perf-guard/fixtures/sealed-before-xwing.ts. "Earlier beta" is a vault whose wrap holds
 * retired keys (`bret`), which an earlier beta build wrote at a PIN change.
 */

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { importLockKey, open, seal } from '../crypto';
import { preloadSealing, resetSealingCodeForTests } from '../sealing-code';
import {
  addVaultHello,
  addVaultPrf,
  classicalSealNoticeDue,
  clearClassicalSeal,
  clearSealed,
  clearVaultPrevious,
  createVault,
  deleteVault,
  openSealedDrafts,
  openSealedLocal,
  openVaultPrevious,
  openVaultWithPin,
  readVault,
  removeVaultPrf,
  rotateVaultKey,
  sealDraft,
  SealingCodeMissingError,
  sealLocal,
  setVaultPauseForTests,
  upgradeVaultSealing,
  VAULT_DB,
  VaultChangedError,
  VaultExistsError,
  WrongPinError,
  xwingRowsLeft,
} from '../vault';
import { setVaultLockDeadlineForTests, VaultBusyError } from '../vault-lock';
import { installFakeLocks } from './fake-locks';
import * as before from './fixtures/vault-before-xwing';

// PBKDF2 at the app's 600,000 rounds takes seconds per PIN; vault.test.ts checks that count.
vi.mock('../crypto', async (original) => ({ ...(await original<typeof import('../crypto')>()), PBKDF2_ITERATIONS: 1_000 }));

const PIN = 'correct-pin';
const XWING_DB = `${VAULT_DB}-xwing`;
const PURPOSE = 'bulwark-app-lock-seal-v2';

type Row = { id: number; sealed: Record<string, unknown>; local?: string; at?: number; nonce?: string };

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
const allRows = async () => [...(await p256Rows()), ...(await xwingRows())];
const putRow = (name: string, store: string, row: Omit<Row, 'id'> & { id?: number }) => idb(name, store, 'readwrite', (objects) => objects.put(row));
const putVault = (record: unknown) => idb(VAULT_DB, 'records', 'readwrite', (store) => store.put(record));

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** What's inside the P-256 wrap: the private JWK and this build's members. */
async function secrets(raw: Uint8Array): Promise<Record<string, unknown>> {
  const vault = (await readVault())!;
  return JSON.parse(new TextDecoder().decode(await open(await importLockKey(raw), vault.sealing!.privateKey)));
}

async function databaseNames(): Promise<string[]> {
  return (await indexedDB.databases()).map((db) => db.name ?? '');
}

/**
 * The vault as an earlier beta build's PIN change left it, under the same lock key for brevity: new
 * P-256 and X-Wing keys, and the keys before them retired into `bret`. Rows sealed before this are
 * on the retired keys.
 */
async function asEarlierBeta(raw: Uint8Array, moreRetired: Array<{ jwk?: JsonWebKey; bxw?: string }> = []): Promise<void> {
  const vault = (await readVault())!;
  const { bxw: oldSeed, ...oldJwk } = await secrets(raw);
  const pqc = (await preloadSealing())!;
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
  const xwing = await pqc.generateSealingKey();
  const inside = {
    ...(await crypto.subtle.exportKey('jwk', pair.privateKey)),
    bxw: b64(xwing.seed),
    bret: [{ jwk: oldJwk as JsonWebKey, bxw: oldSeed as string }, ...moreRetired],
  };
  const privateKey = await seal(await importLockKey(raw), new TextEncoder().encode(JSON.stringify(inside)));
  await putVault({ ...vault, sealing: { publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey), privateKey }, sealingV2: { alg: 'xwing', publicKey: b64(xwing.publicKey) } });
}

/** Another tab holds the vault lock: every lock-time seal here goes on without it. */
function anotherTabHoldsTheLock(): void {
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: async (_name: string, ...rest: unknown[]) => {
        const callback = rest.at(-1) as (lock: unknown) => Promise<unknown>;
        const options = rest.length > 1 ? (rest[0] as { ifAvailable?: boolean }) : {};
        return callback(options.ifAvailable ? null : { name: 'bulwark-app-lock-vault' });
      },
    },
  });
}

beforeEach(async () => {
  await deleteVault();
  await preloadSealing();
});

afterEach(() => {
  setVaultPauseForTests(null);
  vi.restoreAllMocks();
  delete (navigator as unknown as { locks?: unknown }).locks;
});

describe('a new vault', () => {
  it('has a P-256 key, and an X-Wing key whose seed is inside the P-256 wrap; X-Wing rows go to their own database', async () => {
    const raw = await createVault(PIN);
    const key = await importLockKey(raw);
    const vault = (await readVault())!;
    expect(vault.sealing?.publicKey.crv).toBe('P-256');
    expect(vault.sealingV2).toEqual({ alg: 'xwing', publicKey: expect.any(String) });
    expect(vault.xwingExpected).toBe(true);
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

  it('an enable that finds another window\'s vault once it has the lock leaves that vault\'s rows alone', async () => {
    await createVault(PIN);
    await sealDraft({ subject: 'the other window\'s' });
    // The first look (before the lock) saw no vault yet.
    vi.spyOn(indexedDB, 'databases').mockResolvedValueOnce([]);
    await expect(createVault('another-pin')).rejects.toBeInstanceOf(VaultExistsError);
    expect((await xwingRows()).length).toBe(1);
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
    const newRaw = await before.rotateVaultKey('older-build-pin', oldRaw);
    await before.sealDraft({ subject: 'p' });
    await expect(openSealedDrafts(await importLockKey(oldRaw))).rejects.toBeDefined();
    expect(await openSealedDrafts(await importLockKey(newRaw))).toEqual([{ subject: 'p' }]);
  });
});

describe('a PIN change on this build', () => {
  it('makes new sealing keys and seals every waiting row to them inside the change: an old copy of the record opens nothing after it', async () => {
    const oldRaw = await createVault(PIN);
    const oldCopy = (await readVault())!;
    const oldSeed = (await secrets(oldRaw)).bxw;
    await before.sealDraft({ subject: 'P-256 row before' });
    await sealDraft({ subject: 'X-Wing row before' });
    await sealLocal('contact-storage', 'X-Wing contacts before');

    const newRaw = await rotateVaultKey('another-pin', oldRaw);
    const after = (await readVault())!;
    expect(after.sealing!.publicKey).not.toEqual(oldCopy.sealing!.publicKey);
    expect(after.sealingV2!.publicKey).not.toBe(oldCopy.sealingV2!.publicKey);
    const inside = await secrets(newRaw);
    expect(inside.bxw).not.toBe(oldSeed);
    // No retired keys: the rows moved instead.
    expect(inside.bret).toBeUndefined();
    expect((await p256Rows()).length).toBe(1);
    expect((await xwingRows()).length).toBe(2);

    await sealDraft({ subject: 'X-Wing row after' });
    await before.sealDraft({ subject: 'P-256 row after' });
    // The old copy of the record and the old lock key: the keys inside open none of the rows now.
    const oldInside = JSON.parse(new TextDecoder().decode(await open(await importLockKey(oldRaw), oldCopy.sealing!.privateKey)));
    const pqc = (await preloadSealing())!;
    const oldRecipient = await pqc.recipientFromSeed(unb64(oldInside.bxw));
    for (const row of await xwingRows()) await expect(oldRecipient.open(row.sealed as never, PURPOSE)).rejects.toBeDefined();
    const { importLegacyPrivateKey, openLegacySealed } = await import('@/lib/popout/sealed');
    const oldP256 = await importLegacyPrivateKey({ ...oldInside, bxw: undefined });
    for (const row of await p256Rows()) await expect(openLegacySealed(oldP256, row.sealed as never)).rejects.toBeDefined();

    const newKey = await importLockKey(newRaw);
    const drafts = await openSealedDrafts(newKey);
    expect(drafts).toEqual(expect.arrayContaining([{ subject: 'P-256 row before' }, { subject: 'X-Wing row before' }, { subject: 'X-Wing row after' }, { subject: 'P-256 row after' }]));
    expect(drafts).toHaveLength(4);
    expect(await openSealedLocal(newKey)).toEqual([['contact-storage', 'X-Wing contacts before']]);
  });

  it('moves the P-256 rows waiting through it to the new P-256 key, so an older build opens them after', async () => {
    const oldRaw = await createVault(PIN);
    await before.sealDraft({ subject: 'waiting' });
    const newRaw = await rotateVaultKey('another-pin', oldRaw);
    expect(await before.openSealedDrafts(await importLockKey(newRaw))).toEqual([{ subject: 'waiting' }]);
  });

  it('is refused without the X-Wing code, and nothing changes', async () => {
    const oldRaw = await createVault(PIN);
    await sealDraft({ subject: 'X-Wing, before' });
    const vault = await readVault();
    vi.resetModules();
    vi.doMock('@/lib/pqc/seal', () => {
      throw new Error('Loading chunk failed');
    });
    try {
      const offline = await import('../vault');
      await expect(offline.rotateVaultKey('another-pin', oldRaw)).rejects.toBeInstanceOf(offline.SealingCodeMissingError);
    } finally {
      vi.doUnmock('@/lib/pqc/seal');
      vi.resetModules();
    }
    expect(await readVault()).toEqual(vault);
    expect(await openSealedDrafts(await importLockKey(oldRaw))).toEqual([{ subject: 'X-Wing, before' }]);
    expect(SealingCodeMissingError).toBeDefined();
  });

  it('leaves a row no key opens, and one of a format it doesn\'t know, where they are', async () => {
    const oldRaw = await createVault(PIN);
    await sealDraft({ subject: 'known' });
    const [known] = await xwingRows();
    const stranger = await (await preloadSealing())!.generateSealingKey();
    const strangers = await (await preloadSealing())!.sealJson(stranger.publicKey, PURPOSE, 'for someone else');
    await putRow(XWING_DB, 'rows', { sealed: strangers as never });
    await putRow(XWING_DB, 'rows', { sealed: { ...known.sealed, v: 3 } });
    await putRow(VAULT_DB, 'sealed', { sealed: { v: 3, alg: 'p384-later', iv: 'AA==', data: 'AA==' } });
    await rotateVaultKey('another-pin', oldRaw);
    // The known one moved; the other three are untouched until an opening decides.
    const left = await allRows();
    expect(left.filter((row) => row.sealed.v === 3)).toHaveLength(2);
    expect(left.some((row) => JSON.stringify(row.sealed) === JSON.stringify(strangers))).toBe(true);
    expect(left).toHaveLength(4);
  });

  it('a stop before the record is written leaves the old PIN opening everything, and the new rows go at the opening', async () => {
    const oldRaw = await createVault(PIN);
    await sealDraft({ subject: 'X-Wing' });
    await before.sealDraft({ subject: 'P-256' });
    const vault = await readVault();
    setVaultPauseForTests(async (step) => {
      if (step === 'rotate') throw new Error('tab closed');
    });
    await expect(rotateVaultKey('another-pin', oldRaw)).rejects.toThrow('tab closed');
    setVaultPauseForTests(null);
    expect(await readVault()).toEqual(vault);
    expect(await allRows()).toHaveLength(4);
    expect(await openSealedDrafts(await importLockKey(oldRaw))).toEqual(expect.arrayContaining([{ subject: 'X-Wing' }, { subject: 'P-256' }]));
    expect(await allRows()).toEqual([]);
  });

  it('a stop after the record is written opens each value once under the new key, here and in an older build', async () => {
    const oldRaw = await createVault(PIN);
    await sealDraft({ subject: 'X-Wing' });
    await before.sealDraft({ subject: 'P-256' });
    let newRaw: Uint8Array | null = null;
    setVaultPauseForTests(async (step) => {
      if (step === 'rotate-written') throw new Error('tab closed');
    });
    newRaw = randomRaw();
    await expect(rotateVaultKey('another-pin', oldRaw, newRaw)).rejects.toThrow('tab closed');
    setVaultPauseForTests(null);
    const newKey = await importLockKey(newRaw);
    expect(await before.openSealedDrafts(newKey)).toEqual([{ subject: 'P-256' }]);
    expect(await openSealedDrafts(newKey)).toEqual([{ subject: 'X-Wing' }]);
    expect(await allRows()).toEqual([]);
  });

  it('refused because an older build changed the PIN meanwhile: its own new rows go, and the older build\'s change stands', async () => {
    const oldRaw = await createVault(PIN);
    await sealDraft({ subject: 'X-Wing' });
    await before.sealDraft({ subject: 'P-256' });
    let olderRaw: Uint8Array | null = null;
    setVaultPauseForTests(async (step) => {
      if (step !== 'rotate' || olderRaw) return;
      olderRaw = await before.rotateVaultKey('older-build-pin', oldRaw);
    });
    await expect(rotateVaultKey('another-pin', oldRaw)).rejects.toBeInstanceOf(VaultChangedError);
    setVaultPauseForTests(null);
    expect(await allRows()).toHaveLength(2);
    const olderKey = await importLockKey(olderRaw!);
    expect(await openSealedDrafts(olderKey)).toEqual(expect.arrayContaining([{ subject: 'X-Wing' }, { subject: 'P-256' }]));
  });

  it('a lock in another tab that sealed to the old keys just before the write loses nothing', async () => {
    const oldRaw = await createVault(PIN);
    let sealed = false;
    setVaultPauseForTests(async (step) => {
      if (step !== 'rotate' || sealed) return;
      sealed = true;
      // Lock-time sealing doesn't wait for the vault lock the change holds.
      expect(await sealDraft({ subject: 'sealed during the change' })).toBe(true);
      expect(await sealLocal('notification-center', '[1]')).toBe(true);
    });
    const newRaw = await rotateVaultKey('another-pin', oldRaw);
    setVaultPauseForTests(null);
    const newKey = await importLockKey(newRaw);
    expect(await openSealedDrafts(newKey)).toEqual([{ subject: 'sealed during the change' }]);
    expect(await openSealedLocal(newKey)).toEqual([['notification-center', '[1]']]);
  });

  it('a lock in another tab that read the keys before a whole PIN change seals again to the new ones', async () => {
    const oldRaw = await createVault(PIN);
    let newRaw: Uint8Array | null = null;
    setVaultPauseForTests(async (step) => {
      if (step !== 'seal-read' || newRaw) return;
      newRaw = await rotateVaultKey('another-pin', oldRaw);
    });
    expect(await sealDraft({ subject: 'sealed across the change' })).toBe(true);
    setVaultPauseForTests(null);
    expect(await openSealedDrafts(await importLockKey(newRaw!))).toEqual([{ subject: 'sealed across the change' }]);
  });

  it('a lock in another tab whose check comes after the write seals again to the new keys', async () => {
    const oldRaw = await createVault(PIN);
    let newRaw: Uint8Array | null = null;
    setVaultPauseForTests(async (step) => {
      if (step !== 'seal' || newRaw) return;
      newRaw = await rotateVaultKey('another-pin', oldRaw);
    });
    expect(await sealLocal('contact-storage', 'Ada')).toBe(true);
    setVaultPauseForTests(null);
    expect(await openSealedLocal(await importLockKey(newRaw!))).toEqual([['contact-storage', 'Ada']]);
  });
});

function randomRaw(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

describe('writes that cross a PIN change', () => {
  it('an upgrade that read the vault before an older build\'s PIN change writes nothing', async () => {
    const oldRaw = await before.createVault(PIN);
    await before.sealDraft({ subject: 'x' });
    let newRaw: Uint8Array | null = null;
    setVaultPauseForTests(async (step) => {
      if (step !== 'upgrade' || newRaw) return;
      newRaw = await before.rotateVaultKey('older-build-pin', oldRaw);
    });
    expect(await upgradeVaultSealing(await importLockKey(oldRaw))).toBe('unchanged');
    setVaultPauseForTests(null);
    const newKey = await importLockKey(newRaw!);
    expect(await upgradeVaultSealing(newKey)).toBe('created');
    await sealDraft({ subject: 'y' });
    expect(await openSealedDrafts(newKey)).toEqual([{ subject: 'x' }, { subject: 'y' }]);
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

  it('an enrolment that read the vault before an older build\'s PIN change doesn\'t undo it', async () => {
    const oldRaw = await createVault(PIN);
    let newRaw: Uint8Array | null = null;
    setVaultPauseForTests(async (step) => {
      if (step !== 'enrol' || newRaw) return;
      newRaw = await before.rotateVaultKey('older-build-pin', oldRaw);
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

describe('a vault an earlier beta build left with retired keys', () => {
  it('opens a P-256 row on a retired key at an unlock without the X-Wing code', async () => {
    const raw = await createVault(PIN);
    await before.sealDraft({ subject: 'on the retired P-256 key' });
    await asEarlierBeta(raw);
    resetSealingCodeForTests();
    expect(await openSealedDrafts(await importLockKey(raw))).toEqual([{ subject: 'on the retired P-256 key' }]);
  });

  it('keeps the retired seed through an unlock without the code, and the first unlock with it moves its rows and drops the retired keys', async () => {
    const raw = await createVault(PIN);
    const key = await importLockKey(raw);
    await sealDraft({ subject: 'on the retired seed' });
    await sealLocal('contact-storage', 'on the retired seed too');
    await before.sealDraft({ subject: 'on the retired P-256 key' });
    await asEarlierBeta(raw);

    resetSealingCodeForTests();
    expect(await upgradeVaultSealing(key)).toBe('unchanged');
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'on the retired P-256 key' }]);
    expect(await xwingRowsLeft()).toBe(true);

    await preloadSealing();
    expect(await upgradeVaultSealing(key)).toBe('retired-moved');
    expect((await secrets(raw)).bret).toBeUndefined();
    expect(await upgradeVaultSealing(key)).toBe('unchanged');
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'on the retired seed' }]);
    expect(await openSealedLocal(key)).toEqual([['contact-storage', 'on the retired seed too']]);
  });

  it('moves a P-256 row on a retired key to the current one, so an older build opens it after', async () => {
    const raw = await createVault(PIN);
    await before.sealDraft({ subject: 'on the retired P-256 key' });
    await asEarlierBeta(raw);
    expect(await upgradeVaultSealing(await importLockKey(raw))).toBe('retired-moved');
    expect(await before.openSealedDrafts(await importLockKey(raw))).toEqual([{ subject: 'on the retired P-256 key' }]);
  });

  it('a retired seed that doesn\'t decode costs nothing else: the rows open and the retired keys go', async () => {
    const raw = await createVault(PIN);
    const key = await importLockKey(raw);
    await sealDraft({ subject: 'X-Wing' });
    await before.sealDraft({ subject: 'P-256' });
    await asEarlierBeta(raw, [{ bxw: 'AAAA' }, { bxw: '!!not base64!!' }, { jwk: { kty: 'EC', crv: 'P-256' } }]);
    expect(await upgradeVaultSealing(key)).toBe('retired-moved');
    expect((await secrets(raw)).bret).toBeUndefined();
    expect(await openSealedDrafts(key)).toEqual(expect.arrayContaining([{ subject: 'X-Wing' }, { subject: 'P-256' }]));
  });

  it('a migration that read the vault before an older build\'s PIN change writes nothing, and runs again under the new key', async () => {
    const raw = await createVault(PIN);
    await sealDraft({ subject: 'on the retired seed' });
    await asEarlierBeta(raw);
    let newRaw: Uint8Array | null = null;
    setVaultPauseForTests(async (step) => {
      if (step !== 'upgrade' || newRaw) return;
      newRaw = await before.rotateVaultKey('older-build-pin', raw);
    });
    expect(await upgradeVaultSealing(await importLockKey(raw))).toBe('unchanged');
    setVaultPauseForTests(null);
    expect((await xwingRows()).length).toBe(1);
    const newKey = await importLockKey(newRaw!);
    expect((await secrets(newRaw!)).bret).toBeDefined();
    expect(await upgradeVaultSealing(newKey)).toBe('retired-moved');
    expect(await openSealedDrafts(newKey)).toEqual([{ subject: 'on the retired seed' }]);
  });
});

describe('an X-Wing public key that doesn\'t belong to the seed', () => {
  it('is replaced at the next unlock: nothing is sealed to a key nobody can open, and rows on the old seed still open', async () => {
    const raw = await createVault(PIN);
    const key = await importLockKey(raw);
    await sealDraft({ subject: 'sealed before the key went wrong' });
    const vault = (await readVault())!;
    const stranger = await (await preloadSealing())!.generateSealingKey();
    await putVault({ ...vault, sealingV2: { alg: 'xwing', publicKey: b64(stranger.publicKey) } });
    expect(await upgradeVaultSealing(key)).toBe('replaced');
    await sealDraft({ subject: 'opens' });
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'sealed before the key went wrong' }, { subject: 'opens' }]);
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
  it('the lock seals with P-256, nothing readable is left, and the unlock is told', async () => {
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
    expect((await readVault())!.classicalSeal?.reason).toBe('code-missing');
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

  it('a chunk request that hasn\'t answered holds up neither the lock nor the unlock: both finish before the code arrives', async () => {
    const raw = await createVault(PIN);
    await sealDraft({ subject: 'X-Wing, before' });
    const events: string[] = [];
    let arrive: (module: unknown) => void = () => {};
    vi.resetModules();
    vi.doMock('@/lib/pqc/seal', () => new Promise((resolve) => {
      events.push('code requested');
      arrive = resolve as (module: unknown) => void;
    }));
    try {
      const code = await import('../sealing-code');
      const hanging = await import('../vault');
      void code.preloadSealing();
      for (const subject of ['a', 'b', 'c']) await hanging.sealDraft({ subject });
      await hanging.sealLocal('contact-storage', 'Ada');
      await hanging.sealLocal('notification-center', '[]');
      events.push('locked');
      // Sealed within one millisecond, the three come back in no fixed order.
      const opened = await hanging.openSealedDrafts(await importLockKey(raw)) as Array<{ subject: string }>;
      expect(opened.map((draft) => draft.subject).sort()).toEqual(['a', 'b', 'c']);
      events.push('unlocked');
      arrive(await vi.importActual('@/lib/pqc/seal'));
      await code.whenSealingLoaded();
      events.push('code arrived');
    } finally {
      vi.doUnmock('@/lib/pqc/seal');
      vi.resetModules();
    }
    expect(events).toEqual(['code requested', 'locked', 'unlocked', 'code arrived']);
    expect(await openSealedDrafts(await importLockKey(raw))).toEqual([{ subject: 'X-Wing, before' }]);
  });

  it('a row the X-Wing database refuses goes to the P-256 store, and the notice stays quiet about it', async () => {
    const key = await importLockKey(await createVault(PIN));
    const original = IDBObjectStore.prototype.add;
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, value: unknown, id?: IDBValidKey) {
      if (this.transaction.db.name === XWING_DB) throw new DOMException('Damaged', 'UnknownError');
      return original.call(this, value, id);
    });
    expect(await sealDraft({ subject: 'Unsaved' })).toBe(true);
    expect(await sealLocal('contact-storage', 'Ada')).toBe(true);
    vi.restoreAllMocks();
    expect((await p256Rows()).map((row) => row.sealed.alg)).toEqual(['p256-aesgcm', 'p256-aesgcm']);
    expect((await readVault())!.classicalSeal?.reason).toBe('store-failed');
    expect(await classicalSealNoticeDue()).toBe(false);
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'Unsaved' }]);
    expect(await openSealedLocal(key)).toEqual([['contact-storage', 'Ada']]);
  });

  it('the notice: due after a fallback for want of the code, kept over a later fallback of another kind, never for a vault an older build made', async () => {
    await before.createVault(PIN);
    resetSealingCodeForTests();
    await sealDraft({ subject: 'no key yet' });
    expect((await readVault())!.classicalSeal?.reason).toBe('no-key');
    expect(await classicalSealNoticeDue()).toBe(false);

    await deleteVault();
    await preloadSealing();
    await createVault(PIN);
    resetSealingCodeForTests();
    await sealDraft({ subject: 'code missing' });
    await preloadSealing();
    const original = IDBObjectStore.prototype.add;
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, value: unknown, id?: IDBValidKey) {
      if (this.transaction.db.name === XWING_DB) throw new DOMException('Damaged', 'UnknownError');
      return original.call(this, value, id);
    });
    await sealDraft({ subject: 'store failed' });
    vi.restoreAllMocks();
    expect((await readVault())!.classicalSeal?.reason).toBe('code-missing');
    expect(await classicalSealNoticeDue()).toBe(true);
  });
});

describe('two tabs locking at once', () => {
  it('the same stored value sealed by both keeps exactly one copy, and both drafts stay', async () => {
    const key = await importLockKey(await createVault(PIN));
    anotherTabHoldsTheLock();
    await Promise.all([
      sealLocal('notification-center', '["from tab one"]'),
      sealLocal('notification-center', '["from tab two"]'),
      sealDraft({ subject: 'tab one' }),
      sealDraft({ subject: 'tab two' }),
    ]);
    expect((await allRows()).filter((row) => row.local === 'notification-center')).toHaveLength(1);
    const restored = await openSealedLocal(key);
    expect(restored).toHaveLength(1);
    expect(['["from tab one"]', '["from tab two"]']).toContain(restored[0][1]);
    expect(await openSealedDrafts(key)).toEqual(expect.arrayContaining([{ subject: 'tab one' }, { subject: 'tab two' }]));
  });

  it('one with the code and one without, interleaved: the newer copy stays, in whichever store', async () => {
    const key = await importLockKey(await createVault(PIN));
    anotherTabHoldsTheLock();
    let second: Promise<boolean> | null = null;
    // Tab one (X-Wing) has added its row and not yet looked at the other store; tab two (no code) seals all the way.
    setVaultPauseForTests(async (step) => {
      if (step !== 'seal' || second) return;
      second = sealLocal('contact-storage', 'tab two', null);
      await second;
    });
    const first = await sealLocal('contact-storage', 'tab one');
    setVaultPauseForTests(null);
    expect(first).toBe(true);
    expect(await second).toBe(true);
    const copies = (await allRows()).filter((row) => row.local === 'contact-storage');
    expect(copies).toHaveLength(1);
    const newest = await openSealedLocal(key);
    expect(newest).toHaveLength(1);
  });
});

describe('a stored value sealed while a newer copy is there', () => {
  it('leaves the newer copy: an older seal that lands late replaces nothing', async () => {
    const key = await importLockKey(await createVault(PIN));
    const pqc = (await preloadSealing())!;
    const publicKey = unb64((await readVault())!.sealingV2!.publicKey);
    await putRow(XWING_DB, 'rows', { sealed: await pqc.sealJson(publicKey, PURPOSE, 'newer') as never, local: 'contact-storage', at: Date.now() + 60_000 });
    expect(await sealLocal('contact-storage', 'older')).toBe(true);
    expect(await openSealedLocal(key)).toEqual([['contact-storage', 'newer']]);
  });
});

describe('a PIN change is all or nothing, for every kind of row', () => {
  const NEW_PIN = 'another-pin-42';
  /** Where the change stops, and whether the record with the new keys was written by then. */
  const stops = [
    { step: 'reseal-row', at: 1, written: false, name: 'after the first row was sealed again' },
    { step: 'reseal-row', at: 3, written: false, name: 'halfway through sealing the rows again' },
    { step: 'rotate', at: 1, written: false, name: 'with every row sealed again, before the record is written' },
    { step: 'rotate-before-deletes', at: 1, written: true, name: 'after the record is written, before the originals go' },
    { step: 'rotate-written', at: 1, written: true, name: 'after the originals went, before the second pass' },
  ] as const;

  async function fourKinds(): Promise<Uint8Array> {
    const raw = await createVault(PIN);
    await sealDraft({ subject: 'X-Wing draft' });
    await before.sealDraft({ subject: 'P-256 draft' });
    await sealLocal('notification-center', '["X-Wing notices"]');
    await sealLocal('contact-storage', 'P-256 contacts', null);
    expect((await xwingRows()).length).toBe(2);
    expect((await p256Rows()).length).toBe(2);
    return raw;
  }

  async function stopAt(stop: (typeof stops)[number], oldRaw: Uint8Array): Promise<void> {
    let seen = 0;
    setVaultPauseForTests(async (step) => {
      if (step === stop.step && ++seen === stop.at) throw new Error('tab closed');
    });
    await expect(rotateVaultKey(NEW_PIN, oldRaw)).rejects.toThrow('tab closed');
    setVaultPauseForTests(null);
  }

  it.each(stops.map((stop) => [stop.name, stop] as const))('stopped %s: the PIN in force opens each value once, the other PIN nothing', async (_name, stop) => {
    const oldRaw = await fourKinds();
    await stopAt(stop, oldRaw);
    const inForce = stop.written ? NEW_PIN : PIN;
    await expect(openVaultWithPin(stop.written ? PIN : NEW_PIN)).rejects.toBeInstanceOf(WrongPinError);
    const key = await importLockKey(await openVaultWithPin(inForce));
    const drafts = await openSealedDrafts(key);
    expect(drafts).toHaveLength(2);
    expect(drafts).toEqual(expect.arrayContaining([{ subject: 'X-Wing draft' }, { subject: 'P-256 draft' }]));
    expect((await openSealedLocal(key)).sort()).toEqual([['contact-storage', 'P-256 contacts'], ['notification-center', '["X-Wing notices"]']]);
    expect(await allRows()).toEqual([]);
  });

  it.each(stops.map((stop) => [stop.name, stop] as const))('stopped %s: the previous release opens every P-256 value with the key in force', async (_name, stop) => {
    const oldRaw = await fourKinds();
    await stopAt(stop, oldRaw);
    const key = await importLockKey(await before.openVaultWithPin(stop.written ? NEW_PIN : PIN));
    expect(await before.openSealedDrafts(key)).toEqual([{ subject: 'P-256 draft' }]);
    expect(await before.openSealedLocal(key)).toEqual([['contact-storage', 'P-256 contacts']]);
  });

  it('a stop before the record is written keeps stored values for the old PIN too', async () => {
    const oldRaw = await createVault(PIN);
    await sealLocal('notification-center', '[1]');
    await sealLocal('contact-storage', 'Ada', null);
    setVaultPauseForTests(async (step) => {
      if (step === 'rotate') throw new Error('tab closed');
    });
    await expect(rotateVaultKey('another-pin', oldRaw)).rejects.toThrow('tab closed');
    setVaultPauseForTests(null);
    const local = await openSealedLocal(await importLockKey(oldRaw));
    expect(local.map(([key]) => key).sort()).toEqual(['contact-storage', 'notification-center']);
  });

  it('a change refused because an older build changed the PIN keeps stored values', async () => {
    const oldRaw = await createVault(PIN);
    await sealLocal('notification-center', '[1]');
    let olderRaw: Uint8Array | null = null;
    setVaultPauseForTests(async (step) => {
      if (step !== 'rotate' || olderRaw) return;
      olderRaw = await before.rotateVaultKey('older-build-pin', oldRaw);
    });
    await expect(rotateVaultKey('another-pin', oldRaw)).rejects.toBeInstanceOf(VaultChangedError);
    setVaultPauseForTests(null);
    expect(await openSealedLocal(await importLockKey(olderRaw!))).toEqual([['notification-center', '[1]']]);
  });

  it('a vault an earlier beta left: rows on its retired keys move with a PIN change made before the migration ran', async () => {
    const raw = await createVault(PIN);
    await sealDraft({ subject: 'on the retired seed' });
    await before.sealDraft({ subject: 'on the retired P-256 key' });
    await sealLocal('contact-storage', 'on the retired seed too');
    await asEarlierBeta(raw);
    const newRaw = await rotateVaultKey('another-pin', raw);
    const key = await importLockKey(newRaw);
    expect(await openSealedDrafts(key)).toEqual(expect.arrayContaining([{ subject: 'on the retired seed' }, { subject: 'on the retired P-256 key' }]));
    expect(await openSealedLocal(key)).toEqual([['contact-storage', 'on the retired seed too']]);
  });
});

describe('the vault lock excludes for real', () => {
  let locks: ReturnType<typeof installFakeLocks> | null = null;
  afterEach(() => {
    locks?.uninstall();
    locks = null;
    setVaultLockDeadlineForTests(null);
  });

  it('an upgrade and an opening from other tabs wait for a running PIN change, and then change nothing under the old key', async () => {
    locks = installFakeLocks();
    const oldRaw = await createVault(PIN);
    const oldKey = await importLockKey(oldRaw);
    await sealDraft({ subject: 'waiting' });
    const events: string[] = [];
    let others: Promise<unknown> | null = null;
    setVaultPauseForTests(async (step) => {
      if (step !== 'rotate' || others) return;
      others = Promise.all([
        upgradeVaultSealing(oldKey).then((result) => events.push(`upgrade ${result}`)),
        openSealedDrafts(oldKey).then(() => events.push('opened'), () => events.push('opening refused')),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      events.push('PIN change goes on');
    });
    const newRaw = await rotateVaultKey('another-pin', oldRaw);
    setVaultPauseForTests(null);
    await others;
    expect(events[0]).toBe('PIN change goes on');
    expect(events.slice(1).sort()).toEqual(['opening refused', 'upgrade unchanged']);
    expect(await openSealedDrafts(await importLockKey(newRaw))).toEqual([{ subject: 'waiting' }]);
  });
});

describe('another tab holding the vault lock and never letting go', () => {
  let locks: ReturnType<typeof installFakeLocks>;
  beforeEach(() => {
    locks = installFakeLocks();
    setVaultLockDeadlineForTests(50);
  });
  afterEach(() => {
    locks.uninstall();
    setVaultLockDeadlineForTests(null);
  });

  it('a PIN change, an enable, an enrolment and a removal give up with VaultBusyError and change nothing', async () => {
    const raw = await createVault(PIN);
    await sealLocal('contact-storage', 'Ada');
    const vault = await readVault();
    locks.holdForever('bulwark-app-lock-vault');
    await expect(rotateVaultKey('another-pin', raw)).rejects.toBeInstanceOf(VaultBusyError);
    await expect(addVaultHello(raw, new Uint8Array(32).fill(1), new Uint8Array(64).fill(2))).rejects.toBeInstanceOf(VaultBusyError);
    await expect(removeVaultPrf()).rejects.toBeInstanceOf(VaultBusyError);
    expect(await readVault()).toEqual(vault);
    expect((await xwingRows()).length).toBe(1);
  });

  it('enabling gives up with VaultBusyError and leaves no vault', async () => {
    locks.holdForever('bulwark-app-lock-vault');
    await expect(createVault(PIN)).rejects.toBeInstanceOf(VaultBusyError);
    expect(await readVault()).toBeNull();
  });

  it('opening rows and the upgrade give up with VaultBusyError, and the rows stay for later', async () => {
    const key = await importLockKey(await createVault(PIN));
    await sealDraft({ subject: 'waits' });
    locks.holdForever('bulwark-app-lock-vault');
    await expect(openSealedDrafts(key)).rejects.toBeInstanceOf(VaultBusyError);
    await expect(upgradeVaultSealing(key)).rejects.toBeInstanceOf(VaultBusyError);
    expect((await xwingRows()).length).toBe(1);
  });

  it('a lock still seals, without the lock', async () => {
    const key = await importLockKey(await createVault(PIN));
    locks.holdForever('bulwark-app-lock-vault');
    expect(await sealDraft({ subject: 'sealed anyway' })).toBe(true);
    locks.letGo('bulwark-app-lock-vault');
    expect(await openSealedDrafts(key)).toEqual([{ subject: 'sealed anyway' }]);
  });

  it('a sign-out or a disable still deletes both databases', async () => {
    await createVault(PIN);
    await sealDraft({ subject: 'x' });
    locks.holdForever('bulwark-app-lock-vault');
    await deleteVault();
    const left = await databaseNames();
    expect(left).not.toContain(VAULT_DB);
    expect(left).not.toContain(XWING_DB);
  });

  it('a wipe still clears every sealed row', async () => {
    await createVault(PIN);
    await sealDraft({ subject: 'x' });
    await before.sealDraft({ subject: 'p' });
    locks.holdForever('bulwark-app-lock-vault');
    await clearSealed();
    expect(await allRows()).toEqual([]);
  });
});

describe('a lock-time seal that crosses a wipe, a disable or a whole PIN change', () => {
  it('after a wipe nothing sealed remains, and the seal counts as done', async () => {
    const key = await importLockKey(await createVault(PIN));
    let wiped = false;
    setVaultPauseForTests(async (step) => {
      if (step !== 'seal-read' || wiped) return;
      wiped = true;
      await clearSealed();
    });
    expect(await sealLocal('notification-center', '["sealed across the wipe"]')).toBe(true);
    setVaultPauseForTests(null);
    expect(await allRows()).toEqual([]);
    expect(await openSealedLocal(key)).toEqual([]);
  });

  it('after a disable neither database is made again, and the seal says there was no vault', async () => {
    await createVault(PIN);
    let disabled = false;
    setVaultPauseForTests(async (step) => {
      if (step !== 'seal-read' || disabled) return;
      disabled = true;
      await deleteVault();
    });
    expect(await sealLocal('notification-center', '["sealed across the disable"]')).toBe(false);
    setVaultPauseForTests(null);
    await vi.waitFor(async () => {
      const left = await databaseNames();
      expect(left).not.toContain(VAULT_DB);
      expect(left).not.toContain(XWING_DB);
    });
  });

  it('with no vault at all, sealing makes no database', async () => {
    expect(await sealDraft({ subject: 'nobody to seal for' })).toBe(false);
    const left = await databaseNames();
    expect(left).not.toContain(VAULT_DB);
    expect(left).not.toContain(XWING_DB);
  });

  it('a seal whose key check fails takes its stale row off: one row stays, under the new keys', async () => {
    const oldRaw = await createVault(PIN);
    let newRaw: Uint8Array | null = null;
    setVaultPauseForTests(async (step) => {
      if (step !== 'seal-read' || newRaw) return;
      newRaw = await rotateVaultKey('another-pin', oldRaw);
    });
    expect(await sealDraft({ subject: 'once' })).toBe(true);
    setVaultPauseForTests(null);
    expect(await allRows()).toHaveLength(1);
    expect(await openSealedDrafts(await importLockKey(newRaw!))).toEqual([{ subject: 'once' }]);
  });

  it('a draft whose seal crossed a whole PIN change comes back once', async () => {
    const oldRaw = await createVault(PIN);
    let newRaw: Uint8Array | null = null;
    setVaultPauseForTests(async (step) => {
      if (step !== 'seal' || newRaw) return;
      // The row is in; the PIN change moves it, and the seal then sees new keys and seals again.
      newRaw = await rotateVaultKey('another-pin', oldRaw);
    });
    expect(await sealDraft({ subject: 'once, not twice' })).toBe(true);
    setVaultPauseForTests(null);
    const rows = await allRows();
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.nonce)).size).toBe(1);
    expect(await openSealedDrafts(await importLockKey(newRaw!))).toEqual([{ subject: 'once, not twice' }]);
    expect(await allRows()).toEqual([]);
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
    const publicKey = unb64((await readVault())!.sealingV2!.publicKey);
    const now = Date.now();
    // Two copies, as a stop between adding the new one and deleting the old leaves them; the newer first.
    await putRow(XWING_DB, 'rows', { sealed: await pqc.sealJson(publicKey, PURPOSE, 'newer') as never, local: 'contact-storage', at: now });
    await putRow(XWING_DB, 'rows', { sealed: await pqc.sealJson(publicKey, PURPOSE, 'older') as never, local: 'contact-storage', at: now - 500 });
    const restored = new Map<string, string>();
    await openSealedLocal(key, (entries) => {
      for (const [name, value] of entries) restored.set(name, value);
    });
    expect(restored.get('contact-storage')).toBe('newer');
  });
});

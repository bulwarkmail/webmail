/**
 * What app lock keeps on disk: the lock key wrapped under the PIN and the other ways in, the count
 * of wrong PINs, the sealing keys, and what a locking window sealed on its way to the lock screen.
 *
 * The count is written before a PIN is checked, so reloading during the check or after a wrong one
 * gains nothing. This slows guessing through the app. Someone with the disk can skip it, and then
 * only the PIN's length and PBKDF2 stand in the way, which is why a PIN has a minimum length,
 * letters are allowed and the obvious ones are refused.
 *
 * In the desktop app the PIN's wrap goes through main's safeStorage as well, and the key under the
 * PIN takes a secret only main has, one counted trip per guess. So neither a copy of the disk
 * without this user's OS login nor script in this page's storage can guess at it elsewhere. A
 * browser has nothing like that, and the settings page says so. A shell whose storage only
 * obfuscates (Linux with no secret service) says no, and the wrap stays as it is, which settings
 * say too. Main refusing is another thing: that stops the setup rather than go on without.
 *
 * ## The design
 *
 * Storage. `bulwark-app-lock` holds the record (`records`: the vault and the attempt count) and the
 * P-256 rows (`sealed`); `bulwark-app-lock-xwing` holds the X-Wing rows. The record's `sealing`
 * wrap, under the lock key, is the P-256 private JWK with the X-Wing seed as an extra member
 * (`bxw`); `sealingV2` is the X-Wing public key, `sealing.publicKey` the P-256 one.
 *
 * States. Off (no record). On and locked: only public keys are usable, so a tab can seal but not
 * open. On and unlocked: the tab holding the lock key can open rows, change the PIN, enrol ways in.
 * The vault itself has one shape for this build: a P-256 pair, an X-Wing seed whose public key is
 * `sealingV2`, `xwingExpected`. A vault an older build made lacks the X-Wing part until an unlock
 * with the code adds it; one an earlier beta build wrote may carry retired keys (`bret`),
 * which the first unlock with the code moves away from (upgradeVaultSealing).
 *
 * Who changes what. Every change to the record and both row stores runs under one Web Lock
 * (vault-lock.ts), so this build's tabs take turns: enable, lock-time sealing, opening rows, PIN
 * change, upgrade, enrolments, removals, disable, wipe. Sealing at a lock is the one exception that
 * doesn't wait for it: with another tab holding it, it goes on without (see "Sealing while
 * locking"), because waiting would leave the values readable. Every write of the record is also a
 * compare-and-write in one IndexedDB transaction, which is what guards against the previous
 * release: it takes no lock and writes back whole records it read earlier. The browser lets go of
 * the lock when the tab holding it closes or crashes. Without Web Locks only this tab's own
 * changes take turns, and the compare-and-write is all that orders tabs.
 *
 * The X-Wing code (sealing-code.ts) is never waited for under the lock. A lock of a running page
 * seals with P-256 when it is missing; the lock at a start waits up to two seconds for it; a PIN
 * change waits up to ten and is refused without it (SealingCodeMissingError), since it has to make
 * new X-Wing keys and seal the waiting rows to them.
 *
 * Unlocking is the controller's: after every await it checks that the tab is still in the unlock it
 * began, with the same lock key, and stops otherwise (controller.ts, stillOpenWith). Opening rows
 * hands values over only while that holds; a refused hand-over deletes nothing.
 *
 * What the previous release does with this build's vault. It reads `sealing` alone: imports the
 * JWK (WebCrypto ignores `bxw`), seals and opens P-256 rows, rewraps the whole `sealing` blob at a
 * PIN change without reading it (the seed survives), never opens the X-Wing database, and deletes
 * the P-256 rows it fails to open. It doesn't take the lock: a tab of it that writes the record
 * back after this build changed the PIN undoes that change, which nothing on this side can stop.
 *
 * Invariants.
 * - Nothing is sealed to a key nobody can open: a row is sealed to the public keys of the record it
 *   was sealed against, and a seal that finds the keys changed afterwards seals again and drops the
 *   stale row.
 * - A row is deleted only after its value was handed over (opening) or sealed again to the current
 *   keys (PIN change, upgrade), or when it fails to open under every key the vault holds. A row of
 *   an unknown format is never deleted by opening.
 * - A PIN change is all or nothing: waiting rows are sealed to the new keys first, then the record
 *   is written, then the originals go. A stop at any point leaves every value readable, by this
 *   build and by the previous one; the new rows of a refused change are deleted again.
 */

import { VAULT_DB } from './state';
import { getDesktopBridge } from '@/lib/desktop/bridge';
import { shellControls, shellHasWrap, shellUnwrapCall, shellWrapCall } from './shell';
import { importLegacyPrivateKey, isLegacySealedAnswer, openLegacySealed, sealLegacy, type SealedAnswer } from '@/lib/popout/sealed';
import { ALG_XWING, isKnownSealFormat, type SealedBox } from '@/lib/pqc/ids';
import { preloadSealing, sealingNow, waitForSealing, type Pqc } from './sealing-code';
import { isVaultBusy, withVaultLock, withVaultLockIfFree } from './vault-lock';
import { bitsFromPin, keyFromHello, keyFromPin, keyFromPinStep, keyFromPrf, mainProof, ObviousPinError, open, PBKDF2_ITERATIONS, pinIsObvious, randomBytes, seal, type WrappedBytes } from './crypto';
import { base64ToBytes, bytesToBase64 } from '@/lib/base64url';
import { promisify, transactionDone, withDb, deleteDatabase } from '@/lib/idb';
import { toHex } from '@/lib/hex';

export { VAULT_DB };
const DB_VERSION = 1;
const RECORDS = 'records';
const SEALED = 'sealed';
/**
 * X-Wing rows live in a database of their own. A build from before X-Wing opens this vault's
 * database at version 1 and deletes every row of `sealed` it tries to open, so it must never meet
 * an X-Wing row there; it never opens this database. Its wipe deletes this one with every database
 * it doesn't know, which is what a wipe should do.
 */
export const XWING_DB = `${VAULT_DB}-xwing`;
const XWING_ROWS = 'rows';
const VAULT_ID = 'vault';
const ATTEMPTS_ID = 'attempts';

export interface PinWrap extends WrappedBytes {
  salt: Uint8Array;
  iterations: number;
  /** `data` is wrapped once more by the desktop app's main process. */
  shell?: true;
  /** The key takes main's secret as well: each guess is a trip through main. */
  pepper?: true;
}

export interface PrfWrap extends WrappedBytes {
  credentialId: Uint8Array;
  /** What the authenticator's PRF is asked about. */
  salt: Uint8Array;
}

/** Windows Hello's way in: under a key from the key credential's signature over main's challenge. */
export interface HelloWrap extends WrappedBytes {
  /** What main's challenge takes from here. New with every wrap. */
  salt: Uint8Array;
  /** `data` is wrapped once more by the desktop app's main process, as the PIN's is. */
  shell?: true;
}

export interface VaultRecord {
  id: typeof VAULT_ID;
  pin: PinWrap;
  prf?: PrfWrap;
  hello?: HelloWrap;
  /** The P-256 public key, and the sealing secrets (SealingSecrets) under the lock key. Every vault has it. */
  sealing?: LegacySealing;
  /** The X-Wing public key, for sealing in tabs with no key. Its seed is in `sealing`. */
  sealingV2?: XWingPublicKey;
  /** Written by this build: a lock without an X-Wing key here fell back for want of the code. */
  xwingExpected?: true;
  /** A lock that sealed with P-256 when X-Wing was meant to be used. The next unlock may say so. */
  classicalSeal?: ClassicalSeal;
  /** New at every wipe: a lock-time seal that read the vault before a wipe drops its row after it. */
  wipe?: string;
  /**
   * The lock key before a changed PIN, under the new one, until every store key has moved over.
   * Gone again in the same breath, unless the app stopped right then.
   */
  previous?: WrappedBytes;
}

/** ECDH P-256: the public JWK, and the sealing secrets under the lock key. */
export interface LegacySealing {
  publicKey: JsonWebKey;
  privateKey: WrappedBytes;
}

export interface XWingPublicKey {
  alg: typeof ALG_XWING;
  /** The 1216-byte public key, base64. */
  publicKey: string;
}

/**
 * Why a lock sealed with P-256. `no-key`: a vault an older build made, before its first unlock on
 * this build: every user's first lock after the upgrade does this, so nobody is told.
 * `code-missing`: the X-Wing code wasn't loaded in time: the user is told, since that is what the
 * notice says. `store-failed`: the X-Wing database refused the row: not what the notice says, so
 * it is kept for the record only.
 */
export interface ClassicalSeal {
  at: number;
  reason: 'no-key' | 'code-missing' | 'store-failed';
}

/**
 * What `sealing.privateKey` holds: the P-256 private JWK with the X-Wing seed as an extra member.
 * WebCrypto's JWK import ignores members it doesn't know (checked in Chromium, Firefox, WebKit,
 * Node 22 and Node 26), so an older build imports the P-256 key from these same bytes, and its PIN
 * change rewraps them whole, seed included. `bret` (keys a PIN change retired) is what an earlier
 * beta build wrote; this build only reads it, once, to move rows away from those keys.
 */
interface SealingSecrets extends JsonWebKey {
  bxw?: string;
  bret?: Array<{ jwk?: JsonWebKey; bxw?: string }>;
}

const SEAL_PURPOSE = 'bulwark-app-lock-seal-v2';

/** Which wrap something is in: changes whenever it is wrapped again, which every PIN change does. */
function wrapTag(wrapped: WrappedBytes | undefined): string {
  return wrapped ? toHex(wrapped.iv) : '';
}

/** Which public keys a vault seals to: changes when a PIN change or an upgrade makes new keys. */
function keysTag(vault: VaultRecord | null): string {
  return JSON.stringify([vault?.sealing?.publicKey?.x ?? null, vault?.sealing?.publicKey?.y ?? null, vault?.sealingV2?.publicKey ?? null]);
}

function importAes(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw.slice().buffer as ArrayBuffer, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export interface AttemptsRecord {
  id: typeof ATTEMPTS_ID;
  failures: number;
  blockedUntil: number;
}

function openDb(): Promise<IDBDatabase> {
  const request = indexedDB.open(VAULT_DB, DB_VERSION);
  request.onupgradeneeded = () => {
    const db = request.result;
    if (!db.objectStoreNames.contains(RECORDS)) db.createObjectStore(RECORDS, { keyPath: 'id' });
    if (!db.objectStoreNames.contains(SEALED)) db.createObjectStore(SEALED, { keyPath: 'id', autoIncrement: true });
  };
  return promisify(request);
}

async function readRecord<T>(id: string): Promise<T | null> {
  return withDb(openDb, async (db) => (await promisify(db.transaction(RECORDS, 'readonly').objectStore(RECORDS).get(id)) as T | undefined) ?? null);
}

/**
 * Every change to the vault record: reads it and writes it in one transaction, from what is there
 * now. `change` returns null to leave it, which is how a change refuses when the record moved on
 * since its caller read it. True when written.
 */
async function updateVault(change: (vault: VaultRecord) => VaultRecord | null): Promise<boolean> {
  return withDb(openDb, async (db) => {
    const tx = db.transaction(RECORDS, 'readwrite');
    const store = tx.objectStore(RECORDS);
    let written = false;
    const request = store.get(VAULT_ID);
    request.onsuccess = () => {
      const current = request.result as VaultRecord | undefined;
      const next = current ? change(current) : null;
      if (next) {
        store.put(next);
        written = true;
      }
    };
    await transactionDone(tx);
    return written;
  });
}

/** Lets a test run code in the window between reading the vault and writing it back. */
type PauseStep = 'open-deliver' | 'reseal-row' | 'rotate' | 'rotate-before-deletes' | 'rotate-written' | 'upgrade' | 'enrol' | 'seal-read' | 'seal';
let pauseForTests: ((step: PauseStep) => Promise<void>) | null = null;

export function setVaultPauseForTests(pause: typeof pauseForTests): void {
  pauseForTests = pause;
}

export function readVault(): Promise<VaultRecord | null> {
  return readRecord<VaultRecord>(VAULT_ID);
}

/** Without creating the database by looking. A vault means the lock is on, whatever else says. */
export async function vaultExists(): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false;
  try {
    if (typeof indexedDB.databases === 'function' && !(await indexedDB.databases()).some((db) => db.name === VAULT_DB)) return false;
    return (await readVault()) !== null;
  } catch {
    return false;
  }
}

/** A vault holds the lock key the store's keys depend on: a new one would lock them out for good. */
export class VaultExistsError extends Error {
  constructor() {
    super('There is a vault already');
    this.name = 'VaultExistsError';
  }
}

/** Main didn't open the PIN's wrap: another user, or a copied profile. Says nothing about the PIN. */
export class VaultShellError extends Error {
  constructor() {
    super('The desktop app could not open the PIN record');
    this.name = 'VaultShellError';
  }
}

/** The vault moved on since the caller read it (a PIN change elsewhere): nothing was written. */
export class VaultChangedError extends Error {
  constructor() {
    super('The app lock record changed meanwhile');
    this.name = 'VaultChangedError';
  }
}

/** A PIN change needs the X-Wing code to make the new keys, and it didn't load. Nothing changed. */
export class SealingCodeMissingError extends Error {
  constructor() {
    super('The code that protects locked data could not be loaded');
    this.name = 'SealingCodeMissingError';
  }
}

async function hasShell(): Promise<boolean> {
  return shellHasWrap().catch(() => {
    throw new VaultShellError();
  });
}

/** With no key store on this computer it stays as it is. A store that's there and says no stops here. */
async function throughShell(data: Uint8Array): Promise<{ data: Uint8Array; shell?: true }> {
  if (!(await hasShell())) return { data };
  const wrapped = await shellWrapCall()?.(data).catch(() => null);
  if (!wrapped) throw new VaultShellError();
  return { data: wrapped, shell: true };
}

/** One guess at the PIN through main, which counts it. */
async function keyThroughMain(pin: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const answer = await shellControls()?.pinStep?.(await bitsFromPin(pin, salt, iterations)).catch(() => null);
  if (answer?.ok) return keyFromPinStep(answer.bytes);
  if (answer?.blockedUntil) throw new PinBlockedError(answer.blockedUntil);
  throw new VaultShellError();
}

async function outOfShell(pin: { data: Uint8Array; shell?: true }): Promise<Uint8Array> {
  if (!pin.shell) return pin.data;
  const data = await shellUnwrapCall()?.(pin.data).catch(() => null);
  if (!data) throw new VaultShellError();
  return data;
}

async function pinWrapOf(pin: string, raw: Uint8Array): Promise<PinWrap> {
  const salt = randomBytes(32);
  const pepper = Boolean(shellControls()?.pinStep) && await hasShell();
  const key = pepper ? await keyThroughMain(pin, salt, PBKDF2_ITERATIONS) : await keyFromPin(pin, salt, PBKDF2_ITERATIONS);
  const sealed = await seal(key, raw);
  return { salt, iterations: PBKDF2_ITERATIONS, iv: sealed.iv, ...(await throughShell(sealed.data)), ...(pepper ? { pepper: true as const } : {}) };
}

// ---- The sealing keys ----

async function newP256Pair(): Promise<{ publicKey: JsonWebKey; privateJwk: JsonWebKey }> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
  return { publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey), privateJwk: await crypto.subtle.exportKey('jwk', pair.privateKey) };
}

/** The P-256 private JWK alone, without the members this build adds. */
function bareJwk(secrets: SealingSecrets): JsonWebKey {
  const { bxw: _seed, bret: _retired, ...jwk } = secrets;
  return jwk;
}

async function wrapSecrets(lockKey: CryptoKey, secrets: SealingSecrets): Promise<WrappedBytes> {
  const plain = new TextEncoder().encode(JSON.stringify(secrets));
  try {
    return await seal(lockKey, plain);
  } finally {
    plain.fill(0);
  }
}

/** Throws when this lock key isn't the one the vault's keys are under. */
async function unwrapSecrets(lockKey: CryptoKey, sealing: LegacySealing): Promise<SealingSecrets> {
  const plain = await open(lockKey, sealing.privateKey);
  try {
    return JSON.parse(new TextDecoder().decode(plain)) as SealingSecrets;
  } finally {
    plain.fill(0);
  }
}

/** A new X-Wing seed and its public key. */
async function newXWing(pqc: Pqc): Promise<{ bxw: string; publicKey: string }> {
  const { publicKey, seed } = await pqc.generateSealingKey();
  try {
    return { bxw: bytesToBase64(seed), publicKey: bytesToBase64(publicKey) };
  } finally {
    seed.fill(0);
  }
}

/** The private keys a row may be sealed to, each with the public key it belongs to. A key that doesn't decode is left out. */
interface RowKeys {
  p256: Array<{ key: CryptoKey; current: boolean }>;
  xwing: Array<{ recipient: Awaited<ReturnType<Pqc['recipientFromSeed']>>; current: boolean }>;
}

async function rowKeys(secrets: SealingSecrets, pqc: Pqc | null): Promise<RowKeys> {
  const retired = secrets.bret ?? [];
  const jwks = [{ jwk: bareJwk(secrets), current: true }, ...retired.flatMap((entry) => (entry.jwk ? [{ jwk: entry.jwk, current: false }] : []))];
  const p256 = (await Promise.all(jwks.map(async ({ jwk, current }) => ({ key: await importLegacyPrivateKey(jwk).catch(() => null), current }))))
    .filter((entry): entry is { key: CryptoKey; current: boolean } => entry.key !== null);
  const seeds = [{ bxw: secrets.bxw, current: true }, ...retired.map((entry) => ({ bxw: entry.bxw, current: false }))]
    .filter((entry): entry is { bxw: string; current: boolean } => typeof entry.bxw === 'string');
  const xwing = pqc ? (await Promise.all(seeds.map(async ({ bxw, current }) => {
    try {
      const seed = base64ToBytes(bxw);
      try {
        return { recipient: await pqc.recipientFromSeed(seed), current };
      } finally {
        seed.fill(0);
      }
    } catch {
      return null;
    }
  }))).filter((entry): entry is RowKeys['xwing'][number] => entry !== null) : [];
  return { p256, xwing };
}

/** A new lock key under this PIN. The caller holds the bytes only long enough to use them. */
export async function createVault(pin: string): Promise<Uint8Array> {
  if (pinIsObvious(pin)) throw new ObviousPinError();
  if (await vaultExists()) throw new VaultExistsError();
  const raw = randomBytes(32);
  const lockKey = await importAes(raw);
  const p256 = await newP256Pair();
  // No waiting for the X-Wing code: without it here, the key is made once it has loaded.
  const pqc = sealingNow();
  const xwing = pqc ? await newXWing(pqc) : null;
  const record: VaultRecord = {
    id: VAULT_ID,
    pin: await pinWrapOf(pin, raw),
    sealing: { publicKey: p256.publicKey, privateKey: await wrapSecrets(lockKey, { ...p256.privateJwk, ...(xwing ? { bxw: xwing.bxw } : {}) }) },
    ...(xwing ? { sealingV2: { alg: ALG_XWING, publicKey: xwing.publicKey } } : {}),
    xwingExpected: true,
  };
  const created = await withVaultLock(async () => {
    // Another window enabled the lock meanwhile: its rows stay.
    if (await readVault()) return false;
    // Rows an older build's sign-out left behind, sealed to a key that's gone.
    await clearXWingRows();
    return withDb(openDb, async (db) => {
      const tx = db.transaction(RECORDS, 'readwrite');
      let added = false;
      // add, not put: a vault another window made meanwhile stays.
      const request = tx.objectStore(RECORDS).add(record);
      request.onsuccess = () => {
        added = true;
      };
      request.onerror = (event) => event.preventDefault();
      await transactionDone(tx).catch(() => undefined);
      return added;
    });
  });
  if (!created) throw new VaultExistsError();
  await resetAttempts();
  return raw;
}

/** Wrong PINs that cost nothing. A typo or two shouldn't make anyone wait. */
export const FREE_FAILURES = 4;
const FIRST_WAIT_MS = 30_000;
/** A long wait, and no wipe: forgetting a PIN must not be the way mail gets deleted. */
export const LONGEST_WAIT_MS = 60 * 60_000;

/** How long after this many wrong tries the next is allowed. */
export function waitAfter(failures: number): number {
  if (failures <= FREE_FAILURES) return 0;
  return Math.min(FIRST_WAIT_MS * 2 ** (failures - FREE_FAILURES - 1), LONGEST_WAIT_MS);
}

export class PinBlockedError extends Error {
  constructor(readonly until: number) {
    super('Too many wrong PINs');
    this.name = 'PinBlockedError';
  }
}

export class WrongPinError extends Error {
  constructor() {
    super('Wrong PIN');
    this.name = 'WrongPinError';
  }
}

/**
 * Until when this record refuses the next try, 0 when it doesn't. No wait is longer than the one
 * its count gives: a stored end further off comes from a clock that was ahead. The shorter end is
 * stored, or it would start again each time someone asks. The desktop app's main process goes by
 * the same rule (its app-lock-gate.ts).
 */
function dueUntil(store: IDBObjectStore, attempts: AttemptsRecord, now: number): number {
  const latest = now + waitAfter(attempts.failures);
  const blockedUntil = Math.min(attempts.blockedUntil, latest);
  if (blockedUntil < attempts.blockedUntil) store.put({ ...attempts, blockedUntil } satisfies AttemptsRecord);
  return blockedUntil > now ? blockedUntil : 0;
}

export async function pinBlockedUntil(now = Date.now()): Promise<number> {
  const stored = await readRecord<AttemptsRecord>(ATTEMPTS_ID);
  if (!stored || stored.blockedUntil <= now) return 0;
  return withDb(openDb, async (db) => {
    const tx = db.transaction(RECORDS, 'readwrite');
    const store = tx.objectStore(RECORDS);
    let blocked = 0;
    const request = store.get(ATTEMPTS_ID);
    request.onsuccess = () => {
      const attempts = request.result as AttemptsRecord | undefined;
      if (attempts) blocked = dueUntil(store, attempts, now);
    };
    await transactionDone(tx);
    return blocked;
  });
}

async function resetAttempts(): Promise<void> {
  await withDb(openDb, async (db) => {
    const tx = db.transaction(RECORDS, 'readwrite');
    tx.objectStore(RECORDS).put({ id: ATTEMPTS_ID, failures: 0, blockedUntil: 0 } satisfies AttemptsRecord);
    await transactionDone(tx);
  });
}

/**
 * One try, counted before it is checked: read and written in one transaction, so two lock
 * screens guessing at once each count. Throws while a wait is due.
 */
async function countAttempt(now: number): Promise<void> {
  const blockedUntil = await withDb(openDb, async (db) => {
    const tx = db.transaction(RECORDS, 'readwrite');
    const store = tx.objectStore(RECORDS);
    let blocked = 0;
    const request = store.get(ATTEMPTS_ID);
    request.onsuccess = () => {
      const attempts = (request.result as AttemptsRecord | undefined) ?? { id: ATTEMPTS_ID, failures: 0, blockedUntil: 0 };
      blocked = dueUntil(store, attempts, now);
      if (blocked) return;
      const failures = attempts.failures + 1;
      store.put({ id: ATTEMPTS_ID, failures, blockedUntil: now + waitAfter(failures) } satisfies AttemptsRecord);
    };
    await transactionDone(tx);
    return blocked;
  });
  if (blockedUntil) throw new PinBlockedError(blockedUntil);
}

/** The lock key's bytes for the right PIN. Counts first, checks after. */
export async function openVaultWithPin(pin: string, now = Date.now()): Promise<Uint8Array> {
  const vault = await readVault();
  if (!vault) throw new WrongPinError();
  const blocked = await pinBlockedUntil(now);
  if (blocked) throw new PinBlockedError(blocked);
  // Before the count: main saying no costs nobody a try. With main's secret it counts there too.
  const data = await outOfShell(vault.pin);
  const fromMain = vault.pin.pepper ? await keyThroughMain(pin, vault.pin.salt, vault.pin.iterations) : null;
  await countAttempt(now);
  let raw: Uint8Array;
  try {
    const key = fromMain ?? await keyFromPin(pin, vault.pin.salt, vault.pin.iterations);
    raw = await open(key, { iv: vault.pin.iv, data });
  } catch {
    throw new WrongPinError();
  }
  await resetAttempts();
  await peppered(vault, pin, raw);
  return raw;
}

/** Main clears its count on the proof, and a record from before gets its secret now. */
async function peppered(vault: VaultRecord, pin: string, raw: Uint8Array): Promise<void> {
  if (!shellControls()?.pinStep) return;
  if (!vault.pin.pepper) {
    try {
      const wrap = await pinWrapOf(pin, raw);
      // Only over the PIN wrap that opened: a PIN changed meanwhile stays changed.
      await withVaultLock(() => updateVault((current) => (wrapTag(current.pin) === wrapTag(vault.pin) ? { ...current, pin: wrap } : null)));
    } catch {
      // Tried again at the next right PIN.
    }
  }
  await getDesktopBridge()?.appLock?.prove(await mainProof(raw)).catch(() => false);
}

/** How long a PIN change waits for the X-Wing code before it is refused (SealingCodeMissingError). */
export const PIN_CHANGE_CODE_WAIT_MS = 10_000;
const ROTATE_ATTEMPTS = 3;

/**
 * A new PIN takes a new lock key. The record under the old PIN can stay in the browser's own files
 * long after it was overwritten, and with the same key under it the old PIN would go on opening
 * everything. For the same reason the sealing keys are new too: an old copy of the record and the
 * old PIN open nothing sealed after the change. Rows waiting to be opened are sealed to the new
 * keys inside the change (see "Invariants" at the top), so no old key has to be kept. Without the
 * X-Wing code the change is refused (SealingCodeMissingError) rather than done halfway. A passkey's
 * wrap is under the old key and only its authenticator could make a new one, so it goes. So does
 * Windows Hello's: the caller asks Hello for a new one. The old key waits under the new one for the
 * store keys to move over.
 */
export async function rotateVaultKey(newPin: string, oldRaw: Uint8Array, newRaw: Uint8Array = randomBytes(32)): Promise<Uint8Array> {
  if (pinIsObvious(newPin)) throw new ObviousPinError();
  if (!(await readVault())) throw new WrongPinError();
  const pqc = await waitForSealing(PIN_CHANGE_CODE_WAIT_MS);
  if (!pqc) throw new SealingCodeMissingError();
  const oldKey = await importAes(oldRaw);
  const newKey = await importAes(newRaw);
  // Before the lock: with main's secret it is a counted trip through main.
  const pin = await pinWrapOf(newPin, newRaw);
  const previous = await seal(newKey, oldRaw);
  return withVaultLock(async () => {
    for (let attempt = 0; attempt < ROTATE_ATTEMPTS; attempt += 1) {
      const vault = await readVault();
      if (!vault?.sealing) throw new WrongPinError();
      // A wrap that doesn't open under the old lock key means another PIN change won.
      const old = await unwrapSecrets(oldKey, vault.sealing).catch(() => {
        throw new VaultChangedError();
      });
      const p256 = await newP256Pair();
      const xwing = await newXWing(pqc);
      const sealing = { publicKey: p256.publicKey, privateKey: await wrapSecrets(newKey, { ...p256.privateJwk, bxw: xwing.bxw }) };
      const oldKeys = await rowKeys(old, pqc);
      const to = { p256: p256.publicKey, xwing: xwing.publicKey };
      const everything = { p256: () => true, xwing: () => true };
      const moved = await resealRows(oldKeys, to, pqc, everything);
      await pauseForTests?.('rotate');
      const written = await updateVault((current) => {
        // Another window changed the keys since the read: start over from what it wrote.
        if (wrapTag(current.sealing?.privateKey) !== wrapTag(vault.sealing!.privateKey)) return null;
        const { prf: _gone, hello: _helloGone, sealingV2: _v2, classicalSeal: _seen, ...rest } = current;
        return { ...rest, pin, sealing, sealingV2: { alg: ALG_XWING, publicKey: xwing.publicKey }, xwingExpected: true, previous };
      });
      if (!written) {
        await deleteMoved(moved.added);
        continue;
      }
      await pauseForTests?.('rotate-before-deletes');
      await deleteMoved(moved.originals);
      // A lock in another tab seals without waiting for the vault lock. A row it added after the
      // scan above, and checked against the keys before the write, is under the old keys: moved now.
      // One checked after the write saw the new keys and sealed again by itself.
      await pauseForTests?.('rotate-written');
      await deleteMoved((await resealRows(oldKeys, to, pqc, everything)).originals);
      return newRaw;
    }
    throw new VaultChangedError();
  });
}

interface Moved {
  added: { legacy: number[]; xwing: number[] };
  originals: { legacy: number[]; xwing: number[] };
}

async function deleteMoved(rows: Moved['added']): Promise<void> {
  await deleteRows('legacy', rows.legacy).catch(() => {});
  await deleteRows('xwing', rows.xwing).catch(() => {});
}

/**
 * Seals every known row that `keys` open, and that `move` says should move (by the kind of row and
 * whether the key that opened it is a current one), to the public keys
 * `to`: P-256 rows stay P-256 (an older build reads them), X-Wing rows stay X-Wing. Adds the new
 * rows and returns them with the originals, which the caller deletes once its record is written.
 * A new row carries its original's stamp and stays next to it until then (addRow's `keepEqual`):
 * a stop before the write leaves the original for the old keys. A row no key opens stays where it
 * is: the next opening decides about it.
 */
async function resealRows(keys: RowKeys, to: { p256: JsonWebKey; xwing: string }, pqc: Pqc, move: { p256: (current: boolean) => boolean; xwing: (current: boolean) => boolean }): Promise<Moved> {
  const moved: Moved = { added: { legacy: [], xwing: [] }, originals: { legacy: [], xwing: [] } };
  for (const row of (await rowsIn('legacy')).filter((r) => isLegacySealedAnswer(r.sealed))) {
    for (const { key, current } of keys.p256) {
      let value: unknown;
      try {
        value = await openLegacySealed(key, row.sealed);
      } catch {
        continue;
      }
      if (move.p256(current)) {
        moved.added.legacy.push(await addRow('legacy', { ...rowMeta(row), sealed: await sealLegacy(to.p256, value) }, { keepEqual: true }));
        moved.originals.legacy.push(row.id!);
        await pauseForTests?.('reseal-row');
      }
      break;
    }
  }
  const xwingKey = base64ToBytes(to.xwing);
  for (const row of (await rowsIn('xwing')).filter((r) => isKnownSealFormat(r.sealed))) {
    for (const { recipient, current } of keys.xwing) {
      let value: unknown;
      try {
        value = await pqc.openJson(recipient, row.sealed as SealedBox, SEAL_PURPOSE);
      } catch {
        continue;
      }
      if (move.xwing(current)) {
        moved.added.xwing.push(await addRow('xwing', { ...rowMeta(row), sealed: await pqc.sealJson(xwingKey, SEAL_PURPOSE, value) }, { keepEqual: true }));
        moved.originals.xwing.push(row.id!);
        await pauseForTests?.('reseal-row');
      }
      break;
    }
  }
  return moved;
}

function rowMeta(row: SealedRow): Omit<SealedRow, 'id' | 'sealed'> {
  return { ...(row.local ? { local: row.local } : {}), at: row.at ?? 0, ...(row.nonce ? { nonce: row.nonce } : {}) };
}

/** The lock key from before a changed PIN, if the store keys haven't all moved over. `tag` names that wrap. */
export async function openVaultPrevious(lockKey: CryptoKey): Promise<{ raw: Uint8Array; tag: string } | null> {
  const vault = await readVault();
  return vault?.previous ? { raw: await open(lockKey, vault.previous), tag: wrapTag(vault.previous) } : null;
}

/** Only the previous key that was moved from: one a newer PIN change left there stays. */
export async function clearVaultPrevious(tag: string): Promise<void> {
  await withVaultLock(() => updateVault((current) => {
    if (!current.previous || wrapTag(current.previous) !== tag) return null;
    const { previous: _done, ...rest } = current;
    return rest;
  }));
}

/**
 * A way in wraps the lock key whose bytes the caller holds. It's written only while that is the
 * vault's lock key: after a PIN change elsewhere the write is refused.
 */
async function addWayIn(raw: Uint8Array, change: (current: VaultRecord) => VaultRecord): Promise<void> {
  await withVaultLock(async () => {
    const vault = await readVault();
    if (!vault?.sealing) throw new Error('The app lock is not set up');
    await unwrapSecrets(await importAes(raw), vault.sealing).catch(() => {
      throw new VaultChangedError();
    });
    await pauseForTests?.('enrol');
    const written = await updateVault((current) => (wrapTag(current.sealing?.privateKey) === wrapTag(vault.sealing!.privateKey) ? change(current) : null));
    if (!written) throw new VaultChangedError();
  });
}

/** The passkey's way in. `prfOutput` is what the authenticator gave for `salt`. */
export async function addVaultPrf(raw: Uint8Array, credentialId: Uint8Array, salt: Uint8Array, prfOutput: ArrayBuffer | Uint8Array): Promise<void> {
  const prf = { credentialId, salt, ...(await seal(await keyFromPrf(prfOutput), raw)) };
  await addWayIn(raw, (current) => ({ ...current, prf }));
}

export async function removeVaultPrf(): Promise<void> {
  await withVaultLock(() => updateVault((current) => {
    if (!current.prf) return null;
    const { prf: _gone, ...rest } = current;
    return rest;
  }));
}

export async function openVaultWithPrf(prfOutput: ArrayBuffer | Uint8Array): Promise<Uint8Array> {
  const vault = await readVault();
  if (!vault?.prf) throw new WrongPinError();
  return open(await keyFromPrf(prfOutput), vault.prf);
}

/**
 * Windows Hello's way in. `signature` is what the key credential gave for main's challenge with
 * this salt. The lock key goes under a key from it, and through main's safeStorage as the PIN's does.
 */
export async function addVaultHello(raw: Uint8Array, salt: Uint8Array, signature: Uint8Array): Promise<void> {
  const sealed = await seal(await keyFromHello(signature, salt), raw);
  const hello = { salt, iv: sealed.iv, ...(await throughShell(sealed.data)) };
  await addWayIn(raw, (current) => ({ ...current, hello }));
}

export async function removeVaultHello(): Promise<void> {
  await withVaultLock(() => updateVault((current) => {
    if (!current.hello) return null;
    const { hello: _gone, ...rest } = current;
    return rest;
  }));
}

/** Throws when the signature isn't the one the wrap was made with. Costs no PIN try. */
export async function openVaultWithHello(signature: Uint8Array): Promise<Uint8Array> {
  const vault = await readVault();
  if (!vault?.hello) throw new WrongPinError();
  const data = await outOfShell(vault.hello);
  return open(await keyFromHello(signature, vault.hello.salt), { iv: vault.hello.iv, data });
}

/** Deleted at sign-out and when the lock goes off. The store's keys can't depend on it then. */
export async function deleteVault(): Promise<void> {
  const remove = async () => {
    await Promise.all([deleteDatabase(VAULT_DB), deleteDatabase(XWING_DB)]);
  };
  // A sign-out and a disable always get through: a tab stuck holding the lock only delays them.
  // A delete is safe without the lock; a seal that crosses it finds no vault and cleans up.
  await withVaultLock(remove).catch(async (error: unknown) => {
    if (!isVaultBusy(error)) throw error;
    await remove();
  });
}

/**
 * With the lock key and the X-Wing code here (the controller calls it at an unlock, and again once
 * the code has loaded): brings the vault to this build's shape. A vault an older build made gets
 * its X-Wing seed, inside the P-256 wrap, and its public key; one whose public key doesn't belong
 * to its seed gets a new pair; one an earlier beta build wrote loses its retired keys. Rows
 * sealed to a key that goes are sealed again to the kept keys first, and their originals deleted
 * after the record is written. A lock key that doesn't open the wrap is an old one (the PIN changed
 * meanwhile) and changes nothing; the write is refused when the wrap changed since the read.
 */
export async function upgradeVaultSealing(lockKey: CryptoKey): Promise<'created' | 'replaced' | 'retired-moved' | 'unchanged'> {
  const pqc = sealingNow();
  if (!pqc) return 'unchanged';
  return withVaultLock(async () => {
    const vault = await readVault();
    if (!vault?.sealing) return 'unchanged';
    const secrets = await unwrapSecrets(lockKey, vault.sealing).catch(() => null);
    if (!secrets) return 'unchanged';
    let seedFits = false;
    if (secrets.bxw && vault.sealingV2) {
      try {
        const seed = base64ToBytes(secrets.bxw);
        const recipient = await pqc.recipientFromSeed(seed);
        seed.fill(0);
        seedFits = bytesToBase64(recipient.publicKey) === vault.sealingV2.publicKey;
      } catch {
        seedFits = false;
      }
    }
    if (seedFits && !secrets.bret && vault.xwingExpected) return 'unchanged';
    const xwing = seedFits ? { bxw: secrets.bxw!, publicKey: vault.sealingV2!.publicKey } : await newXWing(pqc);
    // Rows sealed to a key that goes (a retired key, or a seed that is replaced) move to the kept ones.
    const keys = await rowKeys(secrets, pqc);
    const to = { p256: vault.sealing.publicKey, xwing: xwing.publicKey };
    const move = { p256: (current: boolean) => !current, xwing: (current: boolean) => !current || !seedFits };
    const moved = await resealRows(keys, to, pqc, move);
    const privateKey = await wrapSecrets(lockKey, { ...bareJwk(secrets), bxw: xwing.bxw });
    await pauseForTests?.('upgrade');
    const written = await updateVault((current) => {
      if (wrapTag(current.sealing?.privateKey) !== wrapTag(vault.sealing!.privateKey)) return null;
      return { ...current, sealing: { ...current.sealing!, privateKey }, sealingV2: { alg: ALG_XWING, publicKey: xwing.publicKey }, xwingExpected: true };
    });
    if (!written) {
      await deleteMoved(moved.added);
      return 'unchanged';
    }
    await deleteMoved(moved.originals);
    // No second pass as at a PIN change: a lock-free seal meanwhile sealed to keys this keeps, or,
    // when the seed didn't fit, to a public key no seed opens, which no pass could move.
    if (!secrets.bxw || !vault.sealingV2) return 'created';
    return seedFits ? 'retired-moved' : 'replaced';
  });
}

// ---- The notice after a lock that fell back to P-256 ----

/** True when the last fallback was for want of the X-Wing code, which is what the notice says. */
export async function classicalSealNoticeDue(): Promise<boolean> {
  return (await readVault())?.classicalSeal?.reason === 'code-missing';
}

/** After the notice was shown, or when there's nothing to tell. */
export async function clearClassicalSeal(): Promise<void> {
  await withVaultLock(() => updateVault((current) => {
    if (!current.classicalSeal) return null;
    const { classicalSeal: _seen, ...rest } = current;
    return rest;
  }));
}

// ---- Sealing while locking ----
//
// A lock seals with the vault lock if it's free and at once without it if not: waiting would keep
// the values readable. So a seal must be safe without the lock too:
// - A stored value's row replaces only older copies of the same key (by `at`, then `nonce`), in
//   one transaction per database, so two tabs sealing the same key at once keep the newer copy.
// - The public keys are read before sealing and read again after the row is added: if a PIN change
//   or an upgrade made new keys in between, the row is sealed to keys nobody will hold, so it is
//   sealed again to the new ones and the stale row deleted. A row whose check ran before the new
//   keys were written is still under the old ones: the change, which holds the old keys until it
//   is done, scans the rows once more after its write and moves it.
// - A row the X-Wing database refuses goes to the P-256 store instead.

type RowStore = 'legacy' | 'xwing';

interface SealedRow {
  id?: number;
  /** P-256 in `sealed` (the vault's database), a `SealedBox` in the X-Wing database. */
  sealed: SealedAnswer;
  /** The localStorage key this came out of. No key: a draft. */
  local?: string;
  /** When it was sealed (ms). Rows from older builds have none. */
  at?: number;
  /** Orders two copies of a stored value sealed in the same millisecond. */
  nonce?: string;
}

function newerThan(a: SealedRow, b: SealedRow): boolean {
  if ((a.at ?? 0) !== (b.at ?? 0)) return (a.at ?? 0) > (b.at ?? 0);
  return (a.nonce ?? '') > (b.nonce ?? '');
}

/** The reason a P-256 seal is recorded under. */
function fallbackReason(vault: VaultRecord): ClassicalSeal['reason'] {
  return vault.xwingExpected || vault.sealingV2 ? 'code-missing' : 'no-key';
}

async function recordFallback(reason: ClassicalSeal['reason']): Promise<void> {
  await updateVault((current) => {
    // A reason the user is told about is kept over one they aren't.
    if (current.classicalSeal?.reason === 'code-missing') return null;
    return { ...current, classicalSeal: { at: Date.now(), reason } };
  }).catch(() => false);
}

/**
 * Seals `value` against the vault as it is now and adds the row, checking afterwards that the
 * keys it used are still the vault's. `pqc` is the code if the caller has it (a lock never waits
 * for it). False with no vault.
 */
async function sealRow(value: unknown, local: string | undefined, pqc: Pqc | null, held = false): Promise<boolean> {
  const row: Omit<SealedRow, 'sealed'> = { ...(local ? { local } : {}), at: Date.now(), nonce: bytesToBase64(randomBytes(9)) };
  // Without a vault the lock is off: looking must not make the databases.
  if (!(await vaultExists())) return false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const vault = await readVault();
    if (!vault?.sealing) return false;
    await pauseForTests?.('seal-read');
    let store: RowStore = 'legacy';
    let id: number | null = null;
    if (vault.sealingV2 && pqc) {
      try {
        const sealed = await pqc.sealJson(base64ToBytes(vault.sealingV2.publicKey), SEAL_PURPOSE, value);
        id = await addRow('xwing', { ...row, sealed });
        store = 'xwing';
      } catch {
        await recordFallback('store-failed');
      }
    } else {
      void preloadSealing();
      await recordFallback(fallbackReason(vault));
    }
    if (id === null) id = await addRow('legacy', { ...row, sealed: await sealLegacy(vault.sealing.publicKey, value) });
    await pauseForTests?.('seal');
    const now = await readVault();
    if (!now) {
      // Disabled or signed out meanwhile: the add made the databases again, and they go again,
      // under the vault lock and only while there is still no vault (an enable may follow).
      const removeIfStillOff = async () => {
        if (!(await readVault())) await Promise.all([deleteDatabase(VAULT_DB), deleteDatabase(XWING_DB)]);
      };
      if (held) await removeIfStillOff();
      else void withVaultLock(removeIfStillOff).catch(() => {});
      return false;
    }
    if (now.wipe !== vault.wipe) {
      // Wiped meanwhile: a wipe keeps nothing sealed, this row included. Done, as the wipe wants.
      await deleteRows(store, [id]).catch(() => {});
      return true;
    }
    if (keysTag(now) === keysTag(vault)) {
      if (local) await dropOlderCopies(store === 'legacy' ? 'xwing' : 'legacy', { ...row, sealed: null as never });
      return true;
    }
    // The keys changed while this sealed: nobody will hold the ones it used.
    await deleteRows(store, [id]).catch(() => {});
  }
  throw new VaultChangedError();
}

/**
 * Works in any tab, with no key: the public half is enough to seal. `pqc`: the code, if the caller
 * waited for it. False only when there is no vault (the lock is off); true when sealed, and when a
 * wipe meanwhile made the value go.
 */
export async function sealDraft(state: unknown, pqc: Pqc | null = sealingNow()): Promise<boolean> {
  return withVaultLockIfFree((held) => sealRow(state, undefined, pqc, held));
}

/** Only the newest copy of a key stays. False only with no vault to seal for (see sealDraft). */
export async function sealLocal(key: string, value: string, pqc: Pqc | null = sealingNow()): Promise<boolean> {
  return withVaultLockIfFree((held) => sealRow(value, key, pqc, held));
}

// ---- The rows ----

function openXWingDb(): Promise<IDBDatabase> {
  const request = indexedDB.open(XWING_DB, 1);
  request.onupgradeneeded = () => {
    const db = request.result;
    if (!db.objectStoreNames.contains(XWING_ROWS)) db.createObjectStore(XWING_ROWS, { keyPath: 'id', autoIncrement: true });
  };
  return promisify(request);
}

async function inRows<T>(which: RowStore, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = which === 'legacy' ? await openDb() : await openXWingDb();
  const name = which === 'legacy' ? SEALED : XWING_ROWS;
  try {
    const tx = db.transaction(name, mode);
    const request = run(tx.objectStore(name));
    const result = request ? promisify(request) : Promise.resolve(undefined);
    await transactionDone(tx);
    return await result;
  } finally {
    db.close();
  }
}

async function rowsIn(which: RowStore): Promise<SealedRow[]> {
  return (await inRows<SealedRow[]>(which, 'readonly', (store) => store.getAll() as IDBRequest<SealedRow[]>)) ?? [];
}

/**
 * Adds a row. A stored value's row replaces, in the same transaction, the older copies of its key
 * in this database, and only older ones: a newer copy another tab added stays and this one goes.
 * A copy with the same stamp goes too, unless `keepEqual` (a row moved to new keys, whose original
 * has to stay until the record with those keys is written).
 */
async function addRow(which: RowStore, row: SealedRow, { keepEqual = false }: { keepEqual?: boolean } = {}): Promise<number> {
  const db = which === 'legacy' ? await openDb() : await openXWingDb();
  const name = which === 'legacy' ? SEALED : XWING_ROWS;
  try {
    const tx = db.transaction(name, 'readwrite');
    const store = tx.objectStore(name);
    let id = -1;
    if (row.local) {
      const all = store.getAll();
      all.onsuccess = () => {
        const copies = (all.result as SealedRow[]).filter((other) => other.local === row.local);
        if (copies.some((other) => newerThan(other, row))) return;
        for (const other of copies) if (!keepEqual || newerThan(row, other)) store.delete(other.id!);
        const added = store.add(row);
        added.onsuccess = () => {
          id = added.result as number;
        };
      };
    } else {
      const added = store.add(row);
      added.onsuccess = () => {
        id = added.result as number;
      };
    }
    await transactionDone(tx);
    return id;
  } finally {
    db.close();
  }
}

/** Deletes, in one transaction, the copies of `row.local` in `which` that are older than `row`. */
async function dropOlderCopies(which: RowStore, row: SealedRow): Promise<void> {
  await inRows(which, 'readwrite', (store) => {
    const all = store.getAll();
    all.onsuccess = () => {
      for (const other of all.result as SealedRow[]) {
        if (other.local === row.local && newerThan(row, other)) store.delete(other.id!);
      }
    };
  }).catch(() => {});
}

async function deleteRows(which: RowStore, ids: number[]): Promise<void> {
  const real = ids.filter((id) => id >= 0);
  if (real.length === 0) return;
  await inRows(which, 'readwrite', (store) => {
    for (const id of real) store.delete(id);
  });
}

async function clearXWingRows(): Promise<void> {
  await inRows('xwing', 'readwrite', (store) => store.clear());
}

/**
 * Opens the rows `pick` chooses with the lock key, hands the values to `deliver`, and only then
 * takes off what it opened and what failed under every key it holds; a row of a version or
 * algorithm this build doesn't know stays for a build that does. X-Wing rows wait while the X-Wing
 * code isn't here. A lock key that doesn't open the wrap throws before any row is touched;
 * `deliver` throwing (the app locked meanwhile, say) deletes nothing. A delete that fails leaves its
 * rows for the next opening, which at worst delivers them twice. Values come oldest first, so the
 * newest copy of a stored value is put back last.
 */
async function openRows<T>(lockKey: CryptoKey, pick: (row: SealedRow) => boolean, deliver: (opened: Array<{ row: SealedRow; value: T }>) => void | Promise<void>): Promise<Array<{ row: SealedRow; value: T }>> {
  return withVaultLock(async () => {
    const vault = await readVault();
    if (!vault?.sealing) return [];
    const pqc = sealingNow();
    const p256Rows = (await rowsIn('legacy')).filter((row) => pick(row) && isLegacySealedAnswer(row.sealed));
    const xwingRows = pqc ? (await rowsIn('xwing')).filter((row) => pick(row) && isKnownSealFormat(row.sealed)) : [];
    if (p256Rows.length === 0 && xwingRows.length === 0) return [];
    const keys = await rowKeys(await unwrapSecrets(lockKey, vault.sealing), pqc);

    const out: Array<{ row: SealedRow; value: T }> = [];
    const doneLegacy: number[] = [];
    const doneXWing: number[] = [];
    for (const row of p256Rows) {
      for (const { key } of keys.p256) {
        try {
          out.push({ row, value: await openLegacySealed<T>(key, row.sealed) });
          break;
        } catch {
          // The next key, if any; under none of them it goes below.
        }
      }
      doneLegacy.push(row.id!);
    }
    for (const row of xwingRows) {
      for (const { recipient } of keys.xwing) {
        try {
          out.push({ row, value: await pqc!.openJson<T>(recipient, row.sealed as SealedBox, SEAL_PURPOSE) });
          break;
        } catch {
          // As above.
        }
      }
      doneXWing.push(row.id!);
    }
    out.sort((a, b) => (newerThan(a.row, b.row) ? 1 : newerThan(b.row, a.row) ? -1 : 0));
    // Two rows of one seal (a seal that crossed a PIN change sealed again): one value, both rows go.
    const seen = new Set<string>();
    const once = out.filter(({ row }) => {
      if (!row.nonce) return true;
      if (seen.has(row.nonce)) return false;
      seen.add(row.nonce);
      return true;
    });
    await pauseForTests?.('open-deliver');
    await deliver(once);
    await deleteRows('legacy', doneLegacy).catch(() => {});
    await deleteRows('xwing', doneXWing).catch(() => {});
    return once;
  });
}

// ---- Drafts a locking window couldn't save ----

/** Only with the lock key's bytes. `deliver` takes the drafts before they come off the list. */
export async function openSealedDrafts(lockKey: CryptoKey, deliver: (drafts: unknown[]) => void | Promise<void> = () => {}): Promise<unknown[]> {
  return (await openRows<unknown>(lockKey, (row) => !row.local, (opened) => deliver(opened.map(({ value }) => value)))).map(({ value }) => value);
}

// ---- Stores that name people, taken out of plain storage while locked ----

/** With the lock key. `deliver` puts the values back in storage before the rows come off the list. */
export async function openSealedLocal(lockKey: CryptoKey, deliver: (entries: Array<[string, string]>) => void | Promise<void> = () => {}): Promise<Array<[string, string]>> {
  const entries = (opened: Array<{ row: SealedRow; value: string }>) => opened.map(({ row, value }) => [row.local!, value] as [string, string]);
  return entries(await openRows<string>(lockKey, (row) => !!row.local, (opened) => deliver(entries(opened))));
}

/** X-Wing rows still there after an opening: they wait for the code, which the unlock then opens them with. */
export async function xwingRowsLeft(): Promise<boolean> {
  if (!(await vaultExists())) return false;
  return (await rowsIn('xwing')).some((row) => isKnownSealFormat(row.sealed));
}

export async function countSealed(): Promise<number> {
  if (!(await vaultExists())) return 0;
  return (await rowsIn('legacy')).length + (await rowsIn('xwing')).length;
}

/** Takes out the rows `gone` says yes to, by the name they were sealed under and when. Unlike a wipe, it leaves alone what is being sealed right now. */
export async function dropSealed(gone: (name: string | undefined, at: number) => boolean): Promise<void> {
  if (!(await vaultExists())) return;
  await withVaultLock(async () => {
    for (const which of ['legacy', 'xwing'] as const) await deleteRows(which, (await rowsIn(which)).filter((row) => gone(row.local, row.at ?? 0)).map((row) => row.id!));
  });
}

/**
 * A wipe: a device told to remove an account keeps none of its text, and most sealed text can't be
 * told apart by account. `keep`: the rows, by the name they were sealed under (none for a draft),
 * that are known to be another account's.
 */
export async function clearSealed(keep: (name: string | undefined) => boolean = () => false): Promise<void> {
  if (!(await vaultExists())) return;
  const clear = async () => {
    // First the stamp: a lock-time seal that read the vault before it drops its row after it.
    await updateVault((current) => ({ ...current, wipe: bytesToBase64(randomBytes(9)) }));
    const clearRows = async (which: RowStore) => {
      await deleteRows(which, (await rowsIn(which)).filter((row) => !keep(row.local)).map((row) => row.id!));
    };
    await clearRows('legacy');
    // The wipe may have deleted the X-Wing database already; clearing it would make it again.
    if (typeof indexedDB.databases !== 'function' || (await indexedDB.databases()).some((db) => db.name === XWING_DB)) await clearRows('xwing');
  };
  // A wipe always gets through, as a sign-out does.
  await withVaultLock(clear).catch(async (error: unknown) => {
    if (!isVaultBusy(error)) throw error;
    await clear();
  });
}

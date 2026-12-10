/**
 * What app lock keeps on disk, in its own IndexedDB database: the lock key wrapped
 * under the PIN and the other ways in, the count of wrong PINs, and drafts sealed
 * on their way to the lock screen.
 *
 * The count is written before a PIN is checked, so reloading during the check or
 * after a wrong one gains nothing. This slows guessing through the app. Someone
 * with the disk can skip it, and then only the PIN's length and PBKDF2 stand in the
 * way, which is why a PIN has a minimum length, letters are allowed and the obvious
 * ones are refused.
 *
 * In the desktop app the PIN's wrap goes through main's safeStorage as well, and the key under
 * the PIN takes a secret only main has, one counted trip per guess. So neither a copy of the disk
 * without this user's OS login nor script in this page's storage can guess at it elsewhere. A
 * browser has nothing like that, and the settings page says so. A shell whose storage only
 * obfuscates (Linux with no secret service) says no, and the wrap stays as it is, which settings
 * say too. Main refusing is another thing: that stops the setup rather than go on without.
 */

import { VAULT_DB } from './state';
import { getDesktopBridge } from '@/lib/desktop/bridge';
import { shellControls, shellHasWrap, shellUnwrapCall, shellWrapCall } from './shell';
import { importLegacyPrivateKey, isLegacySealedAnswer, openLegacySealed, sealLegacy, type SealedAnswer } from '@/lib/popout/sealed';
import { ALG_XWING, isSealedBox, type SealedBox } from '@/lib/pqc/ids';
import { bitsFromPin, keyFromHello, keyFromPin, keyFromPinStep, keyFromPrf, mainProof, ObviousPinError, open, PBKDF2_ITERATIONS, pinIsObvious, randomBytes, seal, type WrappedBytes } from './crypto';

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
const XWING_DB = `${VAULT_DB}-xwing`;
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
  /**
   * `p256-aesgcm`. Every vault gets one and keeps it while builds from before X-Wing may still run
   * here (a self-hosted install going back a release): they seal, open and change the PIN with this
   * key alone. A lock that can't load the X-Wing code seals with it too. Stop writing it, and drop
   * it at an unlock that finds no P-256 row, once no build from before X-Wing is in use.
   */
  sealing?: LegacySealing;
  /** For sealing drafts in tabs with no key: anyone may seal, only the lock key opens. */
  sealingV2?: XWingSealing;
  /** When a lock last had to seal with P-256 instead of X-Wing. The next unlock says so. */
  classicalSealAt?: number;
  /**
   * The lock key before a changed PIN, under the new one, until every store key has moved over.
   * Gone again in the same breath, unless the app stopped right then.
   */
  previous?: WrappedBytes;
}

/** ECDH P-256, the private key's JWK wrapped under the lock key. */
export interface LegacySealing {
  publicKey: JsonWebKey;
  privateKey: WrappedBytes;
}

/** X-Wing (lib/pqc/seal.ts, purpose `bulwark-app-lock-seal-v2`), the 32-byte seed wrapped under the lock key. */
export interface XWingSealing {
  alg: typeof ALG_XWING;
  /** The 1216-byte public key, base64. */
  publicKey: string;
  privateKey: WrappedBytes;
  /**
   * The IV of `sealing.privateKey` (hex) when this was wrapped. Every PIN change rewraps the P-256
   * key; one by a build from before X-Wing carries this key over still under the old lock key.
   * A different IV tells a tab that holds no key not to seal to this one until an unlock repairs it.
   */
  boundTo: string;
}

const SEAL_PURPOSE = 'bulwark-app-lock-seal-v2';

type Pqc = typeof import('@/lib/pqc/seal');

/** lib/pqc stays out of the boot chunks: it loads when the app locks or unlocks with app lock on. */
function loadPqc(): Promise<Pqc> {
  return import('@/lib/pqc/seal');
}

/** A new X-Wing pair, the seed under the lock key, bound to the P-256 wrap beside it. */
async function newXWingSealing(lockKey: CryptoKey, sealing: LegacySealing): Promise<XWingSealing> {
  const { publicKey, seed } = await (await loadPqc()).generateSealingKey();
  try {
    return { alg: ALG_XWING, publicKey: bytesToBase64(publicKey), privateKey: await seal(lockKey, seed), boundTo: ivTag(sealing.privateKey.iv) };
  } finally {
    seed.fill(0);
  }
}

/** A new P-256 pair, the private JWK under the lock key. Written while older builds may run here. */
async function newLegacySealing(lockKey: CryptoKey): Promise<LegacySealing> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
  const privateJwk = new TextEncoder().encode(JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)));
  try {
    return { publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey), privateKey: await seal(lockKey, privateJwk) };
  } finally {
    privateJwk.fill(0);
  }
}

function ivTag(iv: Uint8Array): string {
  return Array.from(iv, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Whether a tab with no key may seal to `sealingV2`: it opens under the lock key the P-256 key is under. */
function xwingKeyCurrent(vault: VaultRecord): boolean {
  if (!vault.sealingV2) return false;
  // Only a vault this branch made before P-256 came back has no `sealing`.
  return !vault.sealing || vault.sealingV2.boundTo === ivTag(vault.sealing.privateKey.iv);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
}

export interface AttemptsRecord {
  id: typeof ATTEMPTS_ID;
  failures: number;
  blockedUntil: number;
}

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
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

async function withDb<T>(run: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await openDb();
  try {
    return await run(db);
  } finally {
    db.close();
  }
}

async function readRecord<T>(id: string): Promise<T | null> {
  return withDb(async (db) => (await promisify(db.transaction(RECORDS, 'readonly').objectStore(RECORDS).get(id)) as T | undefined) ?? null);
}

async function writeRecord(record: VaultRecord | AttemptsRecord): Promise<void> {
  await withDb(async (db) => {
    const tx = db.transaction(RECORDS, 'readwrite');
    tx.objectStore(RECORDS).put(record);
    await done(tx);
  });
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

/** A new lock key under this PIN. The caller holds the bytes only long enough to use them. */
export async function createVault(pin: string): Promise<Uint8Array> {
  if (pinIsObvious(pin)) throw new ObviousPinError();
  if (await vaultExists()) throw new VaultExistsError();
  const raw = randomBytes(32);
  const lockKey = await crypto.subtle.importKey('raw', raw.slice().buffer as ArrayBuffer, 'AES-GCM', false, ['encrypt']);
  const sealing = await newLegacySealing(lockKey);
  // Without the X-Wing code here (offline), the first unlock makes the key.
  const sealingV2 = await newXWingSealing(lockKey, sealing).catch(() => null);
  const record: VaultRecord = {
    id: VAULT_ID,
    pin: await pinWrapOf(pin, raw),
    sealing,
    ...(sealingV2 ? { sealingV2 } : {}),
  };
  // Rows an older build's sign-out left behind, sealed to a key that's gone.
  await clearXWingRows();
  await writeRecord(record);
  await writeRecord({ id: ATTEMPTS_ID, failures: 0, blockedUntil: 0 });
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

export async function pinBlockedUntil(now = Date.now()): Promise<number> {
  const attempts = await readRecord<AttemptsRecord>(ATTEMPTS_ID);
  return attempts && attempts.blockedUntil > now ? attempts.blockedUntil : 0;
}

/** The lock key's bytes for the right PIN. Counts first, checks after. */
export async function openVaultWithPin(pin: string, now = Date.now()): Promise<Uint8Array> {
  const vault = await readVault();
  if (!vault) throw new WrongPinError();
  const attempts = (await readRecord<AttemptsRecord>(ATTEMPTS_ID)) ?? { id: ATTEMPTS_ID, failures: 0, blockedUntil: 0 };
  if (attempts.blockedUntil > now) throw new PinBlockedError(attempts.blockedUntil);
  // Before the count: main saying no costs nobody a try. With main's secret it counts there too.
  const data = await outOfShell(vault.pin);
  const fromMain = vault.pin.pepper ? await keyThroughMain(pin, vault.pin.salt, vault.pin.iterations) : null;
  const failures = attempts.failures + 1;
  await writeRecord({ id: ATTEMPTS_ID, failures, blockedUntil: now + waitAfter(failures) });
  let raw: Uint8Array;
  try {
    const key = fromMain ?? await keyFromPin(pin, vault.pin.salt, vault.pin.iterations);
    raw = await open(key, { iv: vault.pin.iv, data });
  } catch {
    throw new WrongPinError();
  }
  await writeRecord({ id: ATTEMPTS_ID, failures: 0, blockedUntil: 0 });
  await peppered(vault, pin, raw);
  return raw;
}

/** Main clears its count on the proof, and a record from before gets its secret now. */
async function peppered(vault: VaultRecord, pin: string, raw: Uint8Array): Promise<void> {
  if (!shellControls()?.pinStep) return;
  if (!vault.pin.pepper) {
    try {
      await writeRecord({ ...vault, pin: await pinWrapOf(pin, raw) });
    } catch {
      // Tried again at the next right PIN.
    }
  }
  await getDesktopBridge()?.appLock?.prove(await mainProof(raw)).catch(() => false);
}

/**
 * A new PIN takes a new lock key. The record under the old PIN can stay in the browser's own files
 * long after it was overwritten, and with the same key under it the old PIN would go on opening
 * everything. A passkey's wrap is under the old key and only its authenticator could make a new
 * one, so it goes. So does Windows Hello's: the caller asks Hello for a new one. The old key waits
 * under the new one for the store keys to move over.
 */
export async function rotateVaultKey(newPin: string, oldRaw: Uint8Array, newRaw: Uint8Array = randomBytes(32)): Promise<Uint8Array> {
  if (pinIsObvious(newPin)) throw new ObviousPinError();
  if (!(await readVault())) throw new WrongPinError();
  const importAes = (raw: Uint8Array) => crypto.subtle.importKey('raw', raw.slice().buffer as ArrayBuffer, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const oldKey = await importAes(oldRaw);
  const newKey = await importAes(newRaw);
  const rewrap = async (wrapped: WrappedBytes): Promise<WrappedBytes> => {
    const plain = await open(oldKey, wrapped);
    try {
      return await seal(newKey, plain);
    } finally {
      plain.fill(0);
    }
  };
  // Once: with main's secret it is a counted trip through main.
  const pin = await pinWrapOf(newPin, newRaw);
  const previous = await seal(newKey, oldRaw);
  for (let attempt = 0; attempt < ROTATE_ATTEMPTS; attempt += 1) {
    const vault = await readVault();
    if (!vault) throw new WrongPinError();
    // Both keys: rows sealed with either still open under the new lock key. A P-256 key that
    // doesn't open under the old lock key means another PIN change won: this one stops here.
    const sealing = vault.sealing ? { ...vault.sealing, privateKey: await rewrap(vault.sealing.privateKey) } : await newLegacySealing(newKey);
    // An X-Wing key that doesn't open under the old lock key is left out; the next unlock makes one.
    const wrappedV2 = vault.sealingV2 ? await rewrap(vault.sealingV2.privateKey).catch(() => null) : null;
    const sealingV2 = vault.sealingV2 && wrappedV2 ? { ...vault.sealingV2, privateKey: wrappedV2, boundTo: ivTag(sealing.privateKey.iv) } : null;
    await pauseForTests?.('rotate');
    const written = await updateVault((current) => {
      // Another window changed the sealing keys since the read: start over from what it wrote.
      if (wrapTag(current.sealing) !== wrapTag(vault.sealing) || wrapTag(current.sealingV2) !== wrapTag(vault.sealingV2)) return null;
      const { prf: _gone, hello: _helloGone, sealing: _sealing, sealingV2: _sealingV2, ...rest } = current;
      return { ...rest, pin, sealing, ...(sealingV2 ? { sealingV2 } : {}), previous };
    });
    if (written) return newRaw;
  }
  throw new Error('The app lock record kept changing during the PIN change');
}

const ROTATE_ATTEMPTS = 3;

/** Which wrap a sealing key is in: changes whenever the key is wrapped again. */
function wrapTag(sealing: { privateKey: WrappedBytes } | undefined): string {
  return sealing ? ivTag(sealing.privateKey.iv) : '';
}

/** Lets a test run code in the window between reading the vault and writing it back. */
let pauseForTests: ((step: 'rotate' | 'upgrade') => Promise<void>) | null = null;

export function setVaultPauseForTests(pause: typeof pauseForTests): void {
  pauseForTests = pause;
}

/** The lock key from before a changed PIN, if the store keys haven't all moved over. */
export async function openVaultPrevious(lockKey: CryptoKey): Promise<Uint8Array | null> {
  const vault = await readVault();
  return vault?.previous ? open(lockKey, vault.previous) : null;
}

export async function clearVaultPrevious(): Promise<void> {
  const vault = await readVault();
  if (!vault?.previous) return;
  const { previous: _done, ...rest } = vault;
  await writeRecord(rest);
}

/** The passkey's way in. `prfOutput` is what the authenticator gave for `salt`. */
export async function addVaultPrf(raw: Uint8Array, credentialId: Uint8Array, salt: Uint8Array, prfOutput: ArrayBuffer | Uint8Array): Promise<void> {
  const vault = await readVault();
  if (!vault) throw new Error('The app lock is not set up');
  await writeRecord({ ...vault, prf: { credentialId, salt, ...(await seal(await keyFromPrf(prfOutput), raw)) } });
}

export async function removeVaultPrf(): Promise<void> {
  const vault = await readVault();
  if (!vault?.prf) return;
  const { prf: _gone, ...rest } = vault;
  await writeRecord(rest);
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
  const vault = await readVault();
  if (!vault) throw new Error('The app lock is not set up');
  const sealed = await seal(await keyFromHello(signature, salt), raw);
  await writeRecord({ ...vault, hello: { salt, iv: sealed.iv, ...(await throughShell(sealed.data)) } });
}

export async function removeVaultHello(): Promise<void> {
  const vault = await readVault();
  if (!vault?.hello) return;
  const { hello: _gone, ...rest } = vault;
  await writeRecord(rest);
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
  await Promise.all([deleteDatabase(VAULT_DB), deleteDatabase(XWING_DB)]);
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise<void>((resolve) => {
    try {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

// ---- The sealing keys at an unlock ----

/** The X-Wing seed, under the lock key or the one before a PIN change, checked against the stored public key. */
async function xwingSeed(pqc: Pqc, lockKey: CryptoKey, vault: VaultRecord): Promise<{ seed: Uint8Array; under: 'current' | 'previous' } | null> {
  const sealingV2 = vault.sealingV2;
  if (!sealingV2) return null;
  let seed: Uint8Array | null = null;
  let under: 'current' | 'previous' = 'current';
  try {
    seed = await open(lockKey, sealingV2.privateKey);
  } catch {
    if (!vault.previous) return null;
    under = 'previous';
    try {
      const previousRaw = await open(lockKey, vault.previous);
      const previousKey = await crypto.subtle.importKey('raw', previousRaw.slice().buffer as ArrayBuffer, 'AES-GCM', false, ['decrypt']);
      previousRaw.fill(0);
      seed = await open(previousKey, sealingV2.privateKey);
    } catch {
      return null;
    }
  }
  const recipient = await pqc.recipientFromSeed(seed).catch(() => null);
  if (!recipient || bytesToBase64(recipient.publicKey) !== sealingV2.publicKey) {
    seed.fill(0);
    return null;
  }
  return { seed, under };
}

/**
 * At an unlock, with the lock key, before anything else touches the sealing keys: every vault has
 * a P-256 key (see `sealing`), and an X-Wing key that opens under this lock key and is bound to the
 * P-256 wrap. One carried over by an older build's PIN change is rewrapped from the key before it;
 * one that opens under neither is replaced, and the rows sealed to it, which nothing can open, go
 * at the next opening. A lock key that doesn't open the P-256 key is an old one (the PIN changed
 * meanwhile) and changes nothing. Each change re-reads the record in its own transaction and is
 * refused when the keys changed since, so two windows or a PIN change can't cross it.
 */
export async function upgradeVaultSealing(lockKey: CryptoKey): Promise<'created' | 'repaired' | 'replaced' | 'unchanged'> {
  const vault = await readVault();
  if (!vault) return 'unchanged';
  if (vault.sealing) {
    const current = await open(lockKey, vault.sealing.privateKey).then((plain) => {
      plain.fill(0);
      return true;
    }, () => false);
    if (!current) return 'unchanged';
  }
  const pqc = await loadPqc();
  const sealing = vault.sealing ?? await newLegacySealing(lockKey);
  const found = await xwingSeed(pqc, lockKey, vault);
  let sealingV2: XWingSealing;
  let outcome: 'created' | 'repaired' | 'replaced';
  try {
    if (!vault.sealingV2 || !found) {
      sealingV2 = await newXWingSealing(lockKey, sealing);
      outcome = vault.sealingV2 ? 'replaced' : 'created';
    } else if (found.under === 'current' && vault.sealingV2.boundTo === ivTag(sealing.privateKey.iv) && vault.sealing) {
      return 'unchanged';
    } else {
      const privateKey = found.under === 'current' ? vault.sealingV2.privateKey : await seal(lockKey, found.seed);
      sealingV2 = { ...vault.sealingV2, privateKey, boundTo: ivTag(sealing.privateKey.iv) };
      outcome = 'repaired';
    }
  } finally {
    found?.seed.fill(0);
  }
  await pauseForTests?.('upgrade');
  const written = await updateVault((current) => {
    if (wrapTag(current.sealing) !== wrapTag(vault.sealing) || wrapTag(current.sealingV2) !== wrapTag(vault.sealingV2)) return null;
    return { ...current, sealing, sealingV2 };
  });
  return written ? outcome : 'unchanged';
}

/** Reads and writes the vault in one transaction. `change` returns null to leave it. True when written. */
async function updateVault(change: (vault: VaultRecord) => VaultRecord | null): Promise<boolean> {
  return withDb(async (db) => {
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
    await done(tx);
    return written;
  });
}

/** True once, after a lock had to seal something with P-256 instead of X-Wing. */
export async function takeClassicalSealNotice(): Promise<boolean> {
  let had = false;
  await updateVault((current) => {
    if (!current.classicalSealAt) return null;
    had = true;
    const { classicalSealAt: _seen, ...rest } = current;
    return rest;
  });
  return had;
}

// ---- Sealing while locking ----

/**
 * Sealing in a tab with no key needs the X-Wing code, which loads on demand (lib/pqc). It's loaded
 * when app lock is switched on, at each unlock and whenever the app opens with the lock on, and
 * kept; a failed load is tried again when the browser is back online. A lock waits for it a
 * little, then seals with the P-256 key, which needs nothing loaded, and the next unlock says so.
 * Either way what was to be sealed is sealed, and nothing stays readable.
 */
const SEALING_WAIT_MS = 3_000;
let sealingLoad: Promise<Pqc> | null = null;
let retryArmed = false;

export function preloadSealing(): Promise<Pqc | null> {
  sealingLoad ??= loadPqc().then(async (pqc) => {
    await pqc.warmUp();
    return pqc;
  });
  return sealingLoad.catch(() => {
    sealingLoad = null;
    retryWhenOnline();
    return null;
  });
}

function retryWhenOnline(): void {
  if (retryArmed || typeof window === 'undefined') return;
  retryArmed = true;
  window.addEventListener('online', () => {
    retryArmed = false;
    void preloadSealing();
  }, { once: true });
}

async function sealingCode(): Promise<Pqc | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), SEALING_WAIT_MS);
  });
  try {
    return await Promise.race([preloadSealing(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Whether the X-Wing code is here, waiting for it a little. */
export async function sealingReady(): Promise<boolean> {
  return (await sealingCode()) !== null;
}

type RowStore = 'legacy' | 'xwing';

/** X-Wing when the vault has a key a tab may seal to and the code is here; P-256 otherwise. */
async function sealForVault(vault: VaultRecord, value: unknown): Promise<{ store: RowStore; sealed: SealedAnswer }> {
  if (xwingKeyCurrent(vault)) {
    const pqc = await sealingCode();
    if (pqc) return { store: 'xwing', sealed: await pqc.sealJson(base64ToBytes(vault.sealingV2!.publicKey), SEAL_PURPOSE, value) };
  }
  if (vault.sealing) {
    await updateVault((current) => ({ ...current, classicalSealAt: Date.now() })).catch(() => false);
    return { store: 'legacy', sealed: await sealLegacy(vault.sealing.publicKey, value) };
  }
  // Only a vault this branch made before P-256 came back: X-Wing or nothing.
  const pqc = vault.sealingV2 ? await preloadSealing() : null;
  if (pqc && vault.sealingV2) return { store: 'xwing', sealed: await pqc.sealJson(base64ToBytes(vault.sealingV2.publicKey), SEAL_PURPOSE, value) };
  throw new Error('Nothing in the vault to seal with');
}

// ---- The rows ----

interface SealedRow {
  id?: number;
  /** P-256 in `sealed` (the vault's database), a `SealedBox` in the X-Wing database. */
  sealed: SealedAnswer;
  /** The localStorage key this came out of. No key: a draft. */
  local?: string;
}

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
    await done(tx);
    return await result;
  } finally {
    db.close();
  }
}

async function rowsIn(which: RowStore): Promise<SealedRow[]> {
  return (await inRows<SealedRow[]>(which, 'readonly', (store) => store.getAll() as IDBRequest<SealedRow[]>)) ?? [];
}

async function addRow(which: RowStore, row: SealedRow): Promise<number> {
  return (await inRows<IDBValidKey>(which, 'readwrite', (store) => store.add(row))) as number;
}

async function deleteRows(which: RowStore, ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  await inRows(which, 'readwrite', (store) => {
    for (const id of ids) store.delete(id);
  });
}

async function clearXWingRows(): Promise<void> {
  await inRows('xwing', 'readwrite', (store) => store.clear());
}

/**
 * Opens the rows `pick` chooses, with the lock key, and takes off what it opened and what failed
 * under a key it holds. A row of a version or algorithm this build doesn't know, or one whose key
 * it doesn't hold (not unwrapped, or the X-Wing code didn't load), stays for a build that can. The
 * keys are unwrapped first: a lock key that opens none of the keys the rows need throws before any
 * row is touched.
 */
async function openRows(lockKey: CryptoKey, pick: (row: SealedRow) => boolean): Promise<Array<{ row: SealedRow; value: unknown }>> {
  const vault = await readVault();
  if (!vault) return [];
  const p256Rows = (await rowsIn('legacy')).filter((row) => pick(row) && isLegacySealedAnswer(row.sealed));
  const xwingRows = (await rowsIn('xwing')).filter((row) => pick(row) && isSealedBox(row.sealed));
  if (p256Rows.length === 0 && xwingRows.length === 0) return [];

  const tryLegacy = p256Rows.length > 0 && !!vault.sealing;
  const tryXWing = xwingRows.length > 0 && !!vault.sealingV2;
  const legacyKey = tryLegacy
    ? await open(lockKey, vault.sealing!.privateKey).then((jwk) => importLegacyPrivateKey(JSON.parse(new TextDecoder().decode(jwk)) as JsonWebKey)).catch(() => null)
    : null;
  const xwing = tryXWing ? await xwingRecipient(lockKey, vault).catch(() => null) : null;
  if ((tryLegacy || tryXWing) && !legacyKey && !xwing) throw new Error('This lock key opens none of the sealing keys');

  const out: Array<{ row: SealedRow; value: unknown }> = [];
  const doneLegacy: number[] = [];
  const doneXWing: number[] = [];
  if (legacyKey) {
    for (const row of p256Rows) {
      try {
        out.push({ row, value: await openLegacySealed(legacyKey, row.sealed) });
      } catch {
        // Failed under the key that sealed P-256 rows: nothing can read it.
      }
      doneLegacy.push(row.id!);
    }
  }
  if (xwing) {
    for (const row of xwingRows) {
      try {
        out.push({ row, value: await xwing.pqc.openJson(xwing.recipient, row.sealed as SealedBox, SEAL_PURPOSE) });
      } catch {
        // Failed under the X-Wing key this vault holds.
      }
      doneXWing.push(row.id!);
    }
  }
  await deleteRows('legacy', doneLegacy);
  await deleteRows('xwing', doneXWing);
  return out;
}

async function xwingRecipient(lockKey: CryptoKey, vault: VaultRecord) {
  const pqc = await loadPqc();
  const found = await xwingSeed(pqc, lockKey, vault);
  if (!found) throw new Error('The X-Wing key doesn\'t open');
  try {
    return { pqc, recipient: await pqc.recipientFromSeed(found.seed) };
  } finally {
    found.seed.fill(0);
  }
}

// ---- Drafts a locking window couldn't save ----

/** Works in any tab, with no key: the public half is enough to seal. */
export async function sealDraft(state: unknown): Promise<boolean> {
  const vault = await readVault();
  if (!vault) return false;
  const { store, sealed } = await sealForVault(vault, state);
  await addRow(store, { sealed });
  return true;
}

/** Only with the lock key's bytes. Takes the drafts off the list. */
export async function openSealedDrafts(lockKey: CryptoKey): Promise<unknown[]> {
  return (await openRows(lockKey, (row) => !row.local)).map(({ value }) => value);
}

// ---- Stores that name people, taken out of plain storage while locked ----

/** Only the newest copy of a key stays. False with no vault to seal for. */
export async function sealLocal(key: string, value: string): Promise<boolean> {
  const vault = await readVault();
  if (!vault) return false;
  const { store, sealed } = await sealForVault(vault, value);
  const id = await addRow(store, { sealed, local: key });
  // The new copy first, then the older ones: a stop in between leaves two copies, never none.
  for (const which of ['legacy', 'xwing'] as const) {
    const older = (await rowsIn(which)).filter((row) => row.local === key && !(which === store && row.id === id));
    await deleteRows(which, older.map((row) => row.id!));
  }
  return true;
}

/** With the lock key. What's opened comes off the list: the caller puts it back in storage. */
export async function openSealedLocal(lockKey: CryptoKey): Promise<Array<[string, string]>> {
  return (await openRows(lockKey, (row) => !!row.local)).map(({ row, value }) => [row.local!, value as string]);
}

export async function countSealed(): Promise<number> {
  if (!(await vaultExists())) return 0;
  return (await rowsIn('legacy')).length + (await rowsIn('xwing')).length;
}

/** A wipe: sealed text can't be told apart by account, and a device told to remove it keeps none. */
export async function clearSealed(): Promise<void> {
  if (!(await vaultExists())) return;
  await inRows('legacy', 'readwrite', (store) => store.clear());
  await clearXWingRows();
}

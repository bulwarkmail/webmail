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
import { ALG_XWING, isKnownSealFormat, type SealedBox } from '@/lib/pqc/ids';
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
   * The sealing keys' private halves, all in one wrap under the lock key (see SealingSecrets), and
   * the P-256 public key. Builds from before X-Wing read only this field: they seal, open and
   * change the PIN with the P-256 key, and rewrap the whole blob at a PIN change without reading
   * the rest of it. Every vault has it.
   */
  sealing?: LegacySealing;
  /** The X-Wing public key, for sealing in tabs with no key. Its seed is in `sealing`. */
  sealingV2?: XWingPublicKey;
  /** A lock that sealed with P-256 when X-Wing was meant to be used. The next unlock says so. */
  classicalSeal?: ClassicalSeal;
  /**
   * The lock key before a changed PIN, under the new one, until every store key has moved over.
   * Gone again in the same breath, unless the app stopped right then.
   */
  previous?: WrappedBytes;
}

/** ECDH P-256: the public JWK, and the sealing secrets (a private JWK with members) under the lock key. */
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
 * `no-key`: the vault had no X-Wing key yet (the first lock after an upgrade from a build before
 * X-Wing): every user's first lock does this, so nobody is told. `code-missing`: the X-Wing code
 * wasn't loaded when the lock came: the user is told.
 */
export interface ClassicalSeal {
  at: number;
  reason: 'no-key' | 'code-missing';
}

/**
 * What `sealing.privateKey` holds: the P-256 private JWK, with the X-Wing seed and the keys a PIN
 * change retired as extra members. WebCrypto's JWK import ignores members it doesn't know (checked
 * in Chromium, Firefox, WebKit, Node 22 and Node 26), so an older build imports the P-256 key from
 * these same bytes, and its PIN change rewraps them whole, X-Wing seed included.
 */
interface SealingSecrets extends JsonWebKey {
  /** The X-Wing seed, base64. Missing in a vault an older build made, until an unlock adds it. */
  bxw?: string;
  /** Keys a PIN change replaced, kept until no row sealed to them can be left. */
  bret?: Array<{ jwk?: JsonWebKey; bxw?: string }>;
}

const SEAL_PURPOSE = 'bulwark-app-lock-seal-v2';

type Pqc = typeof import('@/lib/pqc/seal');

/** lib/pqc stays out of the boot chunks: it loads on demand, see "The sealing code" below. */
function loadPqc(): Promise<Pqc> {
  return import('@/lib/pqc/seal');
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
}

function ivTag(iv: Uint8Array): string {
  return Array.from(iv, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Which wrap something is in: changes whenever it is wrapped again, which every PIN change does. */
function wrapTag(wrapped: WrappedBytes | undefined): string {
  return wrapped ? ivTag(wrapped.iv) : '';
}

function importAes(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw.slice().buffer as ArrayBuffer, 'AES-GCM', false, ['encrypt', 'decrypt']);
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

/** Only for the attempts record. The vault record changes through updateVault alone. */
async function writeAttempts(record: AttemptsRecord): Promise<void> {
  await withDb(async (db) => {
    const tx = db.transaction(RECORDS, 'readwrite');
    tx.objectStore(RECORDS).put(record);
    await done(tx);
  });
}

/**
 * Every change to the vault record: reads it and writes it in one transaction, from what is there
 * now. `change` returns null to leave it, which is how a change refuses when the record moved on
 * since its caller read it (a PIN change in another window or an older build's tab). True when
 * written.
 */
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

/** Lets a test run code in the window between reading the vault and writing it back. */
let pauseForTests: ((step: 'rotate' | 'upgrade' | 'enrol') => Promise<void>) | null = null;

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

/** A new X-Wing seed and its public key, with the code already here. */
async function newXWing(pqc: Pqc): Promise<{ bxw: string; publicKey: string }> {
  const { publicKey, seed } = await pqc.generateSealingKey();
  try {
    return { bxw: bytesToBase64(seed), publicKey: bytesToBase64(publicKey) };
  } finally {
    seed.fill(0);
  }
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
  };
  // Rows an older build's sign-out left behind, sealed to a key that's gone.
  await clearXWingRows();
  const created = await withDb(async (db) => {
    const tx = db.transaction(RECORDS, 'readwrite');
    // add, not put: a vault another window made meanwhile stays.
    let added = false;
    const request = tx.objectStore(RECORDS).add(record);
    request.onsuccess = () => {
      added = true;
    };
    request.onerror = (event) => event.preventDefault();
    await done(tx).catch(() => undefined);
    return added;
  });
  if (!created) throw new VaultExistsError();
  await writeAttempts({ id: ATTEMPTS_ID, failures: 0, blockedUntil: 0 });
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
  await writeAttempts({ id: ATTEMPTS_ID, failures, blockedUntil: now + waitAfter(failures) });
  let raw: Uint8Array;
  try {
    const key = fromMain ?? await keyFromPin(pin, vault.pin.salt, vault.pin.iterations);
    raw = await open(key, { iv: vault.pin.iv, data });
  } catch {
    throw new WrongPinError();
  }
  await writeAttempts({ id: ATTEMPTS_ID, failures: 0, blockedUntil: 0 });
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
      await updateVault((current) => (wrapTag(current.pin) === wrapTag(vault.pin) ? { ...current, pin: wrap } : null));
    } catch {
      // Tried again at the next right PIN.
    }
  }
  await getDesktopBridge()?.appLock?.prove(await mainProof(raw)).catch(() => false);
}

/** How long a PIN change waits for the X-Wing code to make the new key; without it the next unlock does. */
const PIN_CHANGE_CODE_WAIT_MS = 10_000;
const ROTATE_ATTEMPTS = 3;

/**
 * A new PIN takes a new lock key. The record under the old PIN can stay in the browser's own files
 * long after it was overwritten, and with the same key under it the old PIN would go on opening
 * everything. For the same reason the sealing keys are new too: an old copy of the record and the
 * old PIN open nothing sealed after the change. The keys they replace stay, under the new lock key,
 * until the rows sealed to them are opened. A passkey's wrap is under the old key and only its
 * authenticator could make a new one, so it goes. So does Windows Hello's: the caller asks Hello for
 * a new one. The old key waits under the new one for the store keys to move over.
 */
export async function rotateVaultKey(newPin: string, oldRaw: Uint8Array, newRaw: Uint8Array = randomBytes(32)): Promise<Uint8Array> {
  if (pinIsObvious(newPin)) throw new ObviousPinError();
  if (!(await readVault())) throw new WrongPinError();
  const oldKey = await importAes(oldRaw);
  const newKey = await importAes(newRaw);
  // Once: with main's secret it is a counted trip through main.
  const pin = await pinWrapOf(newPin, newRaw);
  const previous = await seal(newKey, oldRaw);
  const pqc = sealingNow() ?? await withDeadline(preloadSealing(), PIN_CHANGE_CODE_WAIT_MS);
  for (let attempt = 0; attempt < ROTATE_ATTEMPTS; attempt += 1) {
    const vault = await readVault();
    if (!vault?.sealing) throw new WrongPinError();
    // A P-256 wrap that doesn't open under the old lock key means another PIN change won.
    const old = await unwrapSecrets(oldKey, vault.sealing);
    const p256 = await newP256Pair();
    const xwing = pqc ? await newXWing(pqc) : null;
    const retired = [...(old.bret ?? []), { jwk: bareJwk(old), ...(old.bxw ? { bxw: old.bxw } : {}) }];
    const secrets: SealingSecrets = { ...p256.privateJwk, ...(xwing ? { bxw: xwing.bxw } : {}), bret: retired };
    const sealing = { publicKey: p256.publicKey, privateKey: await wrapSecrets(newKey, secrets) };
    await pauseForTests?.('rotate');
    const written = await updateVault((current) => {
      // Another window changed the keys since the read: start over from what it wrote.
      if (wrapTag(current.sealing?.privateKey) !== wrapTag(vault.sealing!.privateKey)) return null;
      const { prf: _gone, hello: _helloGone, sealingV2: _v2, ...rest } = current;
      return { ...rest, pin, sealing, ...(xwing ? { sealingV2: { alg: ALG_XWING, publicKey: xwing.publicKey } } : {}), previous };
    });
    if (written) {
      // Rows an older build would read are moved to the new P-256 key, so going back a release
      // after this change loses none of them. X-Wing rows stay: the retired seed opens them.
      await resealP256Rows(old, p256.publicKey).catch(() => {});
      return newRaw;
    }
  }
  throw new VaultChangedError();
}

/** P-256 rows opened with the old key and sealed again to the new one; added before the old go. */
async function resealP256Rows(old: SealingSecrets, publicKey: JsonWebKey): Promise<void> {
  const rows = (await rowsIn('legacy')).filter((row) => isLegacySealedAnswer(row.sealed));
  if (rows.length === 0) return;
  const key = await importLegacyPrivateKey(bareJwk(old));
  const moved: number[] = [];
  for (const row of rows) {
    try {
      const value = await openLegacySealed<unknown>(key, row.sealed);
      await addRow('legacy', { sealed: await sealLegacy(publicKey, value), ...(row.local ? { local: row.local } : {}), at: row.at ?? 0 });
      moved.push(row.id!);
    } catch {
      // Sealed to another key: stays for the keys that open it.
    }
  }
  await deleteRows('legacy', moved);
}

/** The lock key from before a changed PIN, if the store keys haven't all moved over. `tag` names that wrap. */
export async function openVaultPrevious(lockKey: CryptoKey): Promise<{ raw: Uint8Array; tag: string } | null> {
  const vault = await readVault();
  return vault?.previous ? { raw: await open(lockKey, vault.previous), tag: wrapTag(vault.previous) } : null;
}

/** Only the previous key that was moved from: one a newer PIN change left there stays. */
export async function clearVaultPrevious(tag: string): Promise<void> {
  await updateVault((current) => {
    if (!current.previous || wrapTag(current.previous) !== tag) return null;
    const { previous: _done, ...rest } = current;
    return rest;
  });
}

/**
 * A way in wraps the lock key whose bytes the caller holds. It's written only while that is the
 * vault's lock key: after a PIN change elsewhere, the old key under a passkey would open nothing
 * and would undo nothing, but it must not be written either.
 */
async function addWayIn(raw: Uint8Array, change: (current: VaultRecord) => VaultRecord): Promise<void> {
  const vault = await readVault();
  if (!vault?.sealing) throw new Error('The app lock is not set up');
  await unwrapSecrets(await importAes(raw), vault.sealing).catch(() => {
    throw new VaultChangedError();
  });
  await pauseForTests?.('enrol');
  const written = await updateVault((current) => (wrapTag(current.sealing?.privateKey) === wrapTag(vault.sealing!.privateKey) ? change(current) : null));
  if (!written) throw new VaultChangedError();
}

/** The passkey's way in. `prfOutput` is what the authenticator gave for `salt`. */
export async function addVaultPrf(raw: Uint8Array, credentialId: Uint8Array, salt: Uint8Array, prfOutput: ArrayBuffer | Uint8Array): Promise<void> {
  const prf = { credentialId, salt, ...(await seal(await keyFromPrf(prfOutput), raw)) };
  await addWayIn(raw, (current) => ({ ...current, prf }));
}

export async function removeVaultPrf(): Promise<void> {
  await updateVault((current) => {
    if (!current.prf) return null;
    const { prf: _gone, ...rest } = current;
    return rest;
  });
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
  await updateVault((current) => {
    if (!current.hello) return null;
    const { hello: _gone, ...rest } = current;
    return rest;
  });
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

/**
 * With the lock key and the X-Wing code here (the controller calls it once the code has loaded):
 * a vault an older build made gets its X-Wing seed, inside the P-256 wrap, and its public key; one
 * whose public key doesn't belong to its seed gets a new pair, the old seed kept as retired. A lock
 * key that doesn't open the wrap is an old one (the PIN changed meanwhile) and changes nothing, and
 * the write is refused when the wrap changed since the read.
 */
export async function upgradeVaultSealing(lockKey: CryptoKey): Promise<'created' | 'replaced' | 'unchanged'> {
  const pqc = sealingNow();
  if (!pqc) return 'unchanged';
  const vault = await readVault();
  if (!vault?.sealing) return 'unchanged';
  const secrets = await unwrapSecrets(lockKey, vault.sealing).catch(() => null);
  if (!secrets) return 'unchanged';
  if (secrets.bxw && vault.sealingV2) {
    const seed = base64ToBytes(secrets.bxw);
    const recipient = await pqc.recipientFromSeed(seed).catch(() => null);
    seed.fill(0);
    if (recipient && bytesToBase64(recipient.publicKey) === vault.sealingV2.publicKey) return 'unchanged';
  }
  const xwing = await newXWing(pqc);
  const retired = secrets.bxw ? [...(secrets.bret ?? []), { bxw: secrets.bxw }] : secrets.bret;
  const privateKey = await wrapSecrets(lockKey, { ...bareJwk(secrets), bxw: xwing.bxw, ...(retired ? { bret: retired } : {}) });
  await pauseForTests?.('upgrade');
  const written = await updateVault((current) => {
    if (wrapTag(current.sealing?.privateKey) !== wrapTag(vault.sealing!.privateKey)) return null;
    return { ...current, sealing: { ...current.sealing!, privateKey }, sealingV2: { alg: ALG_XWING, publicKey: xwing.publicKey } };
  });
  if (!written) return 'unchanged';
  return secrets.bxw ? 'replaced' : 'created';
}

// ---- The notice after a lock that fell back to P-256 ----

/** True when the last lock sealed something with P-256 for want of the X-Wing code. */
export async function classicalSealNoticeDue(): Promise<boolean> {
  return (await readVault())?.classicalSeal?.reason === 'code-missing';
}

/** After the notice was shown, or when there's nothing to tell (`no-key`). */
export async function clearClassicalSeal(): Promise<void> {
  await updateVault((current) => {
    if (!current.classicalSeal) return null;
    const { classicalSeal: _seen, ...rest } = current;
    return rest;
  });
}

// ---- The sealing code ----

/**
 * Sealing to X-Wing needs code that loads on demand (lib/pqc). It's loaded when app lock is
 * switched on, whenever the app opens with the lock on and when a page starts locked, and kept for
 * the page's life; a failed load is tried again when the browser is back online, and a loaded one
 * is offered to the service worker to keep (offline starts). A lock never waits for it: without it
 * a lock seals with P-256, which needs nothing loaded, and the next unlock says so. An unlock opens
 * what it can at once and the X-Wing rows once the code is here.
 */
let loadedPqc: Pqc | null = null;
let sealingLoad: Promise<Pqc> | null = null;
let retryArmed = false;
let resolveLoaded: ((pqc: Pqc) => void) | null = null;
let loaded = new Promise<Pqc>((resolve) => {
  resolveLoaded = resolve;
});

/** The code, if it's here now. Never waits. */
export function sealingNow(): Pqc | null {
  return loadedPqc;
}

/** Resolves once the code has loaded, however many tries that takes. */
export function whenSealingLoaded(): Promise<Pqc> {
  return loaded;
}

export function preloadSealing(): Promise<Pqc | null> {
  if (loadedPqc) return Promise.resolve(loadedPqc);
  sealingLoad ??= loadPqc().then(async (pqc) => {
    await pqc.warmUp();
    loadedPqc = pqc;
    resolveLoaded?.(pqc);
    keepSealingCodeOffline();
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

async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The chunks that just loaded the code, handed to the service worker to keep in a cache of its own
 * (public/sw.js, "kept code"), so a page that starts offline, or on a network that hangs, has them.
 */
function keepSealingCodeOffline(): void {
  try {
    const worker = typeof navigator !== 'undefined' ? navigator.serviceWorker?.controller : null;
    if (!worker || typeof performance === 'undefined') return;
    const urls = performance.getEntriesByType('resource')
      .map((entry) => entry.name)
      .filter((name) => /\/_next\/static\/chunks\/[^?#]+\.js$/.test(new URL(name, location.href).pathname));
    if (urls.length > 0) worker.postMessage({ type: 'keep-code', purpose: 'app-lock-sealing', urls });
  } catch {
    // No worker, no list: the code loads from the network next time.
  }
}

/** Test only: the module as a new page has it. */
export function resetSealingCodeForTests(): void {
  loadedPqc = null;
  sealingLoad = null;
  loaded = new Promise<Pqc>((resolve) => {
    resolveLoaded = resolve;
  });
}

// ---- Sealing while locking ----

type RowStore = 'legacy' | 'xwing';

/** X-Wing when the vault has a key and the code is here; P-256 otherwise, without waiting. */
async function sealForVault(vault: VaultRecord, value: unknown): Promise<{ store: RowStore; sealed: SealedAnswer }> {
  const pqc = sealingNow();
  if (vault.sealingV2 && pqc) return { store: 'xwing', sealed: await pqc.sealJson(base64ToBytes(vault.sealingV2.publicKey), SEAL_PURPOSE, value) };
  if (!vault.sealing) throw new Error('Nothing in the vault to seal with');
  void preloadSealing();
  const reason: ClassicalSeal['reason'] = vault.sealingV2 ? 'code-missing' : 'no-key';
  await updateVault((current) => (current.classicalSeal?.reason === 'code-missing' ? null : { ...current, classicalSeal: { at: Date.now(), reason } })).catch(() => false);
  return { store: 'legacy', sealed: await sealLegacy(vault.sealing.publicKey, value) };
}

// ---- The rows ----

interface SealedRow {
  id?: number;
  /** P-256 in `sealed` (the vault's database), a `SealedBox` in the X-Wing database. */
  sealed: SealedAnswer;
  /** The localStorage key this came out of. No key: a draft. */
  local?: string;
  /** When it was sealed (ms). Rows from older builds have none. */
  at?: number;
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

/** The keys a vault's rows may be sealed to: the current ones first, then those a PIN change retired. */
async function rowKeys(secrets: SealingSecrets, pqc: Pqc | null) {
  const jwks = [bareJwk(secrets), ...(secrets.bret ?? []).flatMap((entry) => (entry.jwk ? [entry.jwk] : []))];
  const p256 = (await Promise.all(jwks.map((jwk) => importLegacyPrivateKey(jwk).catch(() => null)))).filter((key): key is CryptoKey => key !== null);
  const seeds = [secrets.bxw, ...(secrets.bret ?? []).map((entry) => entry.bxw)].filter((seed): seed is string => typeof seed === 'string');
  const recipients = pqc ? await Promise.all(seeds.map(async (text) => {
    const seed = base64ToBytes(text);
    try {
      return await pqc.recipientFromSeed(seed);
    } finally {
      seed.fill(0);
    }
  })) : null;
  return { p256, recipients };
}

/**
 * Opens the rows `pick` chooses with the lock key, hands the values to `deliver`, and only then takes
 * off what it opened and what failed under every key it holds; a row of a version or algorithm this
 * build doesn't know stays for a build that does. X-Wing rows wait while the X-Wing code isn't here
 * (the caller opens them once it is). A lock key that doesn't open the keys throws before any row
 * is touched; `deliver` throwing deletes nothing. A delete that fails leaves its rows for the next
 * opening, which at worst delivers them twice. Values come oldest first, so the newest copy of a
 * stored value is put back last.
 */
async function openRows<T>(lockKey: CryptoKey, pick: (row: SealedRow) => boolean, deliver: (opened: Array<{ row: SealedRow; value: T }>) => void | Promise<void>): Promise<Array<{ row: SealedRow; value: T }>> {
  const vault = await readVault();
  if (!vault?.sealing) return [];
  const pqc = sealingNow();
  const p256Rows = (await rowsIn('legacy')).filter((row) => pick(row) && isLegacySealedAnswer(row.sealed));
  const xwingRows = pqc ? (await rowsIn('xwing')).filter((row) => pick(row) && isKnownSealFormat(row.sealed)) : [];
  if (p256Rows.length === 0 && xwingRows.length === 0) return [];
  const secrets = await unwrapSecrets(lockKey, vault.sealing);
  const keys = await rowKeys(secrets, pqc);

  const out: Array<{ row: SealedRow; value: T }> = [];
  const doneLegacy: number[] = [];
  const doneXWing: number[] = [];
  for (const row of p256Rows) {
    for (const key of keys.p256) {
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
    for (const recipient of keys.recipients ?? []) {
      try {
        out.push({ row, value: await pqc!.openJson<T>(recipient, row.sealed as SealedBox, SEAL_PURPOSE) });
        break;
      } catch {
        // As above.
      }
    }
    doneXWing.push(row.id!);
  }
  out.sort((a, b) => (a.row.at ?? 0) - (b.row.at ?? 0));
  await deliver(out);
  await deleteRows('legacy', doneLegacy).catch(() => {});
  await deleteRows('xwing', doneXWing).catch(() => {});
  await forgetRetiredKeys(lockKey, vault).catch(() => {});
  return out;
}

/** Keys a PIN change retired go once no row of a known format is left for them in either database. */
async function forgetRetiredKeys(lockKey: CryptoKey, vault: VaultRecord): Promise<void> {
  if (!vault.sealing) return;
  const secrets = await unwrapSecrets(lockKey, vault.sealing);
  if (!secrets.bret) return;
  const left = (await rowsIn('legacy')).some((row) => isLegacySealedAnswer(row.sealed)) || (await rowsIn('xwing')).some((row) => isKnownSealFormat(row.sealed));
  if (left) return;
  const privateKey = await wrapSecrets(lockKey, { ...bareJwk(secrets), ...(secrets.bxw ? { bxw: secrets.bxw } : {}) });
  await updateVault((current) => (wrapTag(current.sealing?.privateKey) === wrapTag(vault.sealing!.privateKey) ? { ...current, sealing: { ...current.sealing!, privateKey } } : null));
}

// ---- Drafts a locking window couldn't save ----

/** Works in any tab, with no key: the public half is enough to seal. */
export async function sealDraft(state: unknown): Promise<boolean> {
  const vault = await readVault();
  if (!vault) return false;
  const { store, sealed } = await sealForVault(vault, state);
  await addRow(store, { sealed, at: Date.now() });
  return true;
}

/** Only with the lock key's bytes. `deliver` takes the drafts before they come off the list. */
export async function openSealedDrafts(lockKey: CryptoKey, deliver: (drafts: unknown[]) => void | Promise<void> = () => {}): Promise<unknown[]> {
  return (await openRows<unknown>(lockKey, (row) => !row.local, (opened) => deliver(opened.map(({ value }) => value)))).map(({ value }) => value);
}

// ---- Stores that name people, taken out of plain storage while locked ----

/** Only the newest copy of a key stays. False with no vault to seal for. */
export async function sealLocal(key: string, value: string): Promise<boolean> {
  const vault = await readVault();
  if (!vault) return false;
  const { store, sealed } = await sealForVault(vault, value);
  const id = await addRow(store, { sealed, local: key, at: Date.now() });
  // The new copy first, then the older ones: a stop in between leaves two copies, never none.
  for (const which of ['legacy', 'xwing'] as const) {
    const older = (await rowsIn(which)).filter((row) => row.local === key && !(which === store && row.id === id));
    await deleteRows(which, older.map((row) => row.id!));
  }
  return true;
}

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

/** A wipe: sealed text can't be told apart by account, and a device told to remove it keeps none. */
export async function clearSealed(): Promise<void> {
  if (!(await vaultExists())) return;
  await inRows('legacy', 'readwrite', (store) => store.clear());
  await clearXWingRows();
}

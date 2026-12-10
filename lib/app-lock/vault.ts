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
import { importLegacyPrivateKey, openLegacySealed, sealLegacy, type SealedAnswer } from '@/lib/popout/sealed';
import { ALG_XWING, type SealedBox } from '@/lib/pqc/ids';
import { bitsFromPin, keyFromHello, keyFromPin, keyFromPinStep, keyFromPrf, mainProof, ObviousPinError, open, PBKDF2_ITERATIONS, pinIsObvious, randomBytes, seal, type WrappedBytes } from './crypto';

export { VAULT_DB };
const DB_VERSION = 1;
const RECORDS = 'records';
const SEALED = 'sealed';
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
   * `p256-aesgcm`, read only: what rows sealed before X-Wing need, and what a tab still running
   * an older build seals with (it reads only this field). Goes at an unlock that finds no row
   * sealed with it, after the one that made `sealingV2`.
   */
  sealing?: LegacySealing;
  /** For sealing drafts in tabs with no key: anyone may seal, only the lock key opens. */
  sealingV2?: XWingSealing;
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
}

const SEAL_PURPOSE = 'bulwark-app-lock-seal-v2';

type Pqc = typeof import('@/lib/pqc/seal');

/** lib/pqc stays out of the boot chunks: it loads when the app locks or unlocks with app lock on. */
function loadPqc(): Promise<Pqc> {
  return import('@/lib/pqc/seal');
}

/** A new X-Wing pair, the seed under the lock key. */
async function newXWingSealing(lockKey: CryptoKey): Promise<XWingSealing> {
  const { publicKey, seed } = await (await loadPqc()).generateSealingKey();
  try {
    return { alg: ALG_XWING, publicKey: bytesToBase64(publicKey), privateKey: await seal(lockKey, seed) };
  } finally {
    seed.fill(0);
  }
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
  const record: VaultRecord = {
    id: VAULT_ID,
    pin: await pinWrapOf(pin, raw),
    sealingV2: await newXWingSealing(lockKey),
  };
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
  const vault = await readVault();
  if (!vault) throw new WrongPinError();
  const importAes = (raw: Uint8Array) => crypto.subtle.importKey('raw', raw.slice().buffer as ArrayBuffer, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const oldKey = await importAes(oldRaw);
  const newKey = await importAes(newRaw);
  const { prf: _gone, hello: _helloGone, sealing: _sealing, sealingV2: _sealingV2, ...rest } = vault;
  // Both keys while both exist: rows sealed with either still open under the new lock key.
  const rewrap = async (wrapped: WrappedBytes): Promise<WrappedBytes> => {
    const plain = await open(oldKey, wrapped);
    try {
      return await seal(newKey, plain);
    } finally {
      plain.fill(0);
    }
  };
  const sealing = vault.sealing && { ...vault.sealing, privateKey: await rewrap(vault.sealing.privateKey) };
  const sealingV2 = vault.sealingV2 && { ...vault.sealingV2, privateKey: await rewrap(vault.sealingV2.privateKey) };
  await writeRecord({
    ...rest,
    pin: await pinWrapOf(newPin, newRaw),
    ...(sealing ? { sealing } : {}),
    ...(sealingV2 ? { sealingV2 } : {}),
    previous: await seal(newKey, oldRaw),
  });
  return newRaw;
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
  await new Promise<void>((resolve) => {
    try {
      const request = indexedDB.deleteDatabase(VAULT_DB);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

// ---- Drafts a locking window couldn't save ----

interface SealedRow {
  id?: number;
  /** A `SealedBox` (X-Wing) or, from before X-Wing or a vault not yet moved to it, P-256. */
  sealed: SealedAnswer;
  /** The localStorage key this came out of. No key: a draft. */
  local?: string;
}

/** Rows that need the P-256 key: no version named. */
function isLegacyRow(row: SealedRow): boolean {
  return !row.sealed || (row.sealed as { v?: unknown }).v === undefined;
}

function sealedRows(): Promise<SealedRow[]> {
  return withDb((db) => promisify(db.transaction(SEALED, 'readonly').objectStore(SEALED).getAll())) as Promise<SealedRow[]>;
}

async function deleteSealedRows(rows: SealedRow[]): Promise<void> {
  if (rows.length === 0) return;
  await withDb(async (db) => {
    const tx = db.transaction(SEALED, 'readwrite');
    for (const row of rows) tx.objectStore(SEALED).delete(row.id!);
    await done(tx);
  });
}

/**
 * Opens rows with the lock key. A row naming a version opens only with the X-Wing key, a row
 * naming none only with the P-256 key, while the vault still has one. The keys the rows need are
 * unwrapped first, so a wrong lock key throws before any row is touched.
 */
async function openerFor(lockKey: CryptoKey, vault: VaultRecord, rows: SealedRow[]) {
  const needsLegacy = rows.some(isLegacyRow);
  const needsXWing = rows.some((row) => !isLegacyRow(row));
  const unwrapXWing = async (sealingV2: XWingSealing) => {
    const seed = await open(lockKey, sealingV2.privateKey);
    try {
      const pqc = await loadPqc();
      return { pqc, recipient: await pqc.recipientFromSeed(seed) };
    } finally {
      seed.fill(0);
    }
  };
  const unwrapLegacy = async (sealing: LegacySealing) =>
    importLegacyPrivateKey(JSON.parse(new TextDecoder().decode(await open(lockKey, sealing.privateKey))) as JsonWebKey);
  const xwing = needsXWing && vault.sealingV2 ? await unwrapXWing(vault.sealingV2) : null;
  const legacy = needsLegacy && vault.sealing ? await unwrapLegacy(vault.sealing) : null;
  return async <T>(sealed: SealedAnswer): Promise<T> => {
    if (!isLegacyRow({ sealed })) {
      if (!xwing) throw new Error('No X-Wing key in the vault');
      return xwing.pqc.openJson<T>(xwing.recipient, sealed as SealedBox, SEAL_PURPOSE);
    }
    if (!legacy) throw new Error('No P-256 key in the vault');
    return openLegacySealed<T>(legacy, sealed);
  };
}

/** With the X-Wing key when the vault has one; a vault not yet moved over has only P-256. */
async function sealForVault(vault: VaultRecord, value: unknown): Promise<SealedAnswer> {
  if (vault.sealingV2) return (await loadPqc()).sealJson(base64ToBytes(vault.sealingV2.publicKey), SEAL_PURPOSE, value);
  if (vault.sealing) return sealLegacy(vault.sealing.publicKey, value);
  throw new Error('The vault has no sealing key');
}

/**
 * At an unlock, with the lock key: a vault from before X-Wing gets its X-Wing key, and the P-256
 * key goes at a later unlock that finds no row needing it. Not at the unlock that made the X-Wing
 * key: a tab still running an older build reads only the P-256 key and seals with it until it
 * reloads. Any window that unlocks may call this; each change re-reads the record in its own
 * transaction, so two windows can't both make a key.
 */
export async function upgradeVaultSealing(lockKey: CryptoKey): Promise<'created' | 'dropped-legacy' | 'unchanged'> {
  const vault = await readVault();
  if (!vault) return 'unchanged';
  if (!vault.sealingV2) {
    const sealingV2 = await newXWingSealing(lockKey);
    return (await updateVault((current) => (current.sealingV2 ? null : { ...current, sealingV2 }))) ? 'created' : 'unchanged';
  }
  if (!vault.sealing || (await sealedRows()).some(isLegacyRow)) return 'unchanged';
  const dropped = await updateVault((current) => {
    if (!current.sealing || !current.sealingV2) return null;
    const { sealing: _gone, ...rest } = current;
    return rest;
  });
  return dropped ? 'dropped-legacy' : 'unchanged';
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

/** Works in any tab, with no key: the public half is enough to seal. */
export async function sealDraft(state: unknown): Promise<boolean> {
  const vault = await readVault();
  if (!vault) return false;
  const sealed = await sealForVault(vault, state);
  await withDb(async (db) => {
    const tx = db.transaction(SEALED, 'readwrite');
    tx.objectStore(SEALED).add({ sealed } satisfies SealedRow);
    await done(tx);
  });
  return true;
}

/** Only with the lock key's bytes. Takes the drafts off the list. */
export async function openSealedDrafts(lockKey: CryptoKey): Promise<unknown[]> {
  const vault = await readVault();
  if (!vault) return [];
  const rows = (await sealedRows()).filter((row) => !row.local);
  if (rows.length === 0) return [];
  const openRow = await openerFor(lockKey, vault, rows);
  const out: unknown[] = [];
  for (const row of rows) {
    try {
      out.push(await openRow(row.sealed));
    } catch {
      // Sealed under an older key: nothing can read it, and it must not block the rest.
    }
  }
  await deleteSealedRows(rows);
  return out;
}

// ---- Stores that name people, taken out of plain storage while locked ----

/** Only the newest copy of a key stays. False with no vault to seal for. */
export async function sealLocal(key: string, value: string): Promise<boolean> {
  const vault = await readVault();
  if (!vault) return false;
  const sealed = await sealForVault(vault, value);
  const older = (await sealedRows()).filter((row) => row.local === key);
  await deleteSealedRows(older);
  await withDb(async (db) => {
    const tx = db.transaction(SEALED, 'readwrite');
    tx.objectStore(SEALED).add({ sealed, local: key } satisfies SealedRow);
    await done(tx);
  });
  return true;
}

/** With the lock key. What's opened comes off the list: the caller puts it back in storage. */
export async function openSealedLocal(lockKey: CryptoKey): Promise<Array<[string, string]>> {
  const vault = await readVault();
  if (!vault) return [];
  const rows = (await sealedRows()).filter((row) => row.local);
  if (rows.length === 0) return [];
  const openRow = await openerFor(lockKey, vault, rows);
  const out: Array<[string, string]> = [];
  for (const row of rows) {
    try {
      out.push([row.local!, await openRow<string>(row.sealed)]);
    } catch {
      // As with a draft above.
    }
  }
  await deleteSealedRows(rows);
  return out;
}

export async function countSealed(): Promise<number> {
  if (!(await vaultExists())) return 0;
  return (await sealedRows()).length;
}

/** A wipe: sealed text can't be told apart by account, and a device told to remove it keeps none. */
export async function clearSealed(): Promise<void> {
  if (!(await vaultExists())) return;
  await withDb(async (db) => {
    const tx = db.transaction(SEALED, 'readwrite');
    tx.objectStore(SEALED).clear();
    await done(tx);
  });
}

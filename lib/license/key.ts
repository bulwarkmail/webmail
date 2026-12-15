import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { ALG_ED25519, ALG_MLDSA65_ED25519, SIGNATURE_CONTEXTS } from '@/lib/pqc/ids';
import { MAX_LICENSE_TEXT_LENGTH, type License, type LicenseValidity, type LicenseVerifyFailure, type LicenseVerifyResult } from './types';

/**
 * A licence is one line of text, in one of two formats:
 *
 *   BWL1.<key id>.<payload>.<signature>   Ed25519, a 64-byte signature
 *   BWL2.<key id>.<payload>.<signature>   mldsa65-ed25519: ML-DSA-65 and Ed25519 as
 *                                         one RFC 10073 composite (lib/pqc), a
 *                                         3373-byte signature; both halves must verify
 *
 * The payload is the licence as JSON and the signature is over the ASCII of
 * everything before its dot, both base64url. A BWL2 signature is made for
 * one use, the context `bulwark-licence-v1`, and its parts must be canonical
 * base64url. The key id names one key and the key names its algorithm: a
 * BWL1 licence verifies only under an Ed25519 key, a BWL2 licence only under
 * a hybrid key, and a prefix this version doesn't know is never read as
 * either. It is checked offline against the public keys below; nothing is
 * asked of a server. A licence file may carry `#` comment lines around it
 * for people to read.
 */
export const LICENSE_FORMATS = {
  BWL1: { alg: ALG_ED25519, maxLength: 8192 },
  // The largest payload parsePayload takes (50 host names of 253 characters, 50 entitlements, a
  // customer name of escaped characters) is about 22 KB as base64url; the signature adds 4.5 KB.
  BWL2: { alg: ALG_MLDSA65_ED25519, maxLength: MAX_LICENSE_TEXT_LENGTH },
} as const;

export type LicenseFormat = keyof typeof LICENSE_FORMATS;
export type LicenseKeyAlg = (typeof LICENSE_FORMATS)[LicenseFormat]['alg'];


export interface TrustedKey {
  kid: string;
  alg: LicenseKeyAlg;
  /**
   * Base64: for `ed25519` the raw 32-byte public key, for `mldsa65-ed25519`
   * the 1984-byte composite public key (ML-DSA-65, then Ed25519).
   */
  publicKey: string;
}

/**
 * The licence server's signing keys. Several can be listed, so a key can be
 * replaced while licences signed with the old one stay valid.
 *
 * Rules for this list (lib/license/__tests__/key.test.ts checks them):
 * - A key id names one key, for good: never reuse one, not even for another
 *   algorithm.
 * - `2026-1` is the Ed25519 key of BWL1 licences. It stays until the last
 *   BWL1 licence has ended: BWL1 licences are accepted until their
 *   validUntil.
 * - `2027-1` is the hybrid key of BWL2 licences, made offline by the owner
 *   with the licensing service's `npm run keygen:hybrid`. Its line goes here
 *   as that script prints it:
 *     { kid: '2027-1', alg: 'mldsa65-ed25519', publicKey: '<base64, 2648 characters>' },
 *   and only the real key, never a placeholder. Until it is here, this build
 *   verifies BWL2 licences only under a key from BULWARK_LICENSE_PUBLIC_KEYS
 *   and tells the admin that the licence needs a newer version of Bulwark.
 * - When `2027-1` is pinned, set BWL1_ACCEPTED_UNTIL below in the same
 *   release (the owner picks the date then).
 */
export const BUILT_IN_KEYS: readonly TrustedKey[] = [
  { kid: '2026-1', alg: 'ed25519', publicKey: 'a9IQI0idXu9+xGcWfzywuVh9ODOvXgEgy7WIT07Whyo=' },
];

/**
 * The last day a BWL1 licence may run to, as `YYYY-MM-DD`, or null for no limit. A BWL1 licence
 * whose validUntil lies after the end of that day (24:00 UTC) is refused: whoever holds the
 * Ed25519 key `2026-1` could otherwise mint BWL1 licences with any end date for as long as
 * `2026-1` is trusted. Set it together with the `2027-1` pin, to the last day the licence server
 * hands BWL1 to webmails that read BWL2 plus the longest licence term with its grace days, and
 * not before the latest end of a hand-issued BWL1 licence. This version sends the date with every
 * sync and activation, and the licence server applies it; set the licensing service's
 * BWL1_ACCEPTED_UNTIL to the same date for its portal and mail. An installed BWL1 licence past it
 * still identifies the installation to the sync, which brings the BWL2 licence.
 */
const BWL1_ACCEPTED_UNTIL_SETTING: string | null = null;

/** Whether `value` is a real day written as `YYYY-MM-DD`, the only form the cut-off takes. */
export function isBwl1CutoffDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/**
 * The cut-off as it is used. A value that isn't a date fails loudly in development and tests. In
 * a production build it counts as unset, with an error in the log: the strictest reading (refuse
 * every BWL1) would lock out every customer whose valid licence is a BWL1, offline ones included.
 */
export function checkedBwl1Cutoff(
  value: string | null,
  production: boolean = process.env.NODE_ENV === 'production',
  report: (message: string) => void = (message) => console.error(message),
): string | null {
  if (value === null || isBwl1CutoffDate(value)) return value;
  const message = `BWL1_ACCEPTED_UNTIL in lib/license/key.ts must be null or a date as YYYY-MM-DD, not ${JSON.stringify(value)}`;
  if (!production) throw new Error(message);
  report(`${message}; no BWL1 cut-off applies until it is fixed`);
  return null;
}

export const BWL1_ACCEPTED_UNTIL: string | null = checkedBwl1Cutoff(BWL1_ACCEPTED_UNTIL_SETTING);

/** The cut-off this version sends to the licence server. */
export function bwl1Cutoff(): string | null {
  return BWL1_ACCEPTED_UNTIL;
}

/**
 * Whether this build's cut-off setting isn't a date. Only a production build gets this far with
 * one (development and tests stop at load); the admin page then says so, since only a release
 * can fix it.
 */
export function bwl1CutoffSettingDamaged(setting: string | null = BWL1_ACCEPTED_UNTIL_SETTING): boolean {
  return setting !== null && !isBwl1CutoffDate(setting);
}

const KID = /^[A-Za-z0-9_-]{1,32}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;
const LICENSE_ID = /^lic_[A-Za-z0-9]{8,40}$/;
const PLAN = /^[a-z0-9-]{1,40}$/;
const ENTITLEMENT = /^[a-z0-9-]{1,40}$/;
const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
/** A prefix of a licence format this version doesn't know yet, such as a later BWL3. */
const LATER_FORMAT = /^BWL[0-9]{1,3}$/;

// The fixed DER header of an Ed25519 SubjectPublicKeyInfo; the 32 key bytes follow.
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const COMPOSITE_PUBLIC_KEY_BYTES = 1952 + 32;

function isLicenseFormat(value: string): value is LicenseFormat {
  return value === 'BWL1' || value === 'BWL2';
}

function isLicenseKeyAlg(value: string): value is LicenseKeyAlg {
  return value === ALG_ED25519 || value === ALG_MLDSA65_ED25519;
}

function toKeyObject(publicKey: string): KeyObject | null {
  const raw = Buffer.from(publicKey, 'base64');
  if (raw.length !== 32) return null;
  try {
    return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
  } catch {
    return null;
  }
}

/** The bytes of a hybrid public key: canonical base64 of the right length, or null. */
function compositeKeyBytes(publicKey: string): Uint8Array | null {
  const raw = Buffer.from(publicKey, 'base64');
  if (raw.length !== COMPOSITE_PUBLIC_KEY_BYTES || raw.toString('base64') !== publicKey) return null;
  return new Uint8Array(raw);
}

/** Bytes of canonical base64url, or null: every byte string has one text only. */
function canonicalBase64url(text: string): Uint8Array | null {
  const raw = Buffer.from(text, 'base64url');
  return raw.toString('base64url') === text ? new Uint8Array(raw) : null;
}

function usableKey(key: TrustedKey): boolean {
  return key.alg === ALG_ED25519 ? !!toKeyObject(key.publicKey) : !!compositeKeyBytes(key.publicKey);
}

/**
 * Keys from BULWARK_LICENSE_PUBLIC_KEYS, comma-separated, each `kid:alg:base64`
 * with `alg` one of `ed25519` and `mldsa65-ed25519`, or `kid:base64` for an
 * Ed25519 key. For running against a licence server of your own while
 * developing. A licence they verify is shown as signed by a test key. An entry
 * with another algorithm, or a key of the wrong length, is left out.
 */
export function keysFromEnv(value: string | undefined = process.env.BULWARK_LICENSE_PUBLIC_KEYS): TrustedKey[] {
  const keys: TrustedKey[] = [];
  for (const part of (value ?? '').split(',')) {
    const fields = part.split(':').map((field) => field.trim());
    if (fields.length !== 2 && fields.length !== 3) continue;
    const [kid, alg, publicKey] = fields.length === 2 ? [fields[0], ALG_ED25519, fields[1]] : fields;
    if (!KID.test(kid) || !isLicenseKeyAlg(alg)) continue;
    const key: TrustedKey = { kid, alg, publicKey };
    if (usableKey(key)) keys.push(key);
  }
  return keys;
}

/**
 * The ids of the built-in keys. This instance sends them to the licence server,
 * which hands out a BWL2 licence only to an instance that trusts its hybrid
 * key, and a BWL1 licence to every other. Keys from BULWARK_LICENSE_PUBLIC_KEYS
 * are not sent: a test key under a real key id would make the server sign with
 * the real key, which the test key then refuses.
 */
export function trustedKeyIds(): string[] {
  return BUILT_IN_KEYS.map((key) => key.kid);
}

/** The licence line out of a pasted text or an uploaded file: comments and whitespace dropped. */
export function extractLicenseText(input: string): string {
  return input
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .join('');
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));
}

function parsePayload(raw: unknown): License | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.v !== 1) return null;
  if (typeof r.id !== 'string' || !LICENSE_ID.test(r.id)) return null;
  if (typeof r.customer !== 'string' || !r.customer.trim() || r.customer.length > 200) return null;
  if (typeof r.plan !== 'string' || !PLAN.test(r.plan)) return null;
  if (r.seats !== null && (typeof r.seats !== 'number' || !Number.isInteger(r.seats) || r.seats < 1 || r.seats > 10_000_000)) return null;
  if (!Array.isArray(r.hosts) || r.hosts.length > 50) return null;
  if (!r.hosts.every((h) => typeof h === 'string' && HOST.test(h))) return null;
  if (!Array.isArray(r.entitlements) || r.entitlements.length > 50) return null;
  if (!r.entitlements.every((e) => typeof e === 'string' && ENTITLEMENT.test(e))) return null;
  if (!isIsoDate(r.issuedAt) || !isIsoDate(r.validFrom) || !isIsoDate(r.validUntil)) return null;
  if (Date.parse(r.validFrom) >= Date.parse(r.validUntil)) return null;
  return {
    v: 1,
    id: r.id,
    customer: r.customer.trim(),
    plan: r.plan,
    seats: r.seats,
    hosts: r.hosts as string[],
    entitlements: r.entitlements as string[],
    issuedAt: r.issuedAt,
    validFrom: r.validFrom,
    validUntil: r.validUntil,
  };
}

/** Whether the signature verifies under `key`, by the key's own algorithm. */
async function signatureValid(key: TrustedKey, signed: Buffer, signaturePart: string): Promise<boolean> {
  if (key.alg === ALG_ED25519) {
    const keyObject = toKeyObject(key.publicKey);
    // Canonical only: the licence server writes every signature with Node's base64url, which is.
    const signature = canonicalBase64url(signaturePart);
    if (!signature) return false;
    try {
      return !!keyObject && signature.length === 64 && verify(null, signed, keyObject, signature);
    } catch {
      return false;
    }
  }
  const publicKey = compositeKeyBytes(key.publicKey);
  const signature = canonicalBase64url(signaturePart);
  if (!publicKey || !signature) return false;
  // Loaded only for a BWL2 licence. Any failure in it is a signature that doesn't verify.
  const { verifyComposite } = await import('@/lib/pqc/signature');
  return verifyComposite(publicKey, new Uint8Array(signed), signature, SIGNATURE_CONTEXTS.licence);
}

/** The instant the given day (`YYYY-MM-DD`) ends, in UTC: the next day's midnight. */
function endOfDayUtc(day: string): number {
  return Date.parse(`${day.slice(0, 10)}T00:00:00.000Z`) + 86_400_000;
}

function failure(reason: LicenseVerifyFailure): LicenseVerifyResult {
  return { ok: false, reason };
}

/**
 * Check a licence's signature and shape. Whether it is in its validity
 * period is a separate question (licenseValidity): an expired licence still
 * verifies, so the admin page can say whose it was and when it ended.
 */
export async function verifyLicense(
  input: string,
  keys: { builtIn?: readonly TrustedKey[]; extra?: readonly TrustedKey[]; bwl1AcceptedUntil?: string | null } = {},
): Promise<LicenseVerifyResult> {
  if (typeof input !== 'string') return failure('format');
  if (input.length > MAX_LICENSE_TEXT_LENGTH) return failure('too-long');
  const text = extractLicenseText(input);
  const parts = text.split('.');
  const [prefix, kid, payloadPart, signaturePart] = parts;
  if (parts.length !== 4) return failure('format');
  if (!isLicenseFormat(prefix)) return failure(LATER_FORMAT.test(prefix) ? 'needs-update' : 'format');
  const format = LICENSE_FORMATS[prefix];
  if (input.length > format.maxLength) return failure('too-long');
  if (!KID.test(kid) || !B64URL.test(payloadPart) || !B64URL.test(signaturePart)) return failure('format');
  if (prefix === 'BWL2' && !canonicalBase64url(payloadPart)) return failure('format');

  const builtIn = keys.builtIn ?? BUILT_IN_KEYS;
  const extra = keys.extra ?? keysFromEnv();
  const builtInKey = builtIn.find((k) => k.kid === kid);
  const trusted = builtInKey ?? extra.find((k) => k.kid === kid);
  // A BWL2 licence under a key this version doesn't know: most likely the key came with a later release.
  if (!trusted) return failure(prefix === 'BWL2' ? 'needs-update' : 'unknown-key');
  // The key names the algorithm: a licence in the other format under this key id was not signed by it.
  if (trusted.alg !== format.alg) return failure('signature');

  const signed = Buffer.from(`${prefix}.${kid}.${payloadPart}`, 'ascii');
  if (!(await signatureValid(trusted, signed, signaturePart))) return failure('signature');

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
  } catch {
    return failure('payload');
  }
  const license = parsePayload(payload);
  if (!license) return failure('payload');
  const bwl1Until = keys.bwl1AcceptedUntil === undefined ? BWL1_ACCEPTED_UNTIL : keys.bwl1AcceptedUntil;
  if (prefix === 'BWL1' && bwl1Until !== null && Date.parse(license.validUntil) >= endOfDayUtc(bwl1Until)) return failure('bwl1-retired');
  return { ok: true, license, kid, testKey: !builtInKey };
}

export function licenseValidity(license: License, now: number = Date.now()): LicenseValidity {
  if (now < Date.parse(license.validFrom)) return 'not-yet-valid';
  if (now >= Date.parse(license.validUntil)) return 'expired';
  return 'active';
}

/** Whole days until the licence ends; 0 or less once it has. */
export function daysLeft(license: License, now: number = Date.now()): number {
  return Math.ceil((Date.parse(license.validUntil) - now) / 86_400_000);
}

/** Whether the licence covers `host` (a host name, a port is ignored). A licence without hosts covers any. */
export function licenseCoversHost(license: License, host: string | null | undefined): boolean {
  if (license.hosts.length === 0) return true;
  if (!host) return true; // nothing to compare with
  const name = host.trim().toLowerCase().replace(/:\d+$/, '');
  return license.hosts.some((h) => h === name);
}

/** How many users are over the licensed number; 0 when within it or the plan doesn't count. */
export function usersOverSeats(license: License, users: number): number {
  if (license.seats === null) return 0;
  return Math.max(0, users - license.seats);
}

export function hasEntitlement(license: License | null, entitlement: string): boolean {
  return !!license && license.entitlements.includes(entitlement);
}

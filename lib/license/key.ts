import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import type { License, LicenseValidity, LicenseVerifyResult } from './types';

/**
 * A licence is one line of text:
 *
 *   BWL1.<key id>.<payload>.<signature>
 *
 * The payload is the licence as JSON and the signature an Ed25519 signature
 * over everything before its dot, both base64url. It is checked offline
 * against the public keys below; nothing is asked of a server. A licence
 * file may carry `#` comment lines around it for people to read.
 */
export const LICENSE_PREFIX = 'BWL1';

/** Longest licence text taken, comments included. */
export const MAX_LICENSE_LENGTH = 8192;

export interface TrustedKey {
  kid: string;
  /** The raw 32-byte Ed25519 public key, base64. */
  publicKey: string;
}

/**
 * The licence server's signing keys. Several can be listed, so a key can be
 * replaced while licences signed with the old one stay valid.
 */
export const BUILT_IN_KEYS: readonly TrustedKey[] = [
  { kid: '2026-1', publicKey: 'a9IQI0idXu9+xGcWfzywuVh9ODOvXgEgy7WIT07Whyo=' },
];

const KID = /^[A-Za-z0-9_-]{1,32}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;
const LICENSE_ID = /^lic_[A-Za-z0-9]{8,40}$/;
const PLAN = /^[a-z0-9-]{1,40}$/;
const ENTITLEMENT = /^[a-z0-9-]{1,40}$/;
const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

// The fixed DER header of an Ed25519 SubjectPublicKeyInfo; the 32 key bytes follow.
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function toKeyObject(publicKey: string): KeyObject | null {
  const raw = Buffer.from(publicKey, 'base64');
  if (raw.length !== 32) return null;
  try {
    return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
  } catch {
    return null;
  }
}

/**
 * Keys from BULWARK_LICENSE_PUBLIC_KEYS, as `kid:base64,kid:base64`. For
 * running against a licence server of your own while developing. A licence
 * they verify is shown as signed by a test key.
 */
export function keysFromEnv(value: string | undefined = process.env.BULWARK_LICENSE_PUBLIC_KEYS): TrustedKey[] {
  const keys: TrustedKey[] = [];
  for (const part of (value ?? '').split(',')) {
    const at = part.indexOf(':');
    if (at < 1) continue;
    const kid = part.slice(0, at).trim();
    const publicKey = part.slice(at + 1).trim();
    if (KID.test(kid) && toKeyObject(publicKey)) keys.push({ kid, publicKey });
  }
  return keys;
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

/**
 * Check a licence's signature and shape. Whether it is in its validity
 * period is a separate question (licenseValidity): an expired licence still
 * verifies, so the admin page can say whose it was and when it ended.
 */
export function verifyLicense(
  input: string,
  keys: { builtIn?: readonly TrustedKey[]; extra?: readonly TrustedKey[] } = {},
): LicenseVerifyResult {
  if (typeof input !== 'string' || input.length > MAX_LICENSE_LENGTH) return { ok: false, reason: 'format' };
  const text = extractLicenseText(input);
  const parts = text.split('.');
  if (parts.length !== 4 || parts[0] !== LICENSE_PREFIX) return { ok: false, reason: 'format' };
  const [, kid, payloadPart, signaturePart] = parts;
  if (!KID.test(kid) || !B64URL.test(payloadPart) || !B64URL.test(signaturePart)) return { ok: false, reason: 'format' };

  const builtIn = keys.builtIn ?? BUILT_IN_KEYS;
  const extra = keys.extra ?? keysFromEnv();
  const builtInKey = builtIn.find((k) => k.kid === kid);
  const trusted = builtInKey ?? extra.find((k) => k.kid === kid);
  if (!trusted) return { ok: false, reason: 'unknown-key' };
  const key = toKeyObject(trusted.publicKey);
  if (!key) return { ok: false, reason: 'unknown-key' };

  const signature = Buffer.from(signaturePart, 'base64url');
  const signed = Buffer.from(`${LICENSE_PREFIX}.${kid}.${payloadPart}`, 'ascii');
  let valid = false;
  try {
    valid = signature.length === 64 && verify(null, signed, key, signature);
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: 'signature' };

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'payload' };
  }
  const license = parsePayload(payload);
  if (!license) return { ok: false, reason: 'payload' };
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

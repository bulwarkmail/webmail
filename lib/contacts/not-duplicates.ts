/**
 * Dismissed "Not a duplicate" contact pairs: compact per-pair keys, bounds,
 * item-level merging across devices, and stale-pair cleanup.
 *
 * Stored per login inside `dismissedContactDuplicates` in the user's settings
 * (never on the ContactCard itself). Each entry maps a short pair key to a
 * non-zero millisecond timestamp:
 * - positive (`+at`): the pair is marked "not a duplicate" as of `at`;
 * - negative (`-at`): the pair was unmarked (Undo, "Show again", merge, or
 *   pruned after a card disappeared) as of `at` (tombstone, kept for 90 days).
 *
 * Pair keys hash each card's stable identity separately (`<hA>.<hB>`, or
 * `<sharedTag>:<hA>.<hB>` for a shared account) so stale-pair cleanup runs in
 * O(N) over existing cards while staying short enough for Stalwart's 8 KB
 * per-entry private Inbox metadata limit.
 *
 * Free of store imports: shared by lib/contacts/merge, stores/settings-*,
 * stores/contact-store and app/api/settings/route.ts.
 */

import type { ContactCard } from '@/lib/jmap/types';
import { isRecord } from '@/lib/is-record';

/** Active (`> 0`) and tombstoned (`< 0`) dismissed pairs for one login, keyed by pair key. */
export type DismissedDuplicatePairs = Record<string, number>;

/** Dismissed pairs keyed by login account id (`AccountEntry.id`). */
export type DismissedDuplicatesByLogin = Record<string, DismissedDuplicatePairs>;

/** Maximum active dismissed pairs kept per login. */
export const MAX_DISMISSED_DUPLICATE_PAIRS = 120;
/** Maximum deletion tombstones kept per login. */
export const MAX_DISMISSED_DUPLICATE_TOMBSTONES = 40;
/** Tombstones older than 90 days are dropped, matching templates and pluginSync. */
export const DISMISSED_DUPLICATE_TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
/** Future timestamps further ahead than this are clamped to now so TTLs still end. */
const CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;
/** Hard UTF-8 byte ceiling per login so one entry always fits inside Stalwart's 8 KB metadata limit. */
export const MAX_DISMISSED_PAIRS_BYTES = 7000;

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const PAIR_KEY_RE = /^(?:[A-Za-z0-9_-]{8}:)?[A-Za-z0-9_-]{11}\.[A-Za-z0-9_-]{11}$/;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Encode `bitCount` bits from two unsigned 32-bit words as base64url (6 bits per char). */
function encodeBits(hi: number, lo: number, chars: number): string {
  // Pack 64 bits into 8 bytes (big-endian) and emit base64url characters without padding.
  const b0 = (hi >>> 24) & 0xff;
  const b1 = (hi >>> 16) & 0xff;
  const b2 = (hi >>> 8) & 0xff;
  const b3 = hi & 0xff;
  const b4 = (lo >>> 24) & 0xff;
  const b5 = (lo >>> 16) & 0xff;
  const b6 = (lo >>> 8) & 0xff;
  const b7 = lo & 0xff;
  const full =
    BASE64URL[b0 >>> 2] +
    BASE64URL[((b0 & 0x03) << 4) | (b1 >>> 4)] +
    BASE64URL[((b1 & 0x0f) << 2) | (b2 >>> 6)] +
    BASE64URL[b2 & 0x3f] +
    BASE64URL[b3 >>> 2] +
    BASE64URL[((b3 & 0x03) << 4) | (b4 >>> 4)] +
    BASE64URL[((b4 & 0x0f) << 2) | (b5 >>> 6)] +
    BASE64URL[b5 & 0x3f] +
    BASE64URL[b6 >>> 2] +
    BASE64URL[((b6 & 0x03) << 4) | (b7 >>> 4)] +
    BASE64URL[(b7 & 0x0f) << 2];
  return chars < full.length ? full.slice(0, chars) : full;
}

/**
 * Deterministic 64-bit synchronous hash (two cross-mixed 32-bit Murmur3-style
 * accumulators with full avalanche), encoded as 11 base64url characters.
 */
export function hash64(text: string): string {
  let h1 = 0x9e3779b1;
  let h2 = 0x85ebca77;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x85ebca6b);
    h1 = (h1 << 13) | (h1 >>> 19);
    h1 = Math.imul(h1, 5) + 0xe6546b64;
    h2 = Math.imul(h2 ^ (c + i), 0xc2b2ae35);
    h2 = (h2 << 15) | (h2 >>> 17);
    h2 = Math.imul(h2, 5) + 0x1b873593;
    // Cross-mix every step so all bits depend on the full input.
    h1 ^= h2 >>> 16;
    h2 ^= h1 >>> 16;
  }
  h1 ^= text.length;
  h2 ^= Math.imul(text.length, 0x9e3779b1);
  // Murmur3 fmix32 finalizer on both halves, then final cross-avalanche.
  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h1 = Math.imul(h1, 0xc2b2ae35);
  h1 ^= h1 >>> 16;

  h2 ^= h2 >>> 16;
  h2 = Math.imul(h2, 0x85ebca6b);
  h2 ^= h2 >>> 13;
  h2 = Math.imul(h2, 0xc2b2ae35);
  h2 ^= h2 >>> 16;

  h1 ^= h2;
  h2 = Math.imul(h2 ^ (h1 >>> 11), 0x85ebca6b);
  h2 ^= h2 >>> 16;
  return encodeBits(h1 >>> 0, h2 >>> 0, 11);
}

/** Short 8-char (48-bit) tag for a shared account id; empty string for the login's own books. */
export function sharedOwnerTag(sharedAccountId: string | undefined | null): string {
  const id = sharedAccountId?.trim() ?? '';
  return id ? hash64(`s:${id}`).slice(0, 8) : '';
}

/** The shared-account owner tag of a card ('' for the login's own address books). */
export function cardOwnerTag(card: Pick<ContactCard, 'isShared' | 'accountId'>): string {
  return card.isShared ? sharedOwnerTag(card.accountId) : '';
}

function stripUrnUuid(uid: string): string {
  return uid.startsWith('urn:uuid:') ? uid.slice(9) : uid;
}

/**
 * Primary stable identity of a card: its uid (without `urn:uuid:`), so moving
 * a card between address books keeps the pair key intact. Falls back to
 * `originalId || id` when a card has no uid (e.g. local-only cards).
 */
export function cardIdentityKey(card: Pick<ContactCard, 'uid' | 'originalId' | 'id'>): string {
  const uid = card.uid?.trim();
  if (uid) return `u:${stripUrnUuid(uid)}`;
  return `i:${card.originalId || card.id}`;
}

/** Fallback identity by server/local id, used only when two distinct cards share the same uid. */
export function cardFallbackIdKey(card: Pick<ContactCard, 'originalId' | 'id'>): string {
  return `i:${card.originalId || card.id}`;
}

/** Canonical deterministic ordering key for a card (used to keep conflict splits order-independent). */
export function cardCanonicalOrderKey(card: Pick<ContactCard, 'uid' | 'originalId' | 'id'>): string {
  return `${cardIdentityKey(card)}\u0000${card.originalId || card.id}\u0000${card.id}`;
}

/**
 * Compact pair key for two cards of the same owner (login + shared account),
 * or null when they belong to different owners or are the same card.
 */
export function duplicatePairKey(
  a: Pick<ContactCard, 'uid' | 'originalId' | 'id' | 'localAccountId' | 'isShared' | 'accountId'>,
  b: Pick<ContactCard, 'uid' | 'originalId' | 'id' | 'localAccountId' | 'isShared' | 'accountId'>,
): string | null {
  if ((a.localAccountId ?? '') !== (b.localAccountId ?? '')) return null;
  const sharedA = a.isShared ? (a.accountId ?? '') : '';
  const sharedB = b.isShared ? (b.accountId ?? '') : '';
  if (sharedA !== sharedB) return null;

  let keyA = cardIdentityKey(a);
  let keyB = cardIdentityKey(b);
  if (keyA === keyB) {
    // Two distinct cards carrying the same uid: distinguish by server/local id.
    keyA = cardFallbackIdKey(a);
    keyB = cardFallbackIdKey(b);
    if (keyA === keyB) return null;
  }
  const hA = hash64(keyA);
  const hB = hash64(keyB);
  const body = hA <= hB ? `${hA}.${hB}` : `${hB}.${hA}`;
  const tag = sharedOwnerTag(sharedA);
  return tag ? `${tag}:${body}` : body;
}

/** Every unordered pair key of the cards in `group`. */
export function pairsOfGroup(
  group: readonly Pick<ContactCard, 'uid' | 'originalId' | 'id' | 'localAccountId' | 'isShared' | 'accountId'>[],
): string[] {
  const keys = new Set<string>();
  for (let i = 0; i < group.length; i++) {
    for (let j = i + 1; j < group.length; j++) {
      const key = duplicatePairKey(group[i], group[j]);
      if (key) keys.add(key);
    }
  }
  return [...keys];
}

export function isValidPairKey(key: string): boolean {
  return PAIR_KEY_RE.test(key);
}

export function parsePairKey(key: string): { ownerTag: string; a: string; b: string } | null {
  if (!PAIR_KEY_RE.test(key)) return null;
  const colon = key.indexOf(':');
  const ownerTag = colon >= 0 ? key.slice(0, colon) : '';
  const body = colon >= 0 ? key.slice(colon + 1) : key;
  const dot = body.indexOf('.');
  return { ownerTag, a: body.slice(0, dot), b: body.slice(dot + 1) };
}

function nextPairStamp(previousAbs: number, now: number): number {
  return Math.max(now, previousAbs + 1);
}

/**
 * Validates and bounds one login's dismissed pairs map: drops malformed entries
 * and expired tombstones, clamps far-future clocks, and trims oldest entries
 * past the active, tombstone, or UTF-8 byte limits.
 */
export function sanitizeDismissedPairs(raw: unknown, now = Date.now()): DismissedDuplicatePairs {
  if (!isRecord(raw)) return {};
  const cutoff = now - DISMISSED_DUPLICATE_TOMBSTONE_TTL_MS;
  const maxAt = now + CLOCK_SKEW_MS;
  const active: Array<[string, number]> = [];
  const tombstones: Array<[string, number]> = [];

  for (const [key, value] of Object.entries(raw)) {
    if (!isValidPairKey(key)) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value === 0) continue;
    const abs = Math.trunc(Math.abs(value));
    if (abs <= 0) continue;
    const clamped = abs > maxAt ? now : abs;
    if (value > 0) {
      active.push([key, clamped]);
    } else if (clamped >= cutoff) {
      tombstones.push([key, -clamped]);
    }
  }

  // Newest entries stay when over count limits.
  active.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (active.length > MAX_DISMISSED_DUPLICATE_PAIRS) active.length = MAX_DISMISSED_DUPLICATE_PAIRS;

  tombstones.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]) || a[0].localeCompare(b[0]));
  if (tombstones.length > MAX_DISMISSED_DUPLICATE_TOMBSTONES) tombstones.length = MAX_DISMISSED_DUPLICATE_TOMBSTONES;

  // Enforce the UTF-8 byte budget (drop oldest tombstones first, then oldest active entries).
  const byteSize = () => {
    // Exact JSON length: `{` + entries `"<key>":<num>` + commas + `}`.
    let bytes = 2;
    let first = true;
    for (const [k, v] of active) {
      bytes += (first ? 0 : 1) + k.length + 3 + String(v).length;
      first = false;
    }
    for (const [k, v] of tombstones) {
      bytes += (first ? 0 : 1) + k.length + 3 + String(v).length;
      first = false;
    }
    return bytes;
  };
  while (byteSize() > MAX_DISMISSED_PAIRS_BYTES && tombstones.length > 0) tombstones.pop();
  while (byteSize() > MAX_DISMISSED_PAIRS_BYTES && active.length > 0) active.pop();

  const out: DismissedDuplicatePairs = {};
  for (const [k, v] of active) out[k] = v;
  for (const [k, v] of tombstones) out[k] = v;
  return out;
}

/** Validates and bounds the per-login map kept in SettingsState. */
export function sanitizeDismissedByLogin(raw: unknown, now = Date.now()): DismissedDuplicatesByLogin {
  if (!isRecord(raw)) return {};
  const out: DismissedDuplicatesByLogin = {};
  for (const [loginId, value] of Object.entries(raw)) {
    if (!loginId || loginId.length > 320 || UNSAFE_KEYS.has(loginId)) continue;
    const sanitized = sanitizeDismissedPairs(value, now);
    if (Object.keys(sanitized).length > 0) out[loginId] = sanitized;
  }
  return out;
}

/** The active (non-tombstoned) dismissed pair keys for one login. */
export function activeDismissedPairs(pairs: DismissedDuplicatePairs | undefined): Set<string> {
  const out = new Set<string>();
  if (!pairs) return out;
  for (const [key, value] of Object.entries(pairs)) {
    if (value > 0 && isValidPairKey(key)) out.add(key);
  }
  return out;
}

/** Number of active dismissed pairs across the given login ids. */
export function countActiveDismissedPairs(
  byLogin: DismissedDuplicatesByLogin | undefined,
  loginIds: readonly string[],
): number {
  if (!byLogin) return 0;
  let total = 0;
  const seen = new Set<string>();
  for (const loginId of loginIds) {
    if (!loginId || seen.has(loginId)) continue;
    seen.add(loginId);
    const pairs = byLogin[loginId];
    if (!pairs) continue;
    for (const value of Object.values(pairs)) {
      if (value > 0) total++;
    }
  }
  return total;
}

/** Mark `pairKeys` as "not a duplicate" for one login. */
export function markPairsNotDuplicate(
  current: DismissedDuplicatePairs | undefined,
  pairKeys: readonly string[],
  now = Date.now(),
): DismissedDuplicatePairs {
  const next: DismissedDuplicatePairs = { ...(current ?? {}) };
  for (const key of pairKeys) {
    if (!isValidPairKey(key)) continue;
    const prev = next[key];
    next[key] = nextPairStamp(prev ? Math.abs(prev) : 0, now);
  }
  return sanitizeDismissedPairs(next, now);
}

/** Unmark `pairKeys` (Undo or after merging), recording tombstones so sync does not resurrect them. */
export function unmarkPairsNotDuplicate(
  current: DismissedDuplicatePairs | undefined,
  pairKeys: readonly string[],
  now = Date.now(),
): DismissedDuplicatePairs {
  if (!current) return {};
  let changed = false;
  const next: DismissedDuplicatePairs = { ...current };
  for (const key of pairKeys) {
    const prev = next[key];
    if (prev !== undefined && prev > 0) {
      next[key] = -nextPairStamp(prev, now);
      changed = true;
    }
  }
  return changed ? sanitizeDismissedPairs(next, now) : current;
}

/** Restore every currently active dismissed pair for one login, returning the keys restored. */
export function restoreDismissedPairs(
  current: DismissedDuplicatePairs | undefined,
  now = Date.now(),
): { next: DismissedDuplicatePairs; restoredKeys: string[] } {
  if (!current) return { next: {}, restoredKeys: [] };
  const restoredKeys: string[] = [];
  const next: DismissedDuplicatePairs = { ...current };
  for (const [key, value] of Object.entries(current)) {
    if (value > 0 && isValidPairKey(key)) {
      restoredKeys.push(key);
      next[key] = -nextPairStamp(value, now);
    }
  }
  return {
    next: restoredKeys.length > 0 ? sanitizeDismissedPairs(next, now) : current,
    restoredKeys,
  };
}

/**
 * Joins two browsers' dismissed-pair maps for the same login: per pair the
 * entry with the newer timestamp (`Math.abs(value)`) wins, ties keep `base`.
 * Two browsers marking different pairs both keep theirs; a later Undo or
 * restore tombstone beats an older active mark.
 */
export function mergeDismissedPairs(
  base: DismissedDuplicatePairs | undefined,
  incoming: DismissedDuplicatePairs | undefined,
  now = Date.now(),
): DismissedDuplicatePairs {
  const cleanBase = sanitizeDismissedPairs(base, now);
  const cleanIncoming = sanitizeDismissedPairs(incoming, now);
  const out: DismissedDuplicatePairs = { ...cleanBase };
  for (const [key, value] of Object.entries(cleanIncoming)) {
    const existing = out[key];
    if (existing === undefined || Math.abs(value) > Math.abs(existing)) {
      out[key] = value;
    }
  }
  return sanitizeDismissedPairs(out, now);
}

/**
 * Server-side merge when a settings blob is saved to `/api/settings`:
 * joins per login and per pair so concurrent pushes from two browsers keep
 * both sides' marks. A push from an older build without the field keeps what
 * was stored.
 */
export function mergeStoredDismissedDuplicates(
  stored: Record<string, unknown> | null,
  incoming: Record<string, unknown>,
  now = Date.now(),
): Record<string, unknown> {
  const storedRaw = stored?.dismissedContactDuplicates;
  const storedByLogin = isRecord(storedRaw) ? sanitizeDismissedByLogin(storedRaw, now) : null;
  const incomingRaw = incoming.dismissedContactDuplicates;
  if (!isRecord(incomingRaw)) {
    return storedByLogin && Object.keys(storedByLogin).length > 0
      ? { ...incoming, dismissedContactDuplicates: storedByLogin }
      : incoming;
  }
  const incomingByLogin = sanitizeDismissedByLogin(incomingRaw, now);
  if (!storedByLogin) {
    return { ...incoming, dismissedContactDuplicates: incomingByLogin };
  }
  const merged: DismissedDuplicatesByLogin = { ...storedByLogin };
  for (const [loginId, pairs] of Object.entries(incomingByLogin)) {
    const joined = mergeDismissedPairs(merged[loginId], pairs, now);
    if (Object.keys(joined).length > 0) merged[loginId] = joined;
    else delete merged[loginId];
  }
  return { ...incoming, dismissedContactDuplicates: merged };
}

/**
 * Drops active pairs whose cards no longer exist, ONLY for owners whose address
 * books were read completely. Returns null when nothing changes so callers
 * avoid unnecessary store writes or sync pushes.
 *
 * `completeOwnerTags`:
 * - pass `{ allComplete: true }` when every account (own + all shared) of this
 *   login loaded completely with no errors;
 * - or `{ allComplete: false, ownerTags: Set<string> }` naming only the specific
 *   owner tags (`''` for own books, `sharedOwnerTag(id)` for a shared account)
 *   that loaded completely — pairs of any other owner are left untouched.
 */
export function pruneStaleDismissedPairs(
  current: DismissedDuplicatePairs | undefined,
  cards: readonly Pick<ContactCard, 'kind' | 'uid' | 'originalId' | 'id' | 'isShared' | 'accountId'>[],
  completeness: { allComplete: true } | { allComplete: false; ownerTags: ReadonlySet<string> },
  now = Date.now(),
): DismissedDuplicatePairs | null {
  if (!current) return null;
  const hasActive = Object.values(current).some((v) => v > 0);
  if (!hasActive) return null;
  if (!completeness.allComplete && completeness.ownerTags.size === 0) return null;

  // Build existing card hash sets per owner tag in O(N).
  const existingByOwner = new Map<string, Set<string>>();
  // Track duplicate uids per owner so fallback id hashes are also recognized.
  const uidCardsByOwner = new Map<string, Map<string, Array<Pick<ContactCard, 'originalId' | 'id'>>>>();

  for (const card of cards) {
    if (card.kind === 'group') continue;
    const tag = cardOwnerTag(card);
    if (!completeness.allComplete && !completeness.ownerTags.has(tag)) continue;

    let hashes = existingByOwner.get(tag);
    if (!hashes) {
      hashes = new Set<string>();
      existingByOwner.set(tag, hashes);
    }
    const idKey = cardIdentityKey(card);
    hashes.add(hash64(idKey));

    if (idKey.startsWith('u:')) {
      let byUid = uidCardsByOwner.get(tag);
      if (!byUid) {
        byUid = new Map();
        uidCardsByOwner.set(tag, byUid);
      }
      const list = byUid.get(idKey);
      if (list) {
        list.push(card);
      } else {
        byUid.set(idKey, [card]);
      }
    }
  }

  // Only when two cards in the same owner share a uid could a pair key use fallback id hashes.
  for (const [tag, byUid] of uidCardsByOwner) {
    const hashes = existingByOwner.get(tag)!;
    for (const list of byUid.values()) {
      if (list.length > 1) {
        for (const card of list) hashes.add(hash64(cardFallbackIdKey(card)));
      }
    }
  }

  let changed = false;
  const next: DismissedDuplicatePairs = { ...current };
  for (const [key, value] of Object.entries(current)) {
    if (value <= 0) continue;
    const parsed = parsePairKey(key);
    if (!parsed) continue;
    if (!completeness.allComplete && !completeness.ownerTags.has(parsed.ownerTag)) continue;
    const hashes = existingByOwner.get(parsed.ownerTag);
    if (hashes && hashes.has(parsed.a) && hashes.has(parsed.b)) continue;
    next[key] = -nextPairStamp(value, now);
    changed = true;
  }

  return changed ? sanitizeDismissedPairs(next, now) : null;
}

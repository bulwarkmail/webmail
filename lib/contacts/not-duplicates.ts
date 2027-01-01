/**
 * Dismissed "Not a duplicate" contact entries: compact per-pair or per-group
 * keys, non-evicting interactive limits, item-level merging across devices,
 * and stale-entry cleanup.
 *
 * Stored per login inside `dismissedContactDuplicates` in the user's settings
 * (never on the ContactCard itself). Each entry maps a short key to a non-zero
 * millisecond timestamp:
 * - positive (`+at`): the pair or group is marked "not a duplicate" as of `at`;
 * - negative (`-at`): the entry was unmarked (Undo, Remove mark, merge, or
 *   pruned after a card disappeared) as of `at` (tombstone, kept for 90 days).
 *
 * Keys hash each card's stable identity separately (`<h1 >.<h2 >` for a pair,
 * `<h1 >.<h2 >...<hk >` for a group, or `<sharedTag>:<h1 >.<h2 >...` for a
 * shared account). A k-card group takes one entry (~12 * k bytes) instead of
 * k*(k-1)/2 pairs while keeping exact pair semantics: every pair inside the
 * entry is dismissed, and any card outside it still matches each of them.
 *
 * Free of store imports: shared by lib/contacts/merge, stores/settings-*,
 * stores/contact-store and app/api/settings/route.ts.
 */

import type { ContactCard } from '@/lib/jmap/types';
import { isRecord } from '@/lib/is-record';

/** Active (`> 0`) and tombstoned (`< 0`) dismissed entries for one login, keyed by entry key. */
export type DismissedDuplicatePairs = Record<string, number>;

/** Dismissed entries keyed by login account id (`AccountEntry.id`). */
export type DismissedDuplicatesByLogin = Record<string, DismissedDuplicatePairs>;

/** Maximum active dismissed entries (pairs or groups) kept per login. */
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
const ENTRY_KEY_RE = /^(?:[A-Za-z0-9_-]{8}:)?[A-Za-z0-9_-]{11}(?:\.[A-Za-z0-9_-]{11})+$/;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Encode `chars` base64url characters from two unsigned 32-bit words (6 bits per char). */
function encodeBits(hi: number, lo: number, chars: number): string {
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
    h1 ^= h2 >>> 16;
    h2 ^= h1 >>> 16;
  }
  h1 ^= text.length;
  h2 ^= Math.imul(text.length, 0x9e3779b1);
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
 * a card between address books keeps the entry key intact. Falls back to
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

function buildEntryKey(ownerTag: string, sortedUniqueHashes: readonly string[]): string {
  const body = sortedUniqueHashes.join('.');
  return ownerTag ? `${ownerTag}:${body}` : body;
}

type CardOwnerRef = Pick<ContactCard, 'uid' | 'originalId' | 'id' | 'localAccountId' | 'isShared' | 'accountId'>;

/**
 * Compact pair key (and parsed parts) for two cards of the same owner
 * (login + shared account), or null when they belong to different owners or
 * are the same card.
 */
export function duplicatePairParts(
  a: CardOwnerRef,
  b: CardOwnerRef,
): { key: string; ownerTag: string; a: string; b: string } | null {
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
  const [first, second] = hA <= hB ? [hA, hB] : [hB, hA];
  const ownerTag = sharedOwnerTag(sharedA);
  const key = ownerTag ? `${ownerTag}:${first}.${second}` : `${first}.${second}`;
  return { key, ownerTag, a: first, b: second };
}

/**
 * Compact pair key for two cards of the same owner (login + shared account),
 * or null when they belong to different owners or are the same card.
 */
export function duplicatePairKey(a: CardOwnerRef, b: CardOwnerRef): string | null {
  return duplicatePairParts(a, b)?.key ?? null;
}

/** Every unordered pair key of the cards in `group`. */
export function pairsOfGroup(group: readonly CardOwnerRef[]): string[] {
  const keys = new Set<string>();
  for (let i = 0; i < group.length; i++) {
    for (let j = i + 1; j < group.length; j++) {
      const key = duplicatePairKey(group[i], group[j]);
      if (key) keys.add(key);
    }
  }
  return [...keys];
}

/**
 * Compact entry key(s) representing every pair in `group`.
 *
 * When all cards in the group have distinct primary identities (the common
 * case, including large groups such as 16 cards), this emits ONE entry
 * `<h1 >.<h2 >...<hk >` instead of k*(k-1)/2 pair keys. When two or more cards
 * share the exact same uid, their fallback server/local ids are emitted as an
 * additional entry so those pairs are covered too.
 */
export function entriesOfGroup(group: readonly CardOwnerRef[]): string[] {
  if (group.length < 2) return [];
  const byOwner = new Map<string, { ownerTag: string; cards: CardOwnerRef[] }>();
  for (const card of group) {
    const local = card.localAccountId ?? '';
    const shared = card.isShared ? (card.accountId ?? '') : '';
    const owner = `${local}\u0000${shared}`;
    let bucket = byOwner.get(owner);
    if (!bucket) {
      bucket = { ownerTag: sharedOwnerTag(shared), cards: [] };
      byOwner.set(owner, bucket);
    }
    bucket.cards.push(card);
  }

  const keys = new Set<string>();
  for (const { ownerTag, cards } of byOwner.values()) {
    if (cards.length < 2) continue;
    const primaryHashes = new Set<string>();
    const byIdKey = new Map<string, CardOwnerRef[]>();
    for (const card of cards) {
      const idKey = cardIdentityKey(card);
      primaryHashes.add(hash64(idKey));
      const list = byIdKey.get(idKey);
      if (list) list.push(card);
      else byIdKey.set(idKey, [card]);
    }
    if (primaryHashes.size >= 2) {
      const sorted = [...primaryHashes].sort();
      keys.add(buildEntryKey(ownerTag, sorted));
    }
    for (const colliding of byIdKey.values()) {
      if (colliding.length < 2) continue;
      const fbHashes = new Set(colliding.map((c) => hash64(cardFallbackIdKey(c))));
      if (fbHashes.size >= 2) {
        const sorted = [...fbHashes].sort();
        keys.add(buildEntryKey(ownerTag, sorted));
      }
    }
  }
  return [...keys];
}

export interface ParsedDismissedEntry {
  ownerTag: string;
  cards: string[];
}

export function parseEntryKey(key: string): ParsedDismissedEntry | null {
  if (!ENTRY_KEY_RE.test(key)) return null;
  const colon = key.indexOf(':');
  const ownerTag = colon >= 0 ? key.slice(0, colon) : '';
  const body = colon >= 0 ? key.slice(colon + 1) : key;
  const cards = body.split('.');
  if (cards.length < 2) return null;
  // Require strictly ascending unique hashes so every group has one canonical key.
  for (let i = 1; i < cards.length; i++) {
    if (cards[i - 1] >= cards[i]) return null;
  }
  return { ownerTag, cards };
}

export function isValidPairKey(key: string): boolean {
  return parseEntryKey(key) !== null;
}

export function parsePairKey(key: string): { ownerTag: string; a: string; b: string } | null {
  const parsed = parseEntryKey(key);
  if (!parsed || parsed.cards.length !== 2) return null;
  return { ownerTag: parsed.ownerTag, a: parsed.cards[0], b: parsed.cards[1] };
}

/** Fast lookup index over a login's active dismissed keys (pairs and multi-card groups). */
export interface DismissedEntryIndex {
  exactPairs: Set<string>;
  groupsByOwnerCard: Map<string, number[]>;
  cardHashes: Set<string>;
  hasGroups: boolean;
}

export function buildDismissedEntryIndex(activeKeys: ReadonlySet<string>): DismissedEntryIndex {
  const exactPairs = new Set<string>();
  const groupsByOwnerCard = new Map<string, number[]>();
  const cardHashes = new Set<string>();
  let nextGroupIdx = 0;

  for (const key of activeKeys) {
    const parsed = parseEntryKey(key);
    if (!parsed) continue;
    for (const h of parsed.cards) cardHashes.add(h);
    if (parsed.cards.length === 2) {
      exactPairs.add(key);
    } else {
      const idx = nextGroupIdx++;
      for (const h of parsed.cards) {
        const slot = `${parsed.ownerTag}:${h}`;
        const list = groupsByOwnerCard.get(slot);
        if (list) list.push(idx);
        else groupsByOwnerCard.set(slot, [idx]);
      }
    }
  }
  return { exactPairs, groupsByOwnerCard, cardHashes, hasGroups: nextGroupIdx > 0 };
}

/** True when `(a, b)` is covered by any pair or multi-card group entry in `index`. */
export function isPairDismissedInIndex(index: DismissedEntryIndex, a: CardOwnerRef, b: CardOwnerRef): boolean {
  const parts = duplicatePairParts(a, b);
  if (!parts) return false;
  if (index.exactPairs.has(parts.key)) return true;
  if (!index.hasGroups) return false;
  const listA = index.groupsByOwnerCard.get(`${parts.ownerTag}:${parts.a}`);
  if (!listA) return false;
  const listB = index.groupsByOwnerCard.get(`${parts.ownerTag}:${parts.b}`);
  if (!listB) return false;
  for (const idx of listA) {
    if (listB.includes(idx)) return true;
  }
  return false;
}

/** True when any pair inside `group` is dismissed under `index`. */
export function groupHasDismissedPair(group: readonly CardOwnerRef[], index: DismissedEntryIndex): boolean {
  if (group.length < 2) return false;
  for (let i = 0; i < group.length; i++) {
    for (let j = i + 1; j < group.length; j++) {
      if (isPairDismissedInIndex(index, group[i], group[j])) return true;
    }
  }
  return false;
}

function nextPairStamp(previousAbs: number, now: number): number {
  return Math.max(now, previousAbs + 1);
}

function jsonByteSize(active: ReadonlyArray<[string, number]>, tombstones: ReadonlyArray<[string, number]>): number {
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
}

/**
 * Validates and bounds one login's dismissed map: drops malformed entries
 * and expired tombstones, clamps far-future clocks, and trims oldest entries
 * past the active, tombstone, or UTF-8 byte limits (for sync/import normalization).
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

  active.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (active.length > MAX_DISMISSED_DUPLICATE_PAIRS) active.length = MAX_DISMISSED_DUPLICATE_PAIRS;

  tombstones.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]) || a[0].localeCompare(b[0]));
  if (tombstones.length > MAX_DISMISSED_DUPLICATE_TOMBSTONES) tombstones.length = MAX_DISMISSED_DUPLICATE_TOMBSTONES;

  while (jsonByteSize(active, tombstones) > MAX_DISMISSED_PAIRS_BYTES && tombstones.length > 0) tombstones.pop();
  while (jsonByteSize(active, tombstones) > MAX_DISMISSED_PAIRS_BYTES && active.length > 0) active.pop();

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

/** The active (non-tombstoned) dismissed entry keys for one login. */
export function activeDismissedPairs(pairs: DismissedDuplicatePairs | undefined): Set<string> {
  const out = new Set<string>();
  if (!pairs) return out;
  for (const [key, value] of Object.entries(pairs)) {
    if (value > 0 && isValidPairKey(key)) out.add(key);
  }
  return out;
}

/** Number of active dismissed entries across the given login ids. */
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

export interface MarkDismissedResult {
  ok: boolean;
  /** True when adding `entryKeys` would exceed the active count or byte ceiling; nothing was evicted. */
  limitReached?: boolean;
  next: DismissedDuplicatePairs;
}

/**
 * Adds `entryKeys` as "not a duplicate" for one login without silently dropping
 * any existing active mark. If the new entry(s) do not fit within the count or
 * byte limit (even after trimming old tombstones), returns `{ ok: false,
 * limitReached: true, next: current }` unchanged.
 */
export function tryMarkPairsNotDuplicate(
  current: DismissedDuplicatePairs | undefined,
  entryKeys: readonly string[],
  now = Date.now(),
): MarkDismissedResult {
  const base = sanitizeDismissedPairs(current, now);
  const validNew = entryKeys.filter((k) => isValidPairKey(k));
  if (validNew.length === 0) return { ok: true, next: base };

  const activeMap = new Map<string, number>();
  const tombstoneMap = new Map<string, number>();
  for (const [k, v] of Object.entries(base)) {
    if (v > 0) activeMap.set(k, v);
    else if (v < 0) tombstoneMap.set(k, v);
  }

  for (const key of validNew) {
    const prevAbs = Math.abs(base[key] ?? 0);
    activeMap.set(key, nextPairStamp(prevAbs, now));
    tombstoneMap.delete(key);
  }

  const active = [...activeMap.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (active.length > MAX_DISMISSED_DUPLICATE_PAIRS) {
    return { ok: false, limitReached: true, next: current ?? {} };
  }
  if (jsonByteSize(active, []) > MAX_DISMISSED_PAIRS_BYTES) {
    return { ok: false, limitReached: true, next: current ?? {} };
  }

  // Tombstones may trim oldest-first to stay inside the byte ceiling without dropping any user mark.
  const tombstones = [...tombstoneMap.entries()].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]) || a[0].localeCompare(b[0]));
  if (tombstones.length > MAX_DISMISSED_DUPLICATE_TOMBSTONES) tombstones.length = MAX_DISMISSED_DUPLICATE_TOMBSTONES;
  while (jsonByteSize(active, tombstones) > MAX_DISMISSED_PAIRS_BYTES && tombstones.length > 0) tombstones.pop();

  const out: DismissedDuplicatePairs = {};
  for (const [k, v] of active) out[k] = v;
  for (const [k, v] of tombstones) out[k] = v;
  return { ok: true, next: out };
}

/** Mark `entryKeys` as "not a duplicate" for one login, keeping existing marks intact when full. */
export function markPairsNotDuplicate(
  current: DismissedDuplicatePairs | undefined,
  entryKeys: readonly string[],
  now = Date.now(),
): DismissedDuplicatePairs {
  return tryMarkPairsNotDuplicate(current, entryKeys, now).next;
}

/** Unmark exact `entryKeys` (e.g. Undo), recording tombstones so sync does not resurrect them. */
export function unmarkPairsNotDuplicate(
  current: DismissedDuplicatePairs | undefined,
  entryKeys: readonly string[],
  now = Date.now(),
): DismissedDuplicatePairs {
  if (!current) return {};
  let changed = false;
  const next: DismissedDuplicatePairs = { ...current };
  for (const key of entryKeys) {
    const prev = next[key];
    if (prev !== undefined && prev > 0) {
      next[key] = -nextPairStamp(prev, now);
      changed = true;
    }
  }
  return changed ? sanitizeDismissedPairs(next, now) : current;
}

function cardHashesForCards(cards: readonly Pick<ContactCard, 'uid' | 'originalId' | 'id'>[]): Set<string> {
  const hashes = new Set<string>();
  const byIdKey = new Map<string, Array<Pick<ContactCard, 'originalId' | 'id'>>>();
  for (const card of cards) {
    const idKey = cardIdentityKey(card);
    hashes.add(hash64(idKey));
    const list = byIdKey.get(idKey);
    if (list) list.push(card);
    else byIdKey.set(idKey, [card]);
  }
  for (const list of byIdKey.values()) {
    if (list.length > 1) {
      for (const card of list) hashes.add(hash64(cardFallbackIdKey(card)));
    }
  }
  return hashes;
}

/**
 * Unmarks every dismissed pair among `group` (e.g. "Remove mark" in the Show
 * view) while preserving dismissed pairs involving cards outside `group`.
 */
export function unmarkGroupNotDuplicate(
  current: DismissedDuplicatePairs | undefined,
  group: readonly CardOwnerRef[],
  now = Date.now(),
): DismissedDuplicatePairs {
  if (!current || group.length < 2) return current ?? {};
  const ownerTag = cardOwnerTag(group[0]);
  const groupHashes = cardHashesForCards(group);
  // Also include fallback hashes for any card whose uid matches another card in `group`,
  // and individual fallback hashes in case an entry used fallback ids.
  for (const card of group) groupHashes.add(hash64(cardFallbackIdKey(card)));

  let changed = false;
  const next: DismissedDuplicatePairs = { ...current };
  for (const [key, value] of Object.entries(current)) {
    if (value <= 0) continue;
    const parsed = parseEntryKey(key);
    if (!parsed || parsed.ownerTag !== ownerTag) continue;
    const overlap = parsed.cards.filter((h) => groupHashes.has(h));
    if (overlap.length < 2) continue;

    changed = true;
    next[key] = -nextPairStamp(value, now);

    const outside = parsed.cards.filter((h) => !groupHashes.has(h));
    if (outside.length > 0) {
      // Preserve every pair involving at least one card outside `group`.
      for (const g of overlap) {
        const sub = [g, ...outside].sort();
        const subKey = buildEntryKey(ownerTag, sub);
        const prev = next[subKey];
        next[subKey] = nextPairStamp(prev ? Math.abs(prev) : 0, now);
      }
    }
  }
  return changed ? sanitizeDismissedPairs(next, now) : current;
}

/**
 * Forgets dismissed pairs involving merged-and-deleted cards (`others`) while
 * keeping pairs between `keep` and any third unmerged card intact.
 */
export function forgetMergedCards(
  current: DismissedDuplicatePairs | undefined,
  keep: CardOwnerRef,
  others: readonly CardOwnerRef[],
  now = Date.now(),
): DismissedDuplicatePairs {
  if (!current || others.length === 0) return current ?? {};
  const ownerTag = cardOwnerTag(keep);
  const keepPrimary = hash64(cardIdentityKey(keep));
  const keepFallback = hash64(cardFallbackIdKey(keep));
  const deletedHashes = new Set<string>();
  for (const card of others) {
    const primary = hash64(cardIdentityKey(card));
    const fallback = hash64(cardFallbackIdKey(card));
    // If another card shared `keep`'s uid, its primary hash belongs to `keep` too:
    // only remove `fallback` so `keep`'s pairs with third cards stay intact.
    if (primary !== keepPrimary) deletedHashes.add(primary);
    if (fallback !== keepFallback) deletedHashes.add(fallback);
  }
  if (deletedHashes.size === 0) return current;

  let changed = false;
  const next: DismissedDuplicatePairs = { ...current };
  for (const [key, value] of Object.entries(current)) {
    if (value <= 0) continue;
    const parsed = parseEntryKey(key);
    if (!parsed || parsed.ownerTag !== ownerTag) continue;
    const remaining = parsed.cards.filter((h) => !deletedHashes.has(h));
    if (remaining.length === parsed.cards.length) continue;

    changed = true;
    next[key] = -nextPairStamp(value, now);
    if (remaining.length >= 2) {
      const shrunkKey = buildEntryKey(ownerTag, remaining);
      const prev = next[shrunkKey];
      next[shrunkKey] = nextPairStamp(prev ? Math.abs(prev) : 0, now);
    }
  }
  return changed ? sanitizeDismissedPairs(next, now) : current;
}

/** Restore every currently active dismissed entry for one login, returning the keys restored. */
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
 * Joins two browsers' dismissed maps for the same login: per entry the
 * entry with the newer timestamp (`Math.abs(value)`) wins, ties keep `base`.
 * Two browsers marking different groups both keep theirs; a later Undo or
 * unmark tombstone beats an older active mark.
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
 * joins per login and per entry so concurrent pushes from two browsers keep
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
 * Drops active entries (or shrinks multi-card group entries) whose cards no
 * longer exist, ONLY for owners whose address books were read completely from
 * the server. Returns null when nothing changes so callers avoid unnecessary
 * store writes or sync pushes.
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

  const existingByOwner = new Map<string, Set<string>>();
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
      if (list) list.push(card);
      else byUid.set(idKey, [card]);
    }
  }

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
    const parsed = parseEntryKey(key);
    if (!parsed) continue;
    if (!completeness.allComplete && !completeness.ownerTags.has(parsed.ownerTag)) continue;
    const hashes = existingByOwner.get(parsed.ownerTag);
    const alive = hashes ? parsed.cards.filter((h) => hashes.has(h)) : [];
    if (alive.length === parsed.cards.length) continue;

    changed = true;
    next[key] = -nextPairStamp(value, now);
    if (alive.length >= 2) {
      const shrunkKey = buildEntryKey(parsed.ownerTag, alive);
      const prev = next[shrunkKey];
      next[shrunkKey] = nextPairStamp(prev ? Math.abs(prev) : 0, now);
    }
  }

  return changed ? sanitizeDismissedPairs(next, now) : null;
}

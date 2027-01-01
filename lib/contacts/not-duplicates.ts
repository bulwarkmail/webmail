/**
 * Dismissed "Not a duplicate" contact entries: compact per-group keys,
 * non-evicting limits (with on-demand room-making when full), item-level
 * merging across devices, and merge/undo helpers.
 *
 * Stored per login inside `dismissedContactDuplicates` in the user's settings
 * (never on the ContactCard itself). Each entry is one act of the person: the
 * sorted 64-bit hashes of the cards of that group, mapped to a non-zero
 * millisecond timestamp:
 * - positive (`+at`): marked "not a duplicate" as of `at`;
 * - negative (`-at`): taken back (Undo, Remove mark, or merge) as of `at`.
 *
 * Timestamps are stored as they are (never clamped to the local clock). Taken-
 * back entries older than 90 days are dropped only when something is written
 * anyway, never on read or sync alone.
 *
 * Free of store imports: shared by lib/contacts/merge, stores/settings-*,
 * and app/api/settings/route.ts.
 */

import type { ContactCard } from '@/lib/jmap/types';
import { isRecord } from '@/lib/is-record';

/** Active (`> 0`) and taken-back (`< 0`) dismissed entries for one login, keyed by entry key. */
export type DismissedDuplicatePairs = Record<string, number>;

/** Dismissed entries keyed by login account id (`AccountEntry.id`). */
export type DismissedDuplicatesByLogin = Record<string, DismissedDuplicatePairs>;

/** Maximum active dismissed entries kept per login. */
export const MAX_DISMISSED_DUPLICATE_PAIRS = 100;
/** Maximum taken-back entries (tombstones) kept per login. */
export const MAX_DISMISSED_DUPLICATE_TOMBSTONES = 40;
/** Taken-back entries older than 90 days are dropped when something is written anyway. */
export const DISMISSED_DUPLICATE_TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
/** Hard UTF-8 byte ceiling for active entries per login so the shared 12 KB metadata list budget keeps its room. */
export const MAX_DISMISSED_PAIRS_BYTES = 4000;
/** Separate byte share for taken-back entries (tombstones) so unmarking never drops its own tombstone. */
export const MAX_DISMISSED_TOMBSTONE_BYTES = 1600;

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const ENTRY_KEY_RE = /^(?:[A-Za-z0-9_-]{8}:)?[A-Za-z0-9_-]{11}(?:\.[A-Za-z0-9_-]{11})+$/;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

type CardOwnerRef = Pick<ContactCard, 'uid' | 'originalId' | 'id' | 'localAccountId' | 'isShared' | 'accountId'>;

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

/** Deterministic 64-bit synchronous hash, encoded as 11 base64url characters. */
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

/** Primary stable identity of a card: its uid (without `urn:uuid:`), else `originalId || id`. */
export function cardIdentityKey(card: Pick<ContactCard, 'uid' | 'originalId' | 'id'>): string {
  const uid = card.uid?.trim();
  if (uid) return `u:${stripUrnUuid(uid)}`;
  return `i:${card.originalId || card.id}`;
}

/** Fallback identity by server/local id, used only when two distinct cards share the same uid. */
export function cardFallbackIdKey(card: Pick<ContactCard, 'originalId' | 'id'>): string {
  return `i:${card.originalId || card.id}`;
}

/** Canonical deterministic ordering key for a card. */
export function cardCanonicalOrderKey(card: Pick<ContactCard, 'uid' | 'originalId' | 'id'>): string {
  return `${cardIdentityKey(card)}\u0000${card.originalId || card.id}\u0000${card.id}`;
}

function buildEntryKey(ownerTag: string, sortedUniqueHashes: readonly string[]): string {
  const body = sortedUniqueHashes.join('.');
  return ownerTag ? `${ownerTag}:${body}` : body;
}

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
 * Compact entry key(s) for one "Not a duplicate" act on `group`.
 * Emits one key `<h1 >.<h2 >...<hk >` when cards have distinct primary identities,
 * plus a fallback-id key if two or more cards share the exact same uid.
 */
export function entriesOfGroup(group: readonly CardOwnerRef[]): string[] {
  if (group.length < 2) return [];
  const byOwner = new Map<string, { ownerTag: string; cards: CardOwnerRef[] }>();
  for (const card of group) {
    const owner = `${card.localAccountId ?? ''}\u0000${card.isShared ? (card.accountId ?? '') : ''}`;
    let bucket = byOwner.get(owner);
    if (!bucket) {
      bucket = { ownerTag: cardOwnerTag(card), cards: [] };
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
    if (primaryHashes.size >= 2) keys.add(buildEntryKey(ownerTag, [...primaryHashes].sort()));
    for (const colliding of byIdKey.values()) {
      if (colliding.length < 2) continue;
      const fbHashes = new Set(colliding.map((c) => hash64(cardFallbackIdKey(c))));
      if (fbHashes.size >= 2) keys.add(buildEntryKey(ownerTag, [...fbHashes].sort()));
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
  for (let i = 1; i < cards.length; i++) {
    if (cards[i - 1] >= cards[i]) return null;
  }
  return { ownerTag, cards };
}

export function isValidPairKey(key: string): boolean {
  return parseEntryKey(key) !== null;
}

/** Fast lookup index over a login's active dismissed keys (pairs and multi-card groups). */
export interface DismissedEntryIndex {
  exactPairs: Set<string>;
  groupsByOwnerCard: Map<string, number[]>;
  cardHashes: Set<string>;
  entries: ParsedDismissedEntry[];
  hasGroups: boolean;
}

export function buildDismissedEntryIndex(activeKeys: ReadonlySet<string>): DismissedEntryIndex {
  const exactPairs = new Set<string>();
  const groupsByOwnerCard = new Map<string, number[]>();
  const cardHashes = new Set<string>();
  const entries: ParsedDismissedEntry[] = [];
  let nextGroupIdx = 0;

  for (const key of activeKeys) {
    const parsed = parseEntryKey(key);
    if (!parsed) continue;
    entries.push(parsed);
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
  return { exactPairs, groupsByOwnerCard, cardHashes, entries, hasGroups: nextGroupIdx > 0 };
}

export function isPairDismissedInIndex(index: DismissedEntryIndex, a: CardOwnerRef, b: CardOwnerRef): boolean {
  const parts = duplicatePairParts(a, b);
  if (!parts) return false;
  if (index.exactPairs.has(parts.key)) return true;
  if (!index.hasGroups) return false;
  const listA = index.groupsByOwnerCard.get(`${parts.ownerTag}:${parts.a}`);
  if (!listA) return false;
  const listB = index.groupsByOwnerCard.get(`${parts.ownerTag}:${parts.b}`);
  if (!listB) return false;
  for (const idx of listA) if (listB.includes(idx)) return true;
  return false;
}

/**
 * The marked subgroups inside `rawGroups` (each active entry that matches at
 * least two cards of one raw duplicate group), for the "Show marked" view.
 */
export function markedGroupsInRaw(
  rawGroups: readonly ContactCard[][],
  byLogin: DismissedDuplicatesByLogin,
  activeLoginId: string,
): ContactCard[][] {
  const out: ContactCard[][] = [];
  const seen = new Set<string>();
  for (const group of rawGroups) {
    if (group.length < 2) continue;
    const loginId = group[0].localAccountId || activeLoginId;
    const map = byLogin[loginId];
    if (!map) continue;
    const ownerTag = cardOwnerTag(group[0]);
    const sorted = [...group].sort((a, b) => {
      const ka = cardCanonicalOrderKey(a);
      const kb = cardCanonicalOrderKey(b);
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
    const byHash = new Map<string, ContactCard[]>();
    const byIdKey = new Map<string, ContactCard[]>();
    for (const card of sorted) {
      const idKey = cardIdentityKey(card);
      const h = hash64(idKey);
      const list = byHash.get(h);
      if (list) list.push(card);
      else byHash.set(h, [card]);
      const idList = byIdKey.get(idKey);
      if (idList) idList.push(card);
      else byIdKey.set(idKey, [card]);
    }
    for (const list of byIdKey.values()) {
      if (list.length > 1) {
        for (const card of list) {
          const fh = hash64(cardFallbackIdKey(card));
          const existing = byHash.get(fh);
          if (existing) existing.push(card);
          else byHash.set(fh, [card]);
        }
      }
    }

    for (const [key, value] of Object.entries(map)) {
      if (value <= 0) continue;
      const parsed = parseEntryKey(key);
      if (!parsed || parsed.ownerTag !== ownerTag) continue;
      const matched = new Map<string, ContactCard>();
      for (const h of parsed.cards) {
        const cards = byHash.get(h);
        if (!cards) continue;
        for (const card of cards) matched.set(card.id, card);
      }
      if (matched.size < 2) continue;
      const sub = sorted.filter((c) => matched.has(c.id));
      const dedupKey = sub.map((c) => c.id).join('|');
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      out.push(sub);
    }
  }
  return out;
}

function nextPairStamp(previousAbs: number, now: number): number {
  return Math.max(now, previousAbs + 1);
}

function entriesByteSize(entries: ReadonlyArray<[string, number]>): number {
  let bytes = 2;
  let first = true;
  for (const [k, v] of entries) {
    bytes += (first ? 0 : 1) + k.length + 3 + String(v).length;
    first = false;
  }
  return bytes;
}

function trimTombstones(tombstones: Array<[string, number]>): Array<[string, number]> {
  tombstones.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  if (tombstones.length > MAX_DISMISSED_DUPLICATE_TOMBSTONES) tombstones.length = MAX_DISMISSED_DUPLICATE_TOMBSTONES;
  // Always keep at least the newest tombstone so taking back a mark can never be dropped by size trimming.
  while (tombstones.length > 1 && entriesByteSize(tombstones) > MAX_DISMISSED_TOMBSTONE_BYTES) tombstones.pop();
  return tombstones;
}

function canonicalObject(entries: ReadonlyArray<[string, number]>): DismissedDuplicatePairs {
  const sorted = [...entries].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const out: DismissedDuplicatePairs = {};
  for (const [k, v] of sorted) out[k] = v;
  return out;
}

/** Order-independent equality of two dismissed-entry maps. */
export function sameDismissedPairs(
  a: DismissedDuplicatePairs | undefined,
  b: DismissedDuplicatePairs | undefined,
): boolean {
  const entriesA = Object.entries(a ?? {}).filter(([, v]) => typeof v === 'number' && v !== 0);
  const entriesB = Object.entries(b ?? {}).filter(([, v]) => typeof v === 'number' && v !== 0);
  if (entriesA.length !== entriesB.length) return false;
  const mapB = new Map(entriesB);
  for (const [k, v] of entriesA) if (mapB.get(k) !== v) return false;
  return true;
}

/**
 * Validates and bounds one login's dismissed map (pure: no clock dependency, no
 * timestamp clamping). Keys are emitted in canonical sorted order.
 */
export function sanitizeDismissedPairs(raw: unknown): DismissedDuplicatePairs {
  if (!isRecord(raw)) return {};
  const active: Array<[string, number]> = [];
  const tombstones: Array<[string, number]> = [];

  for (const [key, value] of Object.entries(raw)) {
    if (!isValidPairKey(key)) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value === 0) continue;
    const intVal = Math.trunc(value);
    if (intVal === 0) continue;
    if (intVal > 0) active.push([key, intVal]);
    else tombstones.push([key, intVal]);
  }

  active.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  if (active.length > MAX_DISMISSED_DUPLICATE_PAIRS) active.length = MAX_DISMISSED_DUPLICATE_PAIRS;
  while (entriesByteSize(active) > MAX_DISMISSED_PAIRS_BYTES && active.length > 0) active.pop();

  trimTombstones(tombstones);

  return canonicalObject([...active, ...tombstones]);
}

/** Drops taken-back entries older than 90 days; called only when writing anyway. */
function withoutExpiredTombstones(map: DismissedDuplicatePairs, now: number): DismissedDuplicatePairs {
  const cutoff = now - DISMISSED_DUPLICATE_TOMBSTONE_TTL_MS;
  const out: DismissedDuplicatePairs = {};
  for (const [k, v] of Object.entries(map)) {
    if (v < 0 && Math.abs(v) < cutoff) continue;
    out[k] = v;
  }
  return out;
}

/** Validates and bounds the per-login map kept in SettingsState. */
export function sanitizeDismissedByLogin(raw: unknown): DismissedDuplicatesByLogin {
  if (!isRecord(raw)) return {};
  const out: DismissedDuplicatesByLogin = {};
  for (const [loginId, value] of Object.entries(raw)) {
    if (!loginId || loginId.length > 320 || UNSAFE_KEYS.has(loginId)) continue;
    const sanitized = sanitizeDismissedPairs(value);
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
    for (const value of Object.values(pairs)) if (value > 0) total++;
  }
  return total;
}

function existingHashesByOwner(
  cards: readonly Pick<ContactCard, 'kind' | 'uid' | 'originalId' | 'id' | 'isShared' | 'accountId'>[],
): Map<string, Set<string>> {
  const existingByOwner = new Map<string, Set<string>>();
  const uidCardsByOwner = new Map<string, Map<string, Array<Pick<ContactCard, 'originalId' | 'id'>>>>();
  for (const card of cards) {
    if (card.kind === 'group') continue;
    const tag = cardOwnerTag(card);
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
  return existingByOwner;
}

export interface MarkDismissedResult {
  ok: boolean;
  /** True when the entry could not fit within the count or byte ceiling; nothing was evicted. */
  limitReached?: boolean;
  /** True when every key in `entryKeys` was already active (no-op). */
  alreadyActive?: boolean;
  next: DismissedDuplicatePairs;
}

/**
 * Adds `entryKeys` as "not a duplicate" for one login without silently dropping
 * live marks. When a new mark doesn't fit and `loadedCards` is passed (meaning
 * contacts are loaded from the server and no load is running), entries NONE of
 * whose cards are in `loadedCards` may make room oldest first; otherwise the
 * call refuses cleanly with `limitReached: true` and leaves `current` untouched.
 */
export function tryMarkPairsNotDuplicate(
  current: DismissedDuplicatePairs | undefined,
  entryKeys: readonly string[],
  now = Date.now(),
  loadedCards?: readonly Pick<ContactCard, 'kind' | 'uid' | 'originalId' | 'id' | 'isShared' | 'accountId'>[],
): MarkDismissedResult {
  const validNew = entryKeys.filter((k) => isValidPairKey(k));
  if (validNew.length === 0) return { ok: true, alreadyActive: true, next: current ?? {} };
  if (current && validNew.every((k) => (current[k] ?? 0) > 0)) {
    return { ok: true, alreadyActive: true, next: current };
  }

  const base = withoutExpiredTombstones(sanitizeDismissedPairs(current), now);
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

  const fits = () => {
    const active = [...activeMap.entries()];
    return active.length <= MAX_DISMISSED_DUPLICATE_PAIRS && entriesByteSize(active) <= MAX_DISMISSED_PAIRS_BYTES;
  };

  if (!fits() && loadedCards) {
    // Only entries NONE of whose cards exist in the loaded list may make room, oldest first,
    // stopping as soon as the new mark fits.
    const existing = existingHashesByOwner(loadedCards);
    const newSet = new Set(validNew);
    const gone = [...activeMap.entries()]
      .filter(([k]) => {
        if (newSet.has(k)) return false;
        const parsed = parseEntryKey(k);
        if (!parsed) return false;
        const hashes = existing.get(parsed.ownerTag);
        return !hashes || parsed.cards.every((h) => !hashes.has(h));
      })
      .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1));
    for (const [k, v] of gone) {
      activeMap.delete(k);
      tombstoneMap.set(k, -nextPairStamp(v, now));
      if (fits()) break;
    }
  }

  if (!fits()) return { ok: false, limitReached: true, next: current ?? {} };

  const active = [...activeMap.entries()];
  const tombstones = trimTombstones([...tombstoneMap.entries()]);

  return { ok: true, next: canonicalObject([...active, ...tombstones]) };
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
  const next = withoutExpiredTombstones(sanitizeDismissedPairs(current), now);
  for (const key of entryKeys) {
    const prev = next[key];
    if (prev !== undefined && prev > 0) {
      next[key] = -nextPairStamp(prev, now);
      changed = true;
    }
  }
  return changed ? sanitizeDismissedPairs(next) : current;
}

/**
 * "Remove mark" on `group`: takes back every active entry that contains two or
 * more cards of `group`. Never expands an entry into smaller entries.
 */
export function unmarkGroupNotDuplicate(
  current: DismissedDuplicatePairs | undefined,
  group: readonly CardOwnerRef[],
  now = Date.now(),
): DismissedDuplicatePairs {
  if (!current || group.length < 2) return current ?? {};
  const ownerTag = cardOwnerTag(group[0]);
  const groupHashes = new Set<string>();
  for (const card of group) {
    groupHashes.add(hash64(cardIdentityKey(card)));
    groupHashes.add(hash64(cardFallbackIdKey(card)));
  }

  let changed = false;
  const next = withoutExpiredTombstones(sanitizeDismissedPairs(current), now);
  for (const [key, value] of Object.entries(next)) {
    if (value <= 0) continue;
    const parsed = parseEntryKey(key);
    if (!parsed || parsed.ownerTag !== ownerTag) continue;
    let overlap = 0;
    for (const h of parsed.cards) if (groupHashes.has(h)) overlap++;
    if (overlap < 2) continue;
    changed = true;
    next[key] = -nextPairStamp(value, now);
  }
  return changed ? sanitizeDismissedPairs(next) : current;
}

export interface MergeDismissedUndo {
  restoreKeys: string[];
  removeKeys: string[];
}

/**
 * Takes the cards that actually went away in a merge (`deletedOthers`) out of
 * active entries: the kept card keeps its marks against the rest, and an entry
 * with fewer than two cards left is taken back. Returns an undo patch so merge
 * Undo restores the entries as they were.
 */
export function forgetMergedCards(
  current: DismissedDuplicatePairs | undefined,
  keep: CardOwnerRef,
  deletedOthers: readonly CardOwnerRef[],
  now = Date.now(),
): { next: DismissedDuplicatePairs; undo: MergeDismissedUndo | null } {
  if (!current || deletedOthers.length === 0) return { next: current ?? {}, undo: null };
  const ownerTag = cardOwnerTag(keep);
  const keepPrimary = hash64(cardIdentityKey(keep));
  const keepFallback = hash64(cardFallbackIdKey(keep));
  const deletedHashes = new Set<string>();
  for (const card of deletedOthers) {
    const primary = hash64(cardIdentityKey(card));
    const fallback = hash64(cardFallbackIdKey(card));
    if (primary !== keepPrimary) deletedHashes.add(primary);
    if (fallback !== keepFallback) deletedHashes.add(fallback);
  }
  if (deletedHashes.size === 0) return { next: current, undo: null };

  let changed = false;
  const restoreKeys: string[] = [];
  const removeKeys: string[] = [];
  const next = withoutExpiredTombstones(sanitizeDismissedPairs(current), now);
  for (const [key, value] of Object.entries(next)) {
    if (value <= 0) continue;
    const parsed = parseEntryKey(key);
    if (!parsed || parsed.ownerTag !== ownerTag) continue;
    const remaining = parsed.cards.filter((h) => !deletedHashes.has(h));
    if (remaining.length === parsed.cards.length) continue;

    changed = true;
    restoreKeys.push(key);
    next[key] = -nextPairStamp(value, now);
    if (remaining.length >= 2) {
      const shrunkKey = buildEntryKey(ownerTag, remaining);
      const prev = next[shrunkKey];
      if (!prev || prev < 0) removeKeys.push(shrunkKey);
      next[shrunkKey] = nextPairStamp(prev ? Math.abs(prev) : 0, now);
    }
  }
  if (!changed) return { next: current, undo: null };
  return { next: sanitizeDismissedPairs(next), undo: { restoreKeys, removeKeys } };
}

/** Reverses `forgetMergedCards` when the user clicks Undo on a merge. */
export function undoMergedCards(
  current: DismissedDuplicatePairs | undefined,
  undo: MergeDismissedUndo,
  now = Date.now(),
): DismissedDuplicatePairs {
  const next = withoutExpiredTombstones(sanitizeDismissedPairs(current), now);
  let changed = false;
  for (const key of undo.removeKeys) {
    const prev = next[key];
    if (prev !== undefined && prev > 0) {
      next[key] = -nextPairStamp(prev, now);
      changed = true;
    }
  }
  for (const key of undo.restoreKeys) {
    if (!isValidPairKey(key)) continue;
    const prev = next[key];
    if (!prev || prev < 0) {
      next[key] = nextPairStamp(prev ? Math.abs(prev) : 0, now);
      changed = true;
    }
  }
  return changed ? sanitizeDismissedPairs(next) : (current ?? {});
}

/**
 * Joins two browsers' dismissed maps for the same login: per entry the newer
 * timestamp (`Math.abs(value)`) wins, ties keep `base`. Pure and deterministic.
 */
export function mergeDismissedPairs(
  base: DismissedDuplicatePairs | undefined,
  incoming: DismissedDuplicatePairs | undefined,
): DismissedDuplicatePairs {
  const cleanBase = sanitizeDismissedPairs(base);
  const cleanIncoming = sanitizeDismissedPairs(incoming);
  const out: DismissedDuplicatePairs = { ...cleanBase };
  for (const [key, value] of Object.entries(cleanIncoming)) {
    const existing = out[key];
    if (existing === undefined || Math.abs(value) > Math.abs(existing)) {
      out[key] = value;
    }
  }
  return sanitizeDismissedPairs(out);
}

/**
 * Server-side merge when a settings blob is saved to `/api/settings`: joins per
 * login and per entry. An empty or missing field on either side means "nothing
 * to say" and leaves the other side's entries intact.
 */
export function mergeStoredDismissedDuplicates(
  stored: Record<string, unknown> | null,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const storedRaw = stored?.dismissedContactDuplicates;
  const storedByLogin = isRecord(storedRaw) ? sanitizeDismissedByLogin(storedRaw) : null;
  const incomingRaw = incoming.dismissedContactDuplicates;
  if (!isRecord(incomingRaw)) {
    return storedByLogin && Object.keys(storedByLogin).length > 0
      ? { ...incoming, dismissedContactDuplicates: storedByLogin }
      : incoming;
  }
  const incomingByLogin = sanitizeDismissedByLogin(incomingRaw);
  if (!storedByLogin) {
    return Object.keys(incomingByLogin).length > 0
      ? { ...incoming, dismissedContactDuplicates: incomingByLogin }
      : incoming;
  }
  const merged: DismissedDuplicatesByLogin = { ...storedByLogin };
  for (const [loginId, pairs] of Object.entries(incomingByLogin)) {
    const joined = mergeDismissedPairs(merged[loginId], pairs);
    if (Object.keys(joined).length > 0) merged[loginId] = joined;
  }
  return Object.keys(merged).length > 0 ? { ...incoming, dismissedContactDuplicates: merged } : incoming;
}

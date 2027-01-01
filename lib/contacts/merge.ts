/**
 * Duplicate contacts: finding them and merging several cards into one.
 *
 * Merging keeps the most recently changed card and adds to it what the
 * others have and it lacks: every e-mail address, phone, address, note and
 * the like that isn't already there, and single fields (name, language…) it
 * has none of, from the newest card that has one. Entries are copied as they
 * are, structured parts and order included; nothing of the kept card is
 * rewritten. The other cards are deleted and their group memberships move
 * to the kept card.
 */

import type { ContactCard } from '@/lib/jmap/types';
import { hasStandInName } from '@/lib/contacts/card-name';
import {
  cardCanonicalOrderKey,
  cardFallbackIdKey,
  cardIdentityKey,
  duplicatePairKey,
  hash64,
  parsePairKey,
} from '@/lib/contacts/not-duplicates';

// ─── Finding duplicates ─────────────────────────────────────────────────────

function fold(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function nameWords(card: ContactCard): string[] {
  const components = card.name?.components ?? [];
  const parts = components
    .filter((c) => c.kind === 'given' || c.kind === 'surname' || c.kind === 'given2')
    .map((c) => c.value);
  const text = parts.length > 0 ? parts.join(' ') : card.name?.full ?? '';
  return fold(text).split(/[\s,]+/).filter(Boolean);
}

/** The name as a key: case, accents, order and commas don't count ("Müller, Anna" = "anna muller"). */
export function nameKey(card: ContactCard): string {
  const key = nameWords(card).sort().join(' ');
  return key.length >= 3 ? key : '';
}

/** The phone's last eight digits, so "+49 30 550000" and "030 550000" match. */
export function phoneKey(number: string): string {
  const digits = number.replace(/\D/g, '');
  return digits.length >= 7 ? digits.slice(-8) : '';
}

/** Cards of one account and the same shared account can be merged. */
export function ownerKey(card: Pick<ContactCard, 'localAccountId' | 'isShared' | 'accountId'>): string {
  return `${card.localAccountId ?? ''}|${card.isShared ? card.accountId ?? '' : ''}`;
}

/** One letter changed, added or left out: "Meier" and "Meyer". */
function oneLetterApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
}

/** The same word, an initial or short form of it ("B", "Ben", "Benjamin"), or a spelling one letter off. */
function sameNameWord(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (long.startsWith(short) && (short.length !== 2 || short === long)) return true;
  return short.length >= 5 && oneLetterApart(short, long);
}

/** Whether two names can be one person's: every word of the shorter one is in the other. */
function namesAlike(a: string[], b: string[]): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const left = [...long];
  return short.length > 0 && short.every((word) => {
    const at = left.findIndex((other) => sameNameWord(word, other));
    if (at >= 0) left.splice(at, 1);
    return at >= 0;
  });
}

interface PhoneOwner {
  index: number;
  /** Empty when only the card's address or number stands in for a name. */
  words: string[];
  emails: Set<string>;
}

function phoneOwner(card: ContactCard, index: number, emails: Set<string>): PhoneOwner {
  const unnamed = hasStandInName({ name: card.name, emails: card.emails, phones: card.phones });
  // "Mueller" is "Müller" typed without the umlaut.
  const words = unnamed ? [] : nameWords(card)
    .map((word) => word.replace(/ß/g, 'ss').replace(/([aou])e/g, '$1').replace(/[^\p{L}\p{N}]/gu, ''))
    .filter(Boolean);
  return { index, words, emails };
}

/** Two people for sure: both have a name and an address, and neither fits the other's. */
function differentPeople(a: PhoneOwner, b: PhoneOwner): boolean {
  return a.words.length > 0 && b.words.length > 0 && a.emails.size > 0 && b.emails.size > 0
    && ![...a.emails].some((address) => b.emails.has(address)) && !namesAlike(a.words, b.words);
}

/**
 * Dismissed pairs to keep apart in `findDuplicateGroups`: either a flat set of
 * pair keys (single login / tests) or one active set per login id with the
 * active login for unprefixed cards.
 */
export type DismissedPairsLookup =
  | ReadonlySet<string>
  | {
      pairsByLogin: Readonly<Record<string, ReadonlySet<string>>>;
      activeLoginId?: string;
    };

const MAX_CONFLICT_SPLITS = 64;

function dismissedSetFor(
  lookup: DismissedPairsLookup | undefined,
  loginId: string | undefined,
): ReadonlySet<string> | undefined {
  if (!lookup) return undefined;
  if (lookup instanceof Set || 'has' in lookup) {
    const set = lookup as ReadonlySet<string>;
    return set.size > 0 ? set : undefined;
  }
  const key = loginId || lookup.activeLoginId;
  if (!key) return undefined;
  const set = lookup.pairsByLogin[key];
  return set && set.size > 0 ? set : undefined;
}

function hasAnyDismissed(lookup: DismissedPairsLookup | undefined): boolean {
  if (!lookup) return false;
  if (lookup instanceof Set || 'has' in lookup) return (lookup as ReadonlySet<string>).size > 0;
  return Object.values(lookup.pairsByLogin).some((set) => set.size > 0);
}

/** Extracts the individual card hashes that appear in any pair of `set`, for O(|G|) skip checks. */
function cardHashesInPairs(set: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  for (const key of set) {
    const parsed = parsePairKey(key);
    if (parsed) {
      out.add(parsed.a);
      out.add(parsed.b);
    }
  }
  return out;
}

/**
 * Connected components of `adj` restricted to `vertices` (sorted ascending),
 * returning only components of size >= 2 (each sorted ascending).
 */
function connectedComponentsOf(vertices: readonly number[], adj: readonly ReadonlySet<number>[]): number[][] {
  const allowed = new Set(vertices);
  const visited = new Set<number>();
  const components: number[][] = [];
  for (const start of vertices) {
    if (visited.has(start)) continue;
    const comp: number[] = [];
    const queue = [start];
    visited.add(start);
    while (queue.length > 0) {
      const cur = queue.pop()!;
      comp.push(cur);
      for (const next of adj[cur]) {
        if (allowed.has(next) && !visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    if (comp.length >= 2) {
      comp.sort((a, b) => a - b);
      components.push(comp);
    }
  }
  return components;
}

/**
 * Enumerates maximal independent sets of `(vertices, conflictAdj)` via
 * Bron-Kerbosch with pivoting (on the complement compatibility graph), capped
 * at `MAX_CONFLICT_SPLITS` sets. Vertices are kept in canonical order so the
 * output is independent of input card order.
 */
function maximalIndependentSets(
  vertices: readonly number[],
  conflictAdj: readonly ReadonlySet<number>[],
): { sets: number[][]; hitCap: boolean } {
  const sets: number[][] = [];
  let hitCap = false;
  const compatible = (u: number, v: number) => u !== v && !conflictAdj[u].has(v);

  const bk = (r: number[], p: number[], x: number[]) => {
    if (hitCap) return;
    if (p.length === 0 && x.length === 0) {
      sets.push([...r]);
      if (sets.length >= MAX_CONFLICT_SPLITS) hitCap = true;
      return;
    }
    // Pivot u in P ∪ X maximizing compatible neighbors in P.
    let pivot = p[0] ?? x[0];
    let bestCount = -1;
    for (const u of [...p, ...x]) {
      let count = 0;
      for (const v of p) if (compatible(u, v)) count++;
      if (count > bestCount) {
        bestCount = count;
        pivot = u;
      }
    }
    const candidates = p.filter((v) => !compatible(pivot, v));
    const pLeft = [...p];
    const xNext = [...x];
    for (const v of candidates) {
      if (hitCap) return;
      const pSub = pLeft.filter((w) => compatible(v, w));
      const xSub = xNext.filter((w) => compatible(v, w));
      bk([...r, v], pSub, xSub);
      const idx = pLeft.indexOf(v);
      if (idx >= 0) pLeft.splice(idx, 1);
      xNext.push(v);
    }
  };

  bk([], [...vertices], []);
  return { sets, hitCap };
}

function isSubset(small: readonly number[], large: readonly number[]): boolean {
  if (small.length > large.length) return false;
  let j = 0;
  for (let i = 0; i < small.length; i++) {
    while (j < large.length && large[j] < small[i]) j++;
    if (j >= large.length || large[j] !== small[i]) return false;
  }
  return true;
}

/**
 * Splits a connected component that contains one or more dismissed pairs into
 * inclusion-maximal conflict-free connected groups.
 *
 * Guarantees:
 * - No dismissed pair ever appears in the same group (not even via a third card).
 * - Every non-dismissed direct match edge appears in at least one emitted group.
 * - Output is 100% deterministic and independent of input card order.
 */
function splitConflictGroup(
  group: readonly ContactCard[],
  dismissed: ReadonlySet<string>,
  sharedPhones: ReadonlySet<string>,
): ContactCard[][] {
  const sorted = [...group].sort((a, b) => {
    const ka = cardCanonicalOrderKey(a);
    const kb = cardCanonicalOrderKey(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  const n = sorted.length;
  const conflictAdj: Array<Set<number>> = Array.from({ length: n }, () => new Set());
  const matchAdj: Array<Set<number>> = Array.from({ length: n }, () => new Set());

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const pk = duplicatePairKey(sorted[i], sorted[j]);
      if (pk && dismissed.has(pk)) {
        conflictAdj[i].add(j);
        conflictAdj[j].add(i);
      }
    }
  }

  const addMatchEdge = (i: number, j: number) => {
    if (i === j || conflictAdj[i].has(j)) return;
    matchAdj[i].add(j);
    matchAdj[j].add(i);
  };

  const owner = ownerKey(sorted[0]);
  const byName = new Map<string, number[]>();
  const byEmail = new Map<string, number[]>();
  const byPhone = new Map<string, PhoneOwner[]>();

  sorted.forEach((card, i) => {
    const name = nameKey(card);
    if (name) {
      const list = byName.get(name);
      if (list) list.push(i);
      else byName.set(name, [i]);
    }
    const emails = new Set<string>();
    for (const email of Object.values(card.emails ?? {})) {
      const address = email?.address?.trim().toLowerCase();
      if (!address) continue;
      emails.add(address);
      const list = byEmail.get(address);
      if (list) list.push(i);
      else byEmail.set(address, [i]);
    }
    const phones = new Set<string>();
    for (const phone of Object.values(card.phones ?? {})) {
      const key = phone?.number && !phone.features?.fax ? phoneKey(phone.number) : '';
      if (key) phones.add(`${owner}|${key}`);
    }
    for (const key of phones) {
      const list = byPhone.get(key);
      const entry = phoneOwner(card, i, emails);
      if (list) list.push(entry);
      else byPhone.set(key, [entry]);
    }
  });

  for (const bucket of byName.values()) {
    for (let a = 0; a < bucket.length; a++) {
      for (let b = a + 1; b < bucket.length; b++) addMatchEdge(bucket[a], bucket[b]);
    }
  }
  for (const bucket of byEmail.values()) {
    for (let a = 0; a < bucket.length; a++) {
      for (let b = a + 1; b < bucket.length; b++) addMatchEdge(bucket[a], bucket[b]);
    }
  }
  for (const [phoneBucketKey, owners] of byPhone) {
    const shared = sharedPhones.has(phoneBucketKey);
    for (let a = 0; a < owners.length; a++) {
      for (let b = a + 1; b < owners.length; b++) {
        if (!shared || namesAlike(owners[a].words, owners[b].words)) {
          addMatchEdge(owners[a].index, owners[b].index);
        }
      }
    }
  }

  const allIndices = Array.from({ length: n }, (_, i) => i);
  const components = connectedComponentsOf(allIndices, matchAdj);
  const emitted: number[][] = [];

  for (const comp of components) {
    const compSet = new Set(comp);
    const conflictVertices: number[] = [];
    const freeVertices: number[] = [];
    for (const v of comp) {
      let hasConflict = false;
      for (const other of conflictAdj[v]) {
        if (compSet.has(other)) {
          hasConflict = true;
          break;
        }
      }
      if (hasConflict) conflictVertices.push(v);
      else freeVertices.push(v);
    }

    if (conflictVertices.length === 0) {
      emitted.push(comp);
      continue;
    }

    const { sets, hitCap } = maximalIndependentSets(conflictVertices, conflictAdj);
    const seenKeys = new Set<string>();
    const rawCandidates: number[][] = [];
    for (const indSet of sets) {
      const allowed = [...freeVertices, ...indSet].sort((a, b) => a - b);
      for (const sub of connectedComponentsOf(allowed, matchAdj)) {
        const key = sub.join(',');
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          rawCandidates.push(sub);
        }
      }
    }

    // Keep only inclusion-maximal conflict-free connected groups.
    rawCandidates.sort((a, b) => b.length - a.length);
    const maximal: number[][] = [];
    for (const cand of rawCandidates) {
      if (!maximal.some((bigger) => isSubset(cand, bigger))) maximal.push(cand);
    }

    // Safety fallback if the cap triggered: cover any remaining uncovered match edge as a pair.
    if (hitCap) {
      for (const u of comp) {
        for (const v of matchAdj[u]) {
          if (v <= u || !compSet.has(v)) continue;
          const covered = maximal.some((g) => g.includes(u) && g.includes(v));
          if (!covered) maximal.push([u, v]);
        }
      }
    }

    emitted.push(...maximal);
  }

  emitted.sort((a, b) => {
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) {
      if (a[i] !== b[i]) return a[i] - b[i];
    }
    return a.length - b.length;
  });

  return emitted.map((indices) => indices.map((i) => sorted[i]));
}

/**
 * Groups of likely duplicates within one account: the same name, e-mail
 * address or phone. A number two different people have, such as a company's
 * main line, says nothing about anybody: there the names have to be alike
 * too. Fax numbers never count. Pairs in `dismissed` never appear in the same
 * group, not even through a third card.
 */
export function findDuplicateGroups(
  contacts: ContactCard[],
  dismissed?: DismissedPairsLookup,
): ContactCard[][] {
  const cards = contacts.filter((c) => c.kind !== 'group');
  const parent = cards.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const seen = new Map<string, number>();
  const link = (key: string, i: number) => {
    const first = seen.get(key);
    if (first === undefined) seen.set(key, i);
    else parent[find(i)] = find(first);
  };
  const byPhone = new Map<string, PhoneOwner[]>();
  cards.forEach((card, i) => {
    const owner = ownerKey(card);
    const name = nameKey(card);
    if (name) link(`n|${owner}|${name}`, i);
    const emails = new Set<string>();
    for (const email of Object.values(card.emails ?? {})) {
      const address = email?.address?.trim().toLowerCase();
      if (!address) continue;
      emails.add(address);
      link(`e|${owner}|${address}`, i);
    }
    const phones = new Set<string>();
    for (const phone of Object.values(card.phones ?? {})) {
      const key = phone?.number && !phone.features?.fax ? phoneKey(phone.number) : '';
      if (key) phones.add(`${owner}|${key}`);
    }
    for (const key of phones) byPhone.set(key, [...(byPhone.get(key) ?? []), phoneOwner(card, i, emails)]);
  });

  const checkDismissed = hasAnyDismissed(dismissed);
  const sharedPhones = checkDismissed ? new Set<string>() : null;
  for (const [phoneBucketKey, owners] of byPhone) {
    const shared = owners.some((a, n) => owners.slice(n + 1).some((b) => differentPeople(a, b)));
    if (shared && sharedPhones) sharedPhones.add(phoneBucketKey);
    owners.forEach((a, n) => {
      for (const b of owners.slice(n + 1)) {
        if (find(a.index) !== find(b.index) && (!shared || namesAlike(a.words, b.words))) parent[find(b.index)] = find(a.index);
      }
    });
  }
  const groups = new Map<number, ContactCard[]>();
  cards.forEach((card, i) => {
    const root = find(i);
    groups.set(root, [...(groups.get(root) ?? []), card]);
  });
  const rawGroups = [...groups.values()].filter((g) => g.length > 1);
  if (!checkDismissed) return rawGroups;

  const hashCache = new WeakMap<ReadonlySet<string>, Set<string>>();
  const hashesOf = (set: ReadonlySet<string>) => {
    let cached = hashCache.get(set);
    if (!cached) {
      cached = cardHashesInPairs(set);
      hashCache.set(set, cached);
    }
    return cached;
  };

  const out: ContactCard[][] = [];
  for (const group of rawGroups) {
    const dismissedSet = dismissedSetFor(dismissed, group[0].localAccountId);
    if (!dismissedSet) {
      out.push(group);
      continue;
    }
    if (group.length === 2) {
      const pk = duplicatePairKey(group[0], group[1]);
      if (!pk || !dismissedSet.has(pk)) out.push(group);
      continue;
    }
    const cardHashes = hashesOf(dismissedSet);
    // Quick check: at least two cards in the group must appear in a dismissed pair.
    let hits = 0;
    const seenIds = new Set<string>();
    const dupIds = new Set<string>();
    for (const card of group) {
      const idKey = cardIdentityKey(card);
      if (seenIds.has(idKey)) dupIds.add(idKey);
      else seenIds.add(idKey);
      if (cardHashes.has(hash64(idKey))) hits++;
    }
    if (hits < 2 && dupIds.size > 0) {
      for (const card of group) {
        if (dupIds.has(cardIdentityKey(card)) && cardHashes.has(hash64(cardFallbackIdKey(card)))) hits++;
      }
    }
    if (hits < 2) {
      out.push(group);
      continue;
    }
    out.push(...splitConflictGroup(group, dismissedSet, sharedPhones!));
  }
  return out;
}

// ─── Merging ────────────────────────────────────────────────────────────────

/** Maps of entries: everything the cards have, without exact repeats. */
const MULTI_KEYS = [
  'emails', 'phones', 'addresses', 'onlineServices', 'notes', 'nicknames', 'organizations', 'titles',
  'anniversaries', 'personalInfo', 'relatedTo', 'cryptoKeys', 'links', 'directories', 'preferredLanguages',
  'calendars', 'schedulingAddresses',
] as const;

/** One value per card: the kept card's, else the newest other card's. */
const SINGLE_KEYS = ['name', 'language', 'speakToAs'] as const;

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort()
      .filter((k) => k !== 'pref' && (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function addressText(entry: Record<string, unknown>): string {
  const components = entry.components as Array<{ kind: string; value: string }> | undefined;
  const parts = components?.length
    ? components.filter((c) => c.kind !== 'separator').map((c) => c.value)
    : ['street', 'locality', 'region', 'postcode', 'country'].map((k) => entry[k] as string | undefined);
  const text = parts.filter(Boolean).join(' ') || (entry.full as string | undefined) || (entry.fullAddress as string | undefined) || '';
  return fold(text);
}

/** What makes two entries of a map the same thing. */
function entrySignature(key: typeof MULTI_KEYS[number], entry: Record<string, unknown>): string {
  switch (key) {
    case 'emails': return String(entry.address ?? '').trim().toLowerCase();
    case 'phones': return phoneKey(String(entry.number ?? '')) || String(entry.number ?? '').replace(/\s/g, '');
    case 'addresses': return addressText(entry);
    case 'onlineServices': return String(entry.uri ?? entry.user ?? '').trim().toLowerCase();
    case 'notes': return String(entry.note ?? '').trim();
    case 'nicknames': return fold(String(entry.name ?? ''));
    case 'organizations': return fold(`${entry.name ?? ''} ${stable(entry.units ?? [])}`);
    case 'titles': return fold(String(entry.name ?? ''));
    default: return stable(entry);
  }
}

function hasValue(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (typeof value === 'object') {
    if (Array.isArray(value)) return value.length > 0;
    const name = value as { components?: unknown[]; full?: string };
    if ('components' in name || 'full' in name) return (name.components?.length ?? 0) > 0 || !!name.full?.trim();
    return Object.keys(value).length > 0;
  }
  return true;
}

function updatedAt(card: ContactCard): number {
  const t = card.updated ? Date.parse(card.updated) : NaN;
  return Number.isNaN(t) ? -Infinity : t;
}

function freeKey(map: Record<string, unknown>, key: string): string {
  if (!(key in map)) return key;
  for (let n = 1; ; n++) if (!(`${key}m${n}` in map)) return `${key}m${n}`;
}

export interface MergePlan {
  /** The card that stays: the most recently changed one. */
  keep: ContactCard;
  /** The cards that are deleted, newest first. */
  others: ContactCard[];
  /** What the kept card gets: only the properties that change, each in full. */
  patch: Partial<ContactCard>;
  /** The kept card as it will be. */
  result: ContactCard;
}

/** How the cards become one; the first card stays when none says when it changed. */
export function planMerge(cards: ContactCard[]): MergePlan {
  const order = cards.map((card, i) => ({ card, i }))
    .sort((a, b) => updatedAt(b.card) - updatedAt(a.card) || a.i - b.i)
    .map((x) => x.card);
  const [keep, ...others] = order;
  const result = structuredClone(keep) as ContactCard;
  const record = result as unknown as Record<string, unknown>;

  for (const other of others) {
    const source = other as unknown as Record<string, unknown>;
    // Organisation ids of this card as the merged card has them, for its titles.
    const orgIds = new Map<string, string>();

    for (const key of MULTI_KEYS) {
      const from = source[key] as Record<string, Record<string, unknown>> | undefined;
      if (!from || Object.keys(from).length === 0) continue;
      const into = (record[key] ?? {}) as Record<string, Record<string, unknown>>;
      const signatures = new Map(Object.entries(into).map(([k, e]) => [entrySignature(key, e ?? {}), k]));
      const hasPref = Object.values(into).some((e) => e?.pref != null);
      let changed = false;
      for (const [entryKey, entry] of Object.entries(from)) {
        if (!entry) continue;
        const signature = entrySignature(key, entry);
        const existing = signatures.get(signature);
        if (existing !== undefined && signature !== '') {
          if (key === 'organizations') orgIds.set(entryKey, existing);
          continue;
        }
        const copy = structuredClone(entry);
        if (hasPref) delete copy.pref;
        if (key === 'titles' && typeof copy.organizationId === 'string') {
          const mapped = orgIds.get(copy.organizationId);
          if (mapped) copy.organizationId = mapped;
        }
        const newKey = freeKey(into, entryKey);
        if (key === 'organizations') orgIds.set(entryKey, newKey);
        into[newKey] = copy;
        signatures.set(signature, newKey);
        changed = true;
      }
      if (changed) record[key] = into;
    }

    if (result.kind === 'group' && other.kind === 'group' && other.members) {
      const members = new Map(Object.entries(result.members ?? {}));
      const listed = new Set([...members].filter(([, on]) => on).map(([key]) => bareUid(key)));
      for (const [key, on] of Object.entries(other.members)) {
        if (!on || listed.has(bareUid(key))) continue;
        members.set(key, true);
        listed.add(bareUid(key));
      }
      result.members = Object.fromEntries(members);
    }

    // Categories: all of them.
    for (const [keyword, on] of Object.entries(other.keywords ?? {})) {
      if (on && !result.keywords?.[keyword]) result.keywords = { ...(result.keywords ?? {}), [keyword]: true };
    }

    for (const key of SINGLE_KEYS) {
      // An address or organization standing in for a name gives way to a real one.
      const missing = !hasValue(record[key]) || (key === 'name' && hasStandInName(result) && !hasStandInName(other));
      if (missing && hasValue(source[key])) record[key] = structuredClone(source[key]);
    }

    // A photo only when the kept card has none.
    const hasPhoto = Object.values(result.media ?? {}).some((m) => m?.kind === 'photo');
    const photo = Object.entries(other.media ?? {}).find(([, m]) => m?.kind === 'photo');
    if (!hasPhoto && photo) {
      result.media = { ...(result.media ?? {}), [freeKey(result.media ?? {}, photo[0])]: structuredClone(photo[1]) };
    }
  }

  const patch: Partial<ContactCard> = {};
  const before = keep as unknown as Record<string, unknown>;
  for (const key of [...MULTI_KEYS, ...SINGLE_KEYS, 'keywords', 'media', 'members'] as const) {
    if (stable(record[key] ?? null) !== stable(before[key] ?? null)) {
      (patch as Record<string, unknown>)[key] = record[key];
    }
  }
  return { keep, others, patch, result };
}

/** The keys a group's `members` may list a card under. */
export function memberKeys(card: ContactCard): string[] {
  const keys = new Set<string>();
  const uid = card.uid;
  if (uid) {
    keys.add(uid);
    if (uid.startsWith('urn:uuid:')) keys.add(uid.slice(9));
    else keys.add(`urn:uuid:${uid}`);
  }
  if (card.originalId) keys.add(card.originalId);
  keys.add(card.id);
  return [...keys];
}

/** A member key without the `urn:uuid:` some clients put in front of a uid. */
export const bareUid = (key: string) => (key.startsWith('urn:uuid:') ? key.slice(9) : key);

/**
 * A group's member keys name cards of its own account and login. Cards of
 * other accounts can share a server id with them, and with every login listed
 * (Pro interface, desktop) the same card can be there once per login.
 */
function sameAccount(group: ContactCard, card: ContactCard): boolean {
  const same = (a?: string, b?: string) => !a || !b || a === b;
  return same(group.accountId, card.accountId) && same(group.localAccountId, card.localAccountId);
}

/**
 * The groups that list `card` as a member, by id or uid with or without
 * `urn:uuid:`, as the group's member list matches it (#1881).
 */
export function groupsOfContact(groups: ContactCard[], card: ContactCard): ContactCard[] {
  const keys = new Set(memberKeys(card).map(bareUid));
  return groups.filter((group) => group.id !== card.id && sameAccount(group, card)
    && Object.entries(group.members ?? {}).some(([key, on]) => on && keys.has(bareUid(key))));
}

/** The cards `group` lists as members, matched the same way as groupsOfContact. */
export function membersOfGroup(group: ContactCard, cards: ContactCard[]): ContactCard[] {
  const listed = new Set(Object.entries(group.members ?? {}).filter(([, on]) => on).map(([key]) => bareUid(key)));
  if (listed.size === 0) return [];
  return cards.filter((card) => card.id !== group.id && sameAccount(group, card)
    && memberKeys(card).some((key) => listed.has(bareUid(key))));
}

/**
 * The groups that list one of the merged cards, with their new members: the
 * merged cards out, the kept card in (under its uid, as "Add to group" does).
 */
export function planGroupMoves(
  groups: ContactCard[],
  keep: ContactCard,
  others: ContactCard[],
): Array<{ group: ContactCard; members: Record<string, boolean> }> {
  const moves: Array<{ group: ContactCard; members: Record<string, boolean> }> = [];
  for (const group of groups) {
    if (group.kind !== 'group' || !group.members) continue;
    const merged = others.filter((card) => groupsOfContact([group], card).length > 0);
    if (merged.length === 0) continue;
    const mergedKeys = new Set(merged.flatMap(memberKeys).map(bareUid));
    const members = Object.fromEntries(Object.entries(group.members).filter(([key, on]) => !(on && mergedKeys.has(bareUid(key)))));
    if (groupsOfContact([{ ...group, members }], keep).length === 0) members[keep.uid || keep.originalId || keep.id] = true;
    moves.push({ group, members });
  }
  return moves;
}

/**
 * Rewrites a group card's member keys when an imported member card was matched
 * to an existing card under another uid (or to an earlier card in the same
 * file) and is not imported as a new copy of its own.
 */
export function remapImportedGroupMembers(
  card: ContactCard,
  memberMap: ReadonlyMap<string, string>,
): ContactCard {
  if (card.kind !== 'group' || !card.members || memberMap.size === 0) return card;
  let changed = false;
  const members: Record<string, boolean> = {};
  for (const [key, on] of Object.entries(card.members)) {
    if (!on) continue;
    const mapped = memberMap.get(bareUid(key));
    if (mapped && bareUid(mapped) !== bareUid(key)) {
      members[mapped] = true;
      changed = true;
    } else {
      members[key] = true;
    }
  }
  return changed ? { ...card, members } : card;
}

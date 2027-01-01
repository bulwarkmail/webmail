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
  buildDismissedEntryIndex,
  cardCanonicalOrderKey,
  cardFallbackIdKey,
  cardIdentityKey,
  cardOwnerTag,
  hash64,
  isPairDismissedInIndex,
  type DismissedEntryIndex,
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

/**
 * Maximum split groups emitted for one raw duplicate component that contains
 * dismissed pairs. Beyond 200 groups (e.g. hundreds of look-alike cards with
 * many independent marks), further combinations are omitted so the list and
 * main thread stay responsive; the first 200 groups are deterministic and
 * independent of input card order.
 */
const MAX_SPLIT_GROUPS = 200;
const BITSET_WORDS = Math.ceil(MAX_SPLIT_GROUPS / 32);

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

/**
 * Splits a raw duplicate component that contains one or more dismissed pairs
 * into deterministic, conflict-free groups:
 * 1. Cards in no dismissed pair of this component ("free") are joined as on
 *    main into connected cores.
 * 2. Marked cards (in canonical order) each grow from every touched core or
 *    unmarked match not yet covered by an earlier result, pulling in further
 *    compatible marked cards (and touched cores) in the same canonical order.
 * 3. Duplicates and strict subsets are dropped, keeping groups of size >= 2,
 *    capped at `MAX_SPLIT_GROUPS`.
 */
function splitConflictGroup(
  group: readonly ContactCard[],
  dismissedIndex: DismissedEntryIndex,
  sharedPhones: ReadonlySet<string>,
): ContactCard[][] {
  const sorted = [...group].sort((a, b) => {
    const ka = cardCanonicalOrderKey(a);
    const kb = cardCanonicalOrderKey(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  const n = sorted.length;

  // Build conflict adjacency in O(n + entries) by indexing card hashes once instead of O(n^2) pair hashing.
  const conflictAdj: Array<Set<number>> = Array.from({ length: n }, () => new Set());
  const ownerTag = cardOwnerTag(sorted[0]);
  const byHash = new Map<string, number[]>();
  const seenIdKeys = new Set<string>();
  const dupIdKeys = new Set<string>();
  for (const card of sorted) {
    const idKey = cardIdentityKey(card);
    if (seenIdKeys.has(idKey)) dupIdKeys.add(idKey);
    else seenIdKeys.add(idKey);
  }
  const addHash = (h: string, idx: number) => {
    const list = byHash.get(h);
    if (list) list.push(idx);
    else byHash.set(h, [idx]);
  };
  for (let i = 0; i < n; i++) {
    const idKey = cardIdentityKey(sorted[i]);
    const h = hash64(idKey);
    if (dismissedIndex.cardHashes.has(h)) addHash(h, i);
    if (dupIdKeys.has(idKey)) {
      const fh = hash64(cardFallbackIdKey(sorted[i]));
      if (dismissedIndex.cardHashes.has(fh)) addHash(fh, i);
    }
  }
  for (const entry of dismissedIndex.entries) {
    if (entry.ownerTag !== ownerTag) continue;
    const slots: number[][] = [];
    for (const h of entry.cards) {
      const list = byHash.get(h);
      if (list) slots.push(list);
    }
    if (slots.length < 2) continue;
    for (let a = 0; a < slots.length; a++) {
      for (let b = a + 1; b < slots.length; b++) {
        for (const u of slots[a]) {
          for (const v of slots[b]) {
            if (u !== v) {
              conflictAdj[u].add(v);
              conflictAdj[v].add(u);
            }
          }
        }
      }
    }
  }

  const isMarked = new Uint8Array(n);
  const freeVertices: number[] = [];
  const markedVertices: number[] = [];
  for (let i = 0; i < n; i++) {
    if (conflictAdj[i].size > 0) {
      isMarked[i] = 1;
      markedVertices.push(i);
    } else {
      freeVertices.push(i);
    }
  }
  if (markedVertices.length === 0) return [sorted];

  // Index direct match buckets in O(n) (avoiding O(n^2) edge materialization for large buckets).
  const owner = ownerKey(sorted[0]);
  const nameKeyToId = new Map<string, number>();
  const emailKeyToId = new Map<string, number>();
  const plainPhoneKeyToId = new Map<string, number>();
  const nameBucketOf = new Int32Array(n).fill(-1);
  const emailBucketsOf: number[][] = Array.from({ length: n }, () => []);
  const plainPhoneBucketsOf: number[][] = Array.from({ length: n }, () => []);
  const nameBuckets: number[][] = [];
  const emailBuckets: number[][] = [];
  const plainPhoneBuckets: number[][] = [];
  const bySharedPhone = new Map<string, PhoneOwner[]>();

  const intern = (map: Map<string, number>, list: number[][], key: string, idx: number) => {
    let id = map.get(key);
    if (id === undefined) {
      id = list.length;
      map.set(key, id);
      list.push([idx]);
    } else {
      list[id].push(idx);
    }
    return id;
  };

  sorted.forEach((card, i) => {
    const name = nameKey(card);
    if (name) nameBucketOf[i] = intern(nameKeyToId, nameBuckets, name, i);
    const emails = new Set<string>();
    for (const email of Object.values(card.emails ?? {})) {
      const address = email?.address?.trim().toLowerCase();
      if (!address || emails.has(address)) continue;
      emails.add(address);
      emailBucketsOf[i].push(intern(emailKeyToId, emailBuckets, address, i));
    }
    const phones = new Set<string>();
    for (const phone of Object.values(card.phones ?? {})) {
      const key = phone?.number && !phone.features?.fax ? phoneKey(phone.number) : '';
      if (!key) continue;
      const fullKey = `${owner}|${key}`;
      if (phones.has(fullKey)) continue;
      phones.add(fullKey);
      if (sharedPhones.has(fullKey)) {
        const list = bySharedPhone.get(fullKey);
        const entry = phoneOwner(card, i, emails);
        if (list) list.push(entry);
        else bySharedPhone.set(fullKey, [entry]);
      } else {
        plainPhoneBucketsOf[i].push(intern(plainPhoneKeyToId, plainPhoneBuckets, fullKey, i));
      }
    }
  });

  // Shared phones only match pairs whose names are alike and not dismissed.
  const sharedPhoneAdjSet: Array<Set<number>> = Array.from({ length: n }, () => new Set());
  for (const owners of bySharedPhone.values()) {
    for (let a = 0; a < owners.length; a++) {
      for (let b = a + 1; b < owners.length; b++) {
        const u = owners[a].index;
        const v = owners[b].index;
        if (!conflictAdj[u].has(v) && namesAlike(owners[a].words, owners[b].words)) {
          sharedPhoneAdjSet[u].add(v);
          sharedPhoneAdjSet[v].add(u);
        }
      }
    }
  }
  const sharedPhoneAdj: number[][] = sharedPhoneAdjSet.map((s) => [...s].sort((a, b) => a - b));

  // Step 1: Join free cards among themselves into connected cores via union-find.
  const ufParent = new Int32Array(n);
  for (let i = 0; i < n; i++) ufParent[i] = i;
  const ufFind = (x: number): number => {
    let r = x;
    while (ufParent[r] !== r) r = ufParent[r];
    while (ufParent[x] !== r) {
      const p = ufParent[x];
      ufParent[x] = r;
      x = p;
    }
    return r;
  };
  const ufLinkFreeBucket = (bucket: readonly number[]) => {
    let first = -1;
    for (const v of bucket) {
      if (isMarked[v]) continue;
      if (first < 0) first = v;
      else ufParent[ufFind(v)] = ufFind(first);
    }
  };
  for (const b of nameBuckets) ufLinkFreeBucket(b);
  for (const b of emailBuckets) ufLinkFreeBucket(b);
  for (const b of plainPhoneBuckets) ufLinkFreeBucket(b);
  for (const u of freeVertices) {
    for (const v of sharedPhoneAdj[u]) {
      if (!isMarked[v]) ufParent[ufFind(v)] = ufFind(u);
    }
  }

  const coreMap = new Map<number, number[]>();
  for (const f of freeVertices) {
    const root = ufFind(f);
    const list = coreMap.get(root);
    if (list) list.push(f);
    else coreMap.set(root, [f]);
  }
  const cores: number[][] = [...coreMap.values()].sort((a, b) => a[0] - b[0]);
  const coreOf = new Int32Array(n).fill(-1);
  cores.forEach((core, idx) => {
    for (const f of core) coreOf[f] = idx;
  });

  // Precompute bucket-to-core and bucket-to-marked-vertices indices (all in canonical order).
  const coreNameBuckets: number[][] = Array.from({ length: cores.length }, () => []);
  const coreEmailBuckets: number[][] = Array.from({ length: cores.length }, () => []);
  const corePlainPhoneBuckets: number[][] = Array.from({ length: cores.length }, () => []);
  const coresInNameBucket: number[][] = Array.from({ length: nameBuckets.length }, () => []);
  const coresInEmailBucket: number[][] = Array.from({ length: emailBuckets.length }, () => []);
  const coresInPlainPhoneBucket: number[][] = Array.from({ length: plainPhoneBuckets.length }, () => []);
  const markedInNameBucket: number[][] = Array.from({ length: nameBuckets.length }, () => []);
  const markedInEmailBucket: number[][] = Array.from({ length: emailBuckets.length }, () => []);
  const markedInPlainPhoneBucket: number[][] = Array.from({ length: plainPhoneBuckets.length }, () => []);

  const addUniqueSorted = (arr: number[], val: number) => {
    if (arr.length === 0 || arr[arr.length - 1] !== val) arr.push(val);
  };
  cores.forEach((core, cIdx) => {
    const seenN = new Set<number>();
    const seenE = new Set<number>();
    const seenP = new Set<number>();
    for (const f of core) {
      const nb = nameBucketOf[f];
      if (nb >= 0 && !seenN.has(nb)) {
        seenN.add(nb);
        coreNameBuckets[cIdx].push(nb);
        addUniqueSorted(coresInNameBucket[nb], cIdx);
      }
      for (const eb of emailBucketsOf[f]) {
        if (!seenE.has(eb)) {
          seenE.add(eb);
          coreEmailBuckets[cIdx].push(eb);
          addUniqueSorted(coresInEmailBucket[eb], cIdx);
        }
      }
      for (const pb of plainPhoneBucketsOf[f]) {
        if (!seenP.has(pb)) {
          seenP.add(pb);
          corePlainPhoneBuckets[cIdx].push(pb);
          addUniqueSorted(coresInPlainPhoneBucket[pb], cIdx);
        }
      }
    }
  });
  for (const u of markedVertices) {
    if (nameBucketOf[u] >= 0) markedInNameBucket[nameBucketOf[u]].push(u);
    for (const eb of emailBucketsOf[u]) markedInEmailBucket[eb].push(u);
    for (const pb of plainPhoneBucketsOf[u]) markedInPlainPhoneBucket[pb].push(u);
  }

  const coresTouchedByMarked: number[][] = Array.from({ length: n }, () => []);
  const coreTouchedByAnyMarked = new Uint8Array(cores.length);
  for (const u of markedVertices) {
    const touched = new Set<number>();
    if (nameBucketOf[u] >= 0) for (const c of coresInNameBucket[nameBucketOf[u]]) touched.add(c);
    for (const eb of emailBucketsOf[u]) for (const c of coresInEmailBucket[eb]) touched.add(c);
    for (const pb of plainPhoneBucketsOf[u]) for (const c of coresInPlainPhoneBucket[pb]) touched.add(c);
    for (const nb of sharedPhoneAdj[u]) {
      const c = coreOf[nb];
      if (c >= 0) touched.add(c);
    }
    const list = [...touched].sort((a, b) => a - b);
    coresTouchedByMarked[u] = list;
    for (const c of list) coreTouchedByAnyMarked[c] = 1;
  }

  // O(1) pair coverage and subset checks via a compact bitset over emitted results.
  const inGroups = new Uint32Array(n * BITSET_WORDS);
  const results: number[][] = [];

  const isPairCovered = (u: number, v: number): boolean => {
    const bu = u * BITSET_WORDS;
    const bv = v * BITSET_WORDS;
    for (let w = 0; w < BITSET_WORDS; w++) {
      if ((inGroups[bu + w] & inGroups[bv + w]) !== 0) return true;
    }
    return false;
  };

  const isSubsetOfExisting = (cand: readonly number[]): boolean => {
    if (results.length === 0) return false;
    const b0 = cand[0] * BITSET_WORDS;
    for (let w = 0; w < BITSET_WORDS; w++) {
      let mask = inGroups[b0 + w];
      if (mask === 0) continue;
      for (let i = 1; i < cand.length; i++) {
        mask &= inGroups[cand[i] * BITSET_WORDS + w];
        if (mask === 0) break;
      }
      if (mask !== 0) return true;
    }
    return false;
  };

  const recordResult = (cand: number[]) => {
    if (cand.length < 2 || results.length >= MAX_SPLIT_GROUPS || isSubsetOfExisting(cand)) return;
    const slot = results.length;
    const word = slot >>> 5;
    const bit = 1 << (slot & 31);
    for (const x of cand) inGroups[x * BITSET_WORDS + word] |= bit;
    results.push(cand);
  };

  // Scratch buffers reused across grow() calls to keep allocations minimal.
  const inResult = new Uint8Array(n);
  const blocked = new Uint8Array(n);
  const coreAdded = new Uint8Array(cores.length);
  const activeName = new Uint8Array(nameBuckets.length);
  const activeEmail = new Uint8Array(emailBuckets.length);
  const activePlainPhone = new Uint8Array(plainPhoneBuckets.length);

  const grow = (seedCore: number | null, seedMarked: readonly number[]) => {
    inResult.fill(0);
    blocked.fill(0);
    coreAdded.fill(0);
    activeName.fill(0);
    activeEmail.fill(0);
    activePlainPhone.fill(0);
    const addCore = (c: number) => {
      if (coreAdded[c]) return;
      coreAdded[c] = 1;
      for (const nb of coreNameBuckets[c]) activeName[nb] = 1;
      for (const eb of coreEmailBuckets[c]) activeEmail[eb] = 1;
      for (const pb of corePlainPhoneBuckets[c]) activePlainPhone[pb] = 1;
    };

    const addMarked = (x: number) => {
      if (inResult[x]) return;
      inResult[x] = 1;
      for (const c of conflictAdj[x]) blocked[c] = 1;
      if (nameBucketOf[x] >= 0) activeName[nameBucketOf[x]] = 1;
      for (const eb of emailBucketsOf[x]) activeEmail[eb] = 1;
      for (const pb of plainPhoneBucketsOf[x]) activePlainPhone[pb] = 1;
      for (const c of coresTouchedByMarked[x]) addCore(c);
    };

    const touchesResult = (w: number): boolean => {
      if (nameBucketOf[w] >= 0 && activeName[nameBucketOf[w]]) return true;
      for (const eb of emailBucketsOf[w]) if (activeEmail[eb]) return true;
      for (const pb of plainPhoneBucketsOf[w]) if (activePlainPhone[pb]) return true;
      for (const nb of sharedPhoneAdj[w]) {
        if (inResult[nb]) return true;
        const c = coreOf[nb];
        if (c >= 0 && coreAdded[c]) return true;
      }
      return false;
    };

    if (seedCore !== null) addCore(seedCore);
    for (const x of seedMarked) addMarked(x);

    let grew = true;
    while (grew) {
      grew = false;
      for (const w of markedVertices) {
        if (inResult[w] || blocked[w]) continue;
        if (touchesResult(w)) {
          addMarked(w);
          grew = true;
        }
      }
    }

    const cand: number[] = [];
    for (let i = 0; i < n; i++) {
      if (inResult[i] || (coreOf[i] >= 0 && coreAdded[coreOf[i]])) cand.push(i);
    }
    recordResult(cand);
  };

  // Emit standalone free cores that touch no marked card.
  for (let c = 0; c < cores.length; c++) {
    if (!coreTouchedByAnyMarked[c] && cores[c].length >= 2) recordResult(cores[c]);
  }

  // Step 2: Marked cards in canonical order grow from touched cores and uncovered unmarked matches.
  for (const u of markedVertices) {
    if (results.length >= MAX_SPLIT_GROUPS) break;
    for (const c of coresTouchedByMarked[u]) {
      if (results.length >= MAX_SPLIT_GROUPS) break;
      if (isPairCovered(cores[c][0], u)) continue;
      grow(c, [u]);
    }
    if (results.length >= MAX_SPLIT_GROUPS) break;

    // Collect unmarked marked neighbors v > u in canonical order.
    const lists: number[][] = [];
    if (nameBucketOf[u] >= 0) lists.push(markedInNameBucket[nameBucketOf[u]]);
    for (const eb of emailBucketsOf[u]) lists.push(markedInEmailBucket[eb]);
    for (const pb of plainPhoneBucketsOf[u]) lists.push(markedInPlainPhoneBucket[pb]);
    if (sharedPhoneAdj[u].length > 0) lists.push(sharedPhoneAdj[u]);

    if (lists.length === 1) {
      for (const v of lists[0]) {
        if (v <= u || !isMarked[v] || conflictAdj[u].has(v) || isPairCovered(u, v)) continue;
        grow(null, [u, v]);
        if (results.length >= MAX_SPLIT_GROUPS) break;
      }
    } else if (lists.length > 1) {
      const neighbors = new Set<number>();
      for (const list of lists) {
        for (const v of list) {
          if (v > u && isMarked[v] && !conflictAdj[u].has(v)) neighbors.add(v);
        }
      }
      const ordered = [...neighbors].sort((a, b) => a - b);
      for (const v of ordered) {
        if (isPairCovered(u, v)) continue;
        grow(null, [u, v]);
        if (results.length >= MAX_SPLIT_GROUPS) break;
      }
    }
  }

  // Step 3: Drop strict subsets via the bitset (no two slots are equal because recordResult deduplicates)
  // and sort canonically.
  const maximal: number[][] = [];
  for (let slot = 0; slot < results.length; slot++) {
    const cand = results[slot];
    if (cand.length < 2) continue;
    const sWord = slot >>> 5;
    const sBit = 1 << (slot & 31);
    const b0 = cand[0] * BITSET_WORDS;
    let containedInOther = false;
    for (let w = 0; w < BITSET_WORDS; w++) {
      let mask = inGroups[b0 + w];
      if (w === sWord) mask &= ~sBit;
      if (mask === 0) continue;
      for (let i = 1; i < cand.length; i++) {
        mask &= inGroups[cand[i] * BITSET_WORDS + w];
        if (mask === 0) break;
      }
      if (mask !== 0) {
        containedInOther = true;
        break;
      }
    }
    if (!containedInOther) maximal.push(cand);
  }
  maximal.sort((a, b) => {
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) {
      if (a[i] !== b[i]) return a[i] - b[i];
    }
    return a.length - b.length;
  });

  return maximal.map((indices) => indices.map((i) => sorted[i]));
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

  const indexCache = new WeakMap<ReadonlySet<string>, DismissedEntryIndex>();
  const indexOf = (set: ReadonlySet<string>) => {
    let cached = indexCache.get(set);
    if (!cached) {
      cached = buildDismissedEntryIndex(set);
      indexCache.set(set, cached);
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
    const index = indexOf(dismissedSet);
    if (group.length === 2) {
      if (!isPairDismissedInIndex(index, group[0], group[1])) out.push(group);
      continue;
    }
    const cardHashes = index.cardHashes;
    // Quick check: at least two cards in the group must appear in a dismissed entry.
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
    out.push(...splitConflictGroup(group, index, sharedPhones!));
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

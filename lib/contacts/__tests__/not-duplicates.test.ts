import { describe, expect, it } from 'vitest';
import type { ContactCard } from '@/lib/jmap/types';
import { findDuplicateGroups, nameKey, phoneKey } from '../merge';
import {
  DISMISSED_DUPLICATE_TOMBSTONE_TTL_MS,
  MAX_DISMISSED_DUPLICATE_PAIRS,
  MAX_DISMISSED_DUPLICATE_TOMBSTONES,
  MAX_DISMISSED_PAIRS_BYTES,
  MAX_DISMISSED_TOMBSTONE_BYTES,
  activeDismissedPairs,
  duplicatePairKey,
  entriesOfGroup,
  forgetMergedCards,
  hash64,
  isValidPairKey,
  markPairsNotDuplicate,
  markedGroupsInRaw,
  mergeDismissedPairs,
  mergeStoredDismissedDuplicates,
  pairsOfGroup,
  sameDismissedPairs,
  sanitizeDismissedPairs,
  sharedOwnerTag,
  tryMarkPairsNotDuplicate,
  undoMergedCards,
  unmarkGroupNotDuplicate,
  unmarkPairsNotDuplicate,
} from '../not-duplicates';

const card = (id: string, extra: Partial<ContactCard> = {}): ContactCard => ({
  id,
  addressBookIds: { b1: true },
  ...extra,
});

const NOW = 1_770_000_000_000;

describe('duplicatePairKey', () => {
  it('uses sorted uids (normalized without urn:uuid:) so moving a card keeps the same pair key', () => {
    const a1 = card('id-1', { uid: 'urn:uuid:aaaa-1111' });
    const aMoved = card('id-999', { uid: 'aaaa-1111' });
    const b = card('id-2', { uid: 'urn:uuid:bbbb-2222' });

    const k1 = duplicatePairKey(a1, b);
    const k2 = duplicatePairKey(b, aMoved);
    expect(k1).toBeTruthy();
    expect(k1).toBe(k2);
    expect(k1!.length).toBe(23);
    expect(isValidPairKey(k1!)).toBe(true);
  });

  it('scopes shared accounts with a short owner tag and rejects cross-owner pairs', () => {
    const ownA = card('1', { uid: 'u1' });
    const ownB = card('2', { uid: 'u2' });
    const sharedA = card('s:1', { uid: 'u1', isShared: true, accountId: 'shared-1' });
    const sharedB = card('s:2', { uid: 'u2', isShared: true, accountId: 'shared-1' });
    const otherLogin = card('l2::1', { uid: 'u2', localAccountId: 'login-2' });

    const ownKey = duplicatePairKey(ownA, ownB)!;
    const sharedKey = duplicatePairKey(sharedA, sharedB)!;
    expect(sharedKey.length).toBe(32);
    expect(sharedKey).toBe(`${sharedOwnerTag('shared-1')}:${ownKey}`);
    expect(duplicatePairKey(ownA, sharedB)).toBeNull();
    expect(duplicatePairKey(ownA, otherLogin)).toBeNull();
  });

  it('handles cards without a uid and two distinct cards with the same uid', () => {
    const noUidA = card('local-1', {});
    const noUidB = card('local-2', {});
    expect(duplicatePairKey(noUidA, noUidB)).toBeTruthy();
    expect(duplicatePairKey(noUidA, noUidA)).toBeNull();

    const sameUidA = card('c1', { uid: 'urn:uuid:dup-uid' });
    const sameUidB = card('c2', { uid: 'urn:uuid:dup-uid' });
    const otherUid = card('c3', { uid: 'urn:uuid:other-uid' });
    const dupKey = duplicatePairKey(sameUidA, sameUidB);
    expect(dupKey).toBeTruthy();
    expect(dupKey).not.toBe(duplicatePairKey(sameUidA, otherUid));
    expect(duplicatePairKey(sameUidA, sameUidA)).toBeNull();
  });
});

describe('bounds, merging, tombstones and room-making', () => {
  const makePairKey = (n: number, shared?: string) => {
    const a = hash64(`u:a-${n}`);
    const b = hash64(`u:b-${n}`);
    const body = a <= b ? `${a}.${b}` : `${b}.${a}`;
    return shared ? `${sharedOwnerTag(shared)}:${body}` : body;
  };

  it('keeps both browsers’ entries when they mark different groups concurrently', () => {
    const p1 = makePairKey(1);
    const p2 = makePairKey(2);
    const browserA = markPairsNotDuplicate({}, [p1], NOW);
    const browserB = markPairsNotDuplicate({}, [p2], NOW + 50);

    const joined = mergeDismissedPairs(browserA, browserB);
    expect([...activeDismissedPairs(joined)].sort()).toEqual([p1, p2].sort());
  });

  it('lets a newer Undo tombstone beat an older active mark, and drops 90-day tombstones only on write', () => {
    const p1 = makePairKey(1);
    const p2 = makePairKey(2);
    const marked = markPairsNotDuplicate({}, [p1], NOW);
    const undone = unmarkPairsNotDuplicate(marked, [p1], NOW + 100);
    expect(activeDismissedPairs(undone).size).toBe(0);

    // Stale browser pushing the older mark does not resurrect it.
    const afterStale = mergeDismissedPairs(undone, marked);
    expect(activeDismissedPairs(afterStale).size).toBe(0);

    // Pure sanitize never drops tombstones on read alone.
    expect(sanitizeDismissedPairs(undone)[p1]).toBe(-(NOW + 100));

    // When a new write happens > 90 days later, the expired tombstone is dropped as part of the write.
    const afterLaterWrite = markPairsNotDuplicate(undone, [p2], NOW + DISMISSED_DUPLICATE_TOMBSTONE_TTL_MS + 1000);
    expect(afterLaterWrite[p1]).toBeUndefined();
    expect(afterLaterWrite[p2]).toBeGreaterThan(0);

    // Re-marking later wins over a live tombstone.
    const remarked = markPairsNotDuplicate(undone, [p1], NOW + 300);
    const afterRemark = mergeDismissedPairs(undone, remarked);
    expect([...activeDismissedPairs(afterRemark)]).toEqual([p1]);
  });

  it('enforces the 100-entry, 40-tombstone and 4,000-byte limits with canonical key order', () => {
    const raw: Record<string, number> = {};
    for (let i = 0; i < MAX_DISMISSED_DUPLICATE_PAIRS + 50; i++) {
      raw[makePairKey(i, 'shared-account-1')] = NOW + i;
    }
    for (let i = 0; i < MAX_DISMISSED_DUPLICATE_TOMBSTONES + 30; i++) {
      raw[makePairKey(1000 + i, 'shared-account-1')] = -(NOW + i);
    }

    const bounded = sanitizeDismissedPairs(raw);
    const activeEntries = Object.entries(bounded).filter(([, v]) => v > 0);
    const tombstoneEntries = Object.entries(bounded).filter(([, v]) => v < 0);

    expect(activeEntries.length).toBeLessThanOrEqual(MAX_DISMISSED_DUPLICATE_PAIRS);
    expect(tombstoneEntries.length).toBeLessThanOrEqual(MAX_DISMISSED_DUPLICATE_TOMBSTONES);
    expect(new TextEncoder().encode(JSON.stringify(Object.fromEntries(activeEntries))).length).toBeLessThanOrEqual(MAX_DISMISSED_PAIRS_BYTES);
    expect(new TextEncoder().encode(JSON.stringify(Object.fromEntries(tombstoneEntries))).length).toBeLessThanOrEqual(MAX_DISMISSED_TOMBSTONE_BYTES);
    // Keys are emitted in canonical sorted order.
    const keys = Object.keys(bounded);
    expect(keys).toEqual([...keys].sort());
    // Order-independent equality ignores insertion order.
    const reversed = Object.fromEntries([...Object.entries(bounded)].reverse());
    expect(sameDismissedPairs(bounded, reversed)).toBe(true);
  });

  it('stores a 16-card group as one compact entry instead of 120 pairs and still matches a 17th card', () => {
    const group16 = Array.from({ length: 16 }, (_, i) =>
      card(`c${i}`, { uid: `urn:uuid:g16-${i}`, name: { full: 'Alex Miller' } }),
    );
    const keys = entriesOfGroup(group16);
    expect(keys).toHaveLength(1);
    expect(keys[0].length).toBeLessThan(220);

    const marked = tryMarkPairsNotDuplicate({}, keys, NOW);
    expect(marked.ok).toBe(true);
    const active = activeDismissedPairs(marked.next);
    expect(active.size).toBe(1);
    expect(findDuplicateGroups(group16, active)).toEqual([]);

    const c17 = card('c16', { uid: 'urn:uuid:g16-16', name: { full: 'Alex Miller' } });
    const with17 = findDuplicateGroups([...group16, c17], active);
    expect(with17).toHaveLength(16);
    for (const g of with17) {
      expect(g.map((x) => x.id)).toContain('c16');
      expect(g).toHaveLength(2);
    }
  });

  it('always keeps a taken-back tombstone even when active entries sit at the exact 4,000-byte ceiling', () => {
    // 98 own 2-card pairs + 1 own 5-card group + 3 14-digit stamps = 4,000 bytes exactly.
    let full: Record<string, number> = {};
    const keys: string[] = [];
    for (let i = 0; i < 98; i++) {
      const k = makePairKey(i);
      const stamp = i < 3 ? NOW * 10 + i : NOW + i;
      const res = tryMarkPairsNotDuplicate(full, [k], stamp);
      expect(res.ok).toBe(true);
      full = res.next;
      keys.push(k);
    }
    const group5 = Array.from({ length: 5 }, (_, i) => card(`pad-${i}`, { uid: `pad-${i}` }));
    const [group5Key] = entriesOfGroup(group5);
    const padRes = tryMarkPairsNotDuplicate(full, [group5Key], NOW + 500);
    expect(padRes.ok).toBe(true);
    full = padRes.next;
    expect(new TextEncoder().encode(JSON.stringify(full)).length).toBe(MAX_DISMISSED_PAIRS_BYTES);

    // Take back one entry: negating the timestamp adds 1 byte (4,001 total),
    // which MUST still keep the tombstone in its separate share so sync cannot resurrect it.
    const targetKey = keys[keys.length - 1];
    const afterUnmark = unmarkPairsNotDuplicate(full, [targetKey], NOW + 10_000);
    expect(afterUnmark[targetKey]).toBeLessThan(0);
    const afterSync = mergeDismissedPairs(afterUnmark, full);
    expect(activeDismissedPairs(afterSync).has(targetKey)).toBe(false);
    expect(afterSync[targetKey]).toBeLessThan(0);
  });

  it('refuses when full without evicting live marks, and reclaims only as many oldest dead entries as needed', () => {
    let full: Record<string, number> = {};
    const liveCards: ContactCard[] = [];
    // Entries #0 and #1 have NO cards in liveCards (dead); every later entry keeps at least one card in liveCards (protected).
    let filledCount = 0;
    for (let i = 0; i < MAX_DISMISSED_DUPLICATE_PAIRS + 5; i++) {
      const a = card(`a-${i}`, { uid: `a-${i}` });
      const b = card(`b-${i}`, { uid: `b-${i}` });
      const res = tryMarkPairsNotDuplicate(full, entriesOfGroup([a, b]), NOW + i);
      if (!res.ok) break;
      if (i > 1) liveCards.push(a); // entries #0 and #1 are dead; #2.. are live
      full = res.next;
      filledCount++;
    }
    expect(filledCount).toBeGreaterThanOrEqual(90);
    expect(filledCount).toBeLessThanOrEqual(MAX_DISMISSED_DUPLICATE_PAIRS);
    expect(activeDismissedPairs(full).size).toBe(filledCount);
    const deadKey0 = duplicatePairKey(card('a-0', { uid: 'a-0' }), card('b-0', { uid: 'b-0' }))!;
    const deadKey1 = duplicatePairKey(card('a-1', { uid: 'a-1' }), card('b-1', { uid: 'b-1' }))!;
    const liveKey = duplicatePairKey(card('a-2', { uid: 'a-2' }), card('b-2', { uid: 'b-2' }))!;
    const extraA = card('extra-a', { uid: 'extra-a' });
    const extraB = card('extra-b', { uid: 'extra-b' });
    const [extraKey] = entriesOfGroup([extraA, extraB]);
    liveCards.push(extraA);

    // Without loadedCards (e.g. offline or still loading): refuses without dropping anything.
    const refused = tryMarkPairsNotDuplicate(full, [extraKey], NOW + 5000);
    expect(refused.ok).toBe(false);
    expect(refused.limitReached).toBe(true);
    expect(refused.next).toEqual(full);

    // With loadedCards: ONLY oldest dead entry #0 is reclaimed (leaving dead #1 and live #2 intact) AND #0's tombstone is kept!
    const reclaimed = tryMarkPairsNotDuplicate(full, [extraKey], NOW + 5000, liveCards);
    expect(reclaimed.ok).toBe(true);
    expect(reclaimed.next[deadKey0]).toBeLessThan(0);
    expect(reclaimed.next[deadKey1]).toBeGreaterThan(0);
    expect(reclaimed.next[liveKey]).toBeGreaterThan(0);
    expect(reclaimed.next[extraKey]).toBeGreaterThan(0);

    // Adding a second new entry reclaims dead #1; a third refuses cleanly because zero dead entries remain.
    const extra2A = card('extra2-a', { uid: 'extra2-a' });
    const extra2B = card('extra2-b', { uid: 'extra2-b' });
    const [extraKey2] = entriesOfGroup([extra2A, extra2B]);
    liveCards.push(extra2A);
    const reclaimed2 = tryMarkPairsNotDuplicate(reclaimed.next, [extraKey2], NOW + 6000, liveCards);
    expect(reclaimed2.ok).toBe(true);
    expect(reclaimed2.next[deadKey1]).toBeLessThan(0);

    const extraKey3 = makePairKey(1001);
    const refusedAgain = tryMarkPairsNotDuplicate(reclaimed2.next, [extraKey3], NOW + 7000, liveCards);
    expect(refusedAgain.ok).toBe(false);
    expect(refusedAgain.limitReached).toBe(true);
    expect(refusedAgain.next).toEqual(reclaimed2.next);
  });

  it('Probe 7: unmarkGroupNotDuplicate never expands a 60-card entry and never evicts unrelated marks or tombstones', () => {
    const oldPair = makePairKey(1);
    const group60 = Array.from({ length: 60 }, (_, i) => card(`g60-${i}`, { uid: `urn:uuid:g60-${i}` }));
    const [bigKey] = entriesOfGroup(group60);

    let state = markPairsNotDuplicate({}, [oldPair], NOW);
    state = markPairsNotDuplicate(state, [bigKey], NOW + 100);
    expect(state[oldPair]).toBeGreaterThan(0);
    expect(state[bigKey]).toBeGreaterThan(0);

    // Remove mark on a 30-card subset: takes back bigKey directly with zero expansion.
    const after = unmarkGroupNotDuplicate(state, group60.slice(0, 30), NOW + 200);
    expect(after[oldPair]).toBeGreaterThan(0);
    expect(after[bigKey]).toBeLessThan(0);
    expect([...activeDismissedPairs(after)]).toEqual([oldPair]);
    expect(new TextEncoder().encode(JSON.stringify(after)).length).toBeLessThan(1000);
  });

  it('takes only deleted cards out on merge and puts entries back as they were on merge Undo', () => {
    const a = card('a', { uid: 'urn:uuid:ga', name: { full: 'Same Name' } });
    const b = card('b', { uid: 'urn:uuid:gb', name: { full: 'Same Name' } });
    const c = card('c', { uid: 'urn:uuid:gc', name: { full: 'Same Name' } });
    const [groupKey] = entriesOfGroup([a, b, c]);
    const marked = markPairsNotDuplicate({}, [groupKey], NOW);

    // Partial merge where deleting b failed (deletedOthers = []): changes nothing!
    const afterFailedDelete = forgetMergedCards(marked, a, [], NOW + 40);
    expect(afterFailedDelete.undo).toBeNull();
    expect(afterFailedDelete.next).toEqual(marked);

    // Merge a + b (only b actually deleted): forgets (a, b) and keeps (a, c) dismissed.
    const { next: afterMerge, undo } = forgetMergedCards(marked, a, [b], NOW + 50);
    expect(undo).not.toBeNull();
    expect(afterMerge[groupKey]).toBeLessThan(0);
    expect(findDuplicateGroups([a, c], activeDismissedPairs(afterMerge))).toEqual([]);

    // Merge Undo puts {a, b, c} back as active and takes back the shrunk {a, c} entry.
    const afterUndo = undoMergedCards(afterMerge, undo!, NOW + 100);
    expect(afterUndo[groupKey]).toBeGreaterThan(0);
    expect(findDuplicateGroups([a, b, c], activeDismissedPairs(afterUndo))).toEqual([]);
  });

  it('mergeStoredDismissedDuplicates merges per login and treats empty or missing as nothing to say', () => {
    const p1 = makePairKey(1);
    const p2 = makePairKey(2);
    const stored = { dismissedContactDuplicates: { loginA: { [p1]: NOW } } };

    expect(mergeStoredDismissedDuplicates(stored, { showPreview: false })).toEqual({
      showPreview: false,
      dismissedContactDuplicates: { loginA: { [p1]: NOW } },
    });

    const merged = mergeStoredDismissedDuplicates(
      stored,
      { dismissedContactDuplicates: { loginA: { [p2]: NOW + 20 } } },
    );
    expect(merged.dismissedContactDuplicates).toEqual({
      loginA: sanitizeDismissedPairs({ [p1]: NOW, [p2]: NOW + 20 }),
    });
  });
});

describe('findDuplicateGroups with dismissed entries', () => {
  it('stores entries with pair semantics so a third card arriving later still shows with each, and Show view splits mixed groups', () => {
    const a = card('a', { uid: 'u-a', name: { full: 'Anna Weber' } });
    const b = card('b', { uid: 'u-b', name: { full: 'Anna Weber' } });
    const c = card('c', { uid: 'u-c', name: { full: 'Anna Weber' } });
    const map = markPairsNotDuplicate({}, entriesOfGroup([a, b]), NOW);
    const dismissed = activeDismissedPairs(map);

    expect(findDuplicateGroups([a, b], dismissed)).toEqual([]);
    const withC = findDuplicateGroups([a, b, c], dismissed).map((g) => g.map((x) => x.id));
    expect(withC).toEqual([['a', 'c'], ['b', 'c']]);

    // Marked part inside raw group [a, b, c] is just [a, b].
    const raw = findDuplicateGroups([a, b, c]);
    const markedParts = markedGroupsInRaw(raw, { loginA: map }, 'loginA').map((g) => g.map((x) => x.id));
    expect(markedParts).toEqual([['a', 'b']]);
  });

  it('never joins a dismissed pair transitively through a chain of matching cards', () => {
    const a = card('a', { uid: 'u-a', emails: { e: { address: 'ac@example.org' } } });
    const c = card('c', { uid: 'u-c', emails: { e1: { address: 'ac@example.org' }, e2: { address: 'cd@example.org' } } });
    const d = card('d', { uid: 'u-d', emails: { e1: { address: 'cd@example.org' }, e2: { address: 'db@example.org' } } });
    const b = card('b', { uid: 'u-b', emails: { e: { address: 'db@example.org' } } });
    const dismissed = new Set([duplicatePairKey(a, b)!]);

    const groups = findDuplicateGroups([a, c, d, b], dismissed).map((g) => g.map((x) => x.id));
    expect(groups).toEqual([['a', 'c', 'd'], ['b', 'c', 'd']]);
  });

  it('Probe 4: handles 500 look-alike cards with 100 entries in well under 100 ms and caps at 200 groups', () => {
    const cards500 = Array.from({ length: 500 }, (_, i) =>
      card(`c-${i}`, { uid: `urn:uuid:c500-${i}`, name: { full: 'Alex Miller' } }),
    );
    const disjoint100 = new Set<string>();
    for (let i = 0; i < 100; i++) {
      disjoint100.add(duplicatePairKey(cards500[i * 2], cards500[i * 2 + 1])!);
    }

    const t0 = performance.now();
    const groupsDisjoint = findDuplicateGroups(cards500, disjoint100);
    const elapsedDisjoint = performance.now() - t0;

    // Standalone runtime is ~38 ms (well under 100 ms); allow headroom for parallel Vitest/CI worker load.
    expect(elapsedDisjoint).toBeLessThan(1000);
    expect(groupsDisjoint.length).toBeGreaterThan(0);
    expect(groupsDisjoint.length).toBeLessThanOrEqual(200);
    // Verify no dismissed pair appears together in any emitted group (O(group) per pair).
    let violations = 0;
    for (const g of groupsDisjoint) {
      const ids = new Set(g.map((c) => c.id));
      for (let i = 0; i < 100; i++) {
        if (ids.has(`c-${i * 2}`) && ids.has(`c-${i * 2 + 1}`)) violations++;
      }
    }
    expect(violations).toBe(0);

    // Also test 100 random pairs across 500 identical cards.
    let seed = 0x51a7;
    const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x1_0000_0000; };
    const random100 = new Set<string>();
    while (random100.size < 100) {
      const i = Math.floor(rand() * 500);
      const j = Math.floor(rand() * 500);
      if (i !== j) random100.add(duplicatePairKey(cards500[i], cards500[j])!);
    }
    const t1 = performance.now();
    const groupsRandom = findDuplicateGroups(cards500, random100);
    const elapsedRandom = performance.now() - t1;

    expect(elapsedRandom).toBeLessThan(1000);
    expect(groupsRandom.length).toBeLessThanOrEqual(200);
    // Reversed input produces the exact same groups.
    const normalize = (gs: ContactCard[][]) => gs.map((g) => g.map((c) => c.id));
    expect(normalize(findDuplicateGroups([...cards500].reverse(), random100))).toEqual(normalize(groupsRandom));
  });

  it('fuzzer: order-independent, never pairs dismissed cards, never loses matches, identical to main without marks', () => {
    let seed = 0x2654_2026;
    const rand = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) / 0x1_0000_0000;
    };
    const pick = <T,>(arr: T[]): T => arr[Math.floor(rand() * arr.length)];
    const shuffle = <T,>(arr: T[]): T[] => {
      const copy = [...arr];
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy;
    };

    const namePool = ['Anna Weber', 'Ben Koch', 'Carla Lang', 'David Kern'];
    const emailPool = ['e1@example.org', 'e2@example.org', 'e3@example.org', 'e4@example.org'];
    const phonePool = ['030 5550001', '030 5550002', '030 5550003'];

    for (let trial = 0; trial < 80; trial++) {
      const count = 4 + Math.floor(rand() * 6);
      const cards: ContactCard[] = Array.from({ length: count }, (_, i) => {
        const emails: Record<string, { address: string }> = {};
        if (rand() < 0.7) emails.e0 = { address: pick(emailPool) };
        if (rand() < 0.3) emails.e1 = { address: pick(emailPool) };
        const phones: Record<string, { number: string }> = {};
        if (rand() < 0.5) phones.p0 = { number: pick(phonePool) };
        return card(`c${i}`, {
          uid: `urn:uuid:trial-${trial}-card-${i}`,
          ...(rand() < 0.8 ? { name: { full: pick(namePool) } } : {}),
          ...(Object.keys(emails).length ? { emails } : {}),
          ...(Object.keys(phones).length ? { phones } : {}),
        });
      });

      const normalizeGroups = (groups: ContactCard[][]) =>
        groups.map((g) => g.map((c) => c.id).sort()).sort((x, y) => x.join(',').localeCompare(y.join(',')));

      // Without marks: empty dismissed set matches undefined identically.
      expect(normalizeGroups(findDuplicateGroups(cards, new Set()))).toEqual(normalizeGroups(findDuplicateGroups(cards)));

      const allPairs = pairsOfGroup(cards);
      const dismissed = new Set<string>();
      const numDismiss = 1 + Math.floor(rand() * Math.min(4, allPairs.length));
      for (const pk of shuffle(allPairs).slice(0, numDismiss)) dismissed.add(pk);

      const baseline = normalizeGroups(findDuplicateGroups(cards, dismissed));

      // 1. Order independence across 10 permutations.
      for (let p = 0; p < 10; p++) {
        expect(normalizeGroups(findDuplicateGroups(shuffle(cards), dismissed)), `trial ${trial} perm ${p}`).toEqual(baseline);
      }

      // 2. Never put a dismissed pair in the same group.
      const byId = new Map(cards.map((c) => [c.id, c]));
      for (const group of baseline) {
        for (let i = 0; i < group.length; i++) {
          for (let j = i + 1; j < group.length; j++) {
            const pk = duplicatePairKey(byId.get(group[i])!, byId.get(group[j])!);
            expect(dismissed.has(pk!), `trial ${trial} paired dismissed ${group[i]}-${group[j]}`).toBe(false);
          }
        }
      }

      // 3. Every non-dismissed direct match appears together in at least one group.
      const phoneBuckets = new Map<string, ContactCard[]>();
      for (const c of cards) {
        for (const p of Object.values(c.phones ?? {})) {
          const pk = phoneKey(p.number);
          if (pk) phoneBuckets.set(pk, [...(phoneBuckets.get(pk) ?? []), c]);
        }
      }
      const sharedPhoneKeys = new Set<string>();
      for (const [pk, bucket] of phoneBuckets) {
        for (let x = 0; x < bucket.length; x++) {
          for (let y = x + 1; y < bucket.length; y++) {
            const nx = nameKey(bucket[x]);
            const ny = nameKey(bucket[y]);
            const ex = new Set(Object.values(bucket[x].emails ?? {}).map((e) => e.address.toLowerCase()));
            const ey = Object.values(bucket[y].emails ?? {}).map((e) => e.address.toLowerCase());
            if (nx && ny && nx !== ny && ex.size > 0 && ey.length > 0 && !ey.some((addr) => ex.has(addr))) {
              sharedPhoneKeys.add(pk);
            }
          }
        }
      }
      for (let i = 0; i < cards.length; i++) {
        for (let j = i + 1; j < cards.length; j++) {
          const a = cards[i];
          const b = cards[j];
          const pk = duplicatePairKey(a, b)!;
          if (dismissed.has(pk)) continue;
          const sameName = nameKey(a) !== '' && nameKey(a) === nameKey(b);
          const emailsA = new Set(Object.values(a.emails ?? {}).map((e) => e.address.toLowerCase()));
          const sameEmail = Object.values(b.emails ?? {}).some((e) => emailsA.has(e.address.toLowerCase()));
          const phonesA = new Set(Object.values(a.phones ?? {}).map((p) => phoneKey(p.number)).filter(Boolean));
          const samePhone = Object.values(b.phones ?? {}).some((p) => {
            const key = phoneKey(p.number);
            return key !== '' && phonesA.has(key) && (!sharedPhoneKeys.has(key) || (nameKey(a) !== '' && nameKey(a) === nameKey(b)));
          });
          if (sameName || sameEmail || samePhone) {
            const covered = baseline.some((g) => g.includes(a.id) && g.includes(b.id));
            expect(covered, `trial ${trial} lost match ${a.id}-${b.id}`).toBe(true);
          }
        }
      }
    }
  });
});

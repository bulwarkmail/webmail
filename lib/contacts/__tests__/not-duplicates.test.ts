import { describe, expect, it } from 'vitest';
import type { ContactCard } from '@/lib/jmap/types';
import { findDuplicateGroups, nameKey, phoneKey } from '../merge';
import {
  DISMISSED_DUPLICATE_TOMBSTONE_TTL_MS,
  MAX_DISMISSED_DUPLICATE_PAIRS,
  MAX_DISMISSED_DUPLICATE_TOMBSTONES,
  MAX_DISMISSED_PAIRS_BYTES,
  activeDismissedPairs,
  duplicatePairKey,
  entriesOfGroup,
  forgetMergedCards,
  hash64,
  isValidPairKey,
  markPairsNotDuplicate,
  mergeDismissedPairs,
  mergeStoredDismissedDuplicates,
  pairsOfGroup,
  pruneStaleDismissedPairs,
  restoreDismissedPairs,
  sanitizeDismissedPairs,
  sharedOwnerTag,
  tryMarkPairsNotDuplicate,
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

describe('bounds, merging and tombstones', () => {
  const makePairKey = (n: number, shared?: string) => {
    const a = hash64(`u:a-${n}`);
    const b = hash64(`u:b-${n}`);
    const body = a <= b ? `${a}.${b}` : `${b}.${a}`;
    return shared ? `${sharedOwnerTag(shared)}:${body}` : body;
  };

  it('keeps both browsers’ pairs when they mark different pairs concurrently', () => {
    const p1 = makePairKey(1);
    const p2 = makePairKey(2);
    const browserA = markPairsNotDuplicate({}, [p1], NOW);
    const browserB = markPairsNotDuplicate({}, [p2], NOW + 50);

    const joined = mergeDismissedPairs(browserA, browserB, NOW + 100);
    expect([...activeDismissedPairs(joined)].sort()).toEqual([p1, p2].sort());
  });

  it('lets a newer Undo or restore tombstone beat an older active mark, and a later re-mark beat the tombstone', () => {
    const p1 = makePairKey(1);
    const marked = markPairsNotDuplicate({}, [p1], NOW);
    const undone = unmarkPairsNotDuplicate(marked, [p1], NOW + 100);
    expect(activeDismissedPairs(undone).size).toBe(0);

    // Stale browser pushing the older mark does not resurrect it.
    const afterStale = mergeDismissedPairs(undone, marked, NOW + 200);
    expect(activeDismissedPairs(afterStale).size).toBe(0);

    // Re-marking later wins over the tombstone.
    const remarked = markPairsNotDuplicate(undone, [p1], NOW + 300);
    const afterRemark = mergeDismissedPairs(undone, remarked, NOW + 400);
    expect([...activeDismissedPairs(afterRemark)]).toEqual([p1]);
  });

  it('enforces active pair, tombstone, TTL and byte limits so one entry always fits Stalwart metadata', () => {
    const raw: Record<string, number> = {};
    for (let i = 0; i < MAX_DISMISSED_DUPLICATE_PAIRS + 50; i++) {
      raw[makePairKey(i, 'shared-account-1')] = NOW + i;
    }
    for (let i = 0; i < MAX_DISMISSED_DUPLICATE_TOMBSTONES + 30; i++) {
      raw[makePairKey(1000 + i, 'shared-account-1')] = -(NOW + i);
    }
    // Expired tombstone (> 90 days old) must be dropped.
    const expiredKey = makePairKey(9999);
    raw[expiredKey] = -(NOW - DISMISSED_DUPLICATE_TOMBSTONE_TTL_MS - 1000);

    const bounded = sanitizeDismissedPairs(raw, NOW + 1000);
    const activeEntries = Object.entries(bounded).filter(([, v]) => v > 0);
    const tombstoneEntries = Object.entries(bounded).filter(([, v]) => v < 0);

    expect(activeEntries.length).toBeLessThanOrEqual(MAX_DISMISSED_DUPLICATE_PAIRS);
    expect(tombstoneEntries.length).toBeLessThanOrEqual(MAX_DISMISSED_DUPLICATE_TOMBSTONES);
    expect(bounded[expiredKey]).toBeUndefined();
    expect(new TextEncoder().encode(JSON.stringify(bounded)).length).toBeLessThanOrEqual(MAX_DISMISSED_PAIRS_BYTES);
    // The newest active pair survives trimming; the oldest was evicted.
    expect(bounded[makePairKey(MAX_DISMISSED_DUPLICATE_PAIRS + 49, 'shared-account-1')]).toBeGreaterThan(0);
    expect(bounded[makePairKey(0, 'shared-account-1')]).toBeUndefined();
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
    // All 16 cards are kept apart.
    expect(findDuplicateGroups(group16, active)).toEqual([]);

    // A 17th card arriving later still shows up with each of the 16 cards.
    const c17 = card('c16', { uid: 'urn:uuid:g16-16', name: { full: 'Alex Miller' } });
    const with17 = findDuplicateGroups([...group16, c17], active);
    expect(with17).toHaveLength(16);
    for (const g of with17) {
      expect(g.map((x) => x.id)).toContain('c16');
      expect(g).toHaveLength(2);
    }
  });

  it('refuses to mark a new entry when at the 120-entry or 7000-byte limit without throwing away existing marks', () => {
    let full: Record<string, number> = {};
    for (let i = 0; i < MAX_DISMISSED_DUPLICATE_PAIRS; i++) {
      const res = tryMarkPairsNotDuplicate(full, [makePairKey(i)], NOW + i);
      expect(res.ok).toBe(true);
      full = res.next;
    }
    expect(activeDismissedPairs(full).size).toBe(MAX_DISMISSED_DUPLICATE_PAIRS);

    // A 121st entry is refused and leaves every existing mark (including the oldest #0) untouched.
    const extraKey = makePairKey(999);
    const refused = tryMarkPairsNotDuplicate(full, [extraKey], NOW + 5000);
    expect(refused.ok).toBe(false);
    expect(refused.limitReached).toBe(true);
    expect(refused.next).toEqual(full);
    expect(refused.next[makePairKey(0)]).toBeGreaterThan(0);
    expect(refused.next[extraKey]).toBeUndefined();

    // A gigantic single group that exceeds the 7000-byte ceiling is also refused without dropping existing marks.
    const hugeGroup = Array.from({ length: 620 }, (_, i) => card(`h${i}`, { uid: `urn:uuid:huge-${i}` }));
    const hugeKeys = entriesOfGroup(hugeGroup);
    const baseline = tryMarkPairsNotDuplicate({}, [makePairKey(1)], NOW).next;
    const refusedHuge = tryMarkPairsNotDuplicate(baseline, hugeKeys, NOW + 10);
    expect(refusedHuge.ok).toBe(false);
    expect(refusedHuge.limitReached).toBe(true);
    expect(refusedHuge.next).toEqual(baseline);
  });

  it('forgets only merged cards or an unmarked subgroup while keeping remaining pairs of a group entry', () => {
    const a = card('a', { uid: 'urn:uuid:ga', name: { full: 'Same Name' } });
    const b = card('b', { uid: 'urn:uuid:gb', name: { full: 'Same Name' } });
    const c = card('c', { uid: 'urn:uuid:gc', name: { full: 'Same Name' } });
    const [groupKey] = entriesOfGroup([a, b, c]);
    const marked = markPairsNotDuplicate({}, [groupKey], NOW);

    // Merging a and b (deleting b) forgets (a, b) and keeps (a, c) dismissed.
    const afterMerge = forgetMergedCards(marked, a, [b], NOW + 50);
    expect(afterMerge[groupKey]).toBeLessThan(0);
    expect(findDuplicateGroups([a, c], activeDismissedPairs(afterMerge))).toEqual([]);

    // Removing the mark on [a, b] unmarks (a, b) while keeping (a, c) and (b, c) dismissed.
    const afterUnmark = unmarkGroupNotDuplicate(marked, [a, b], NOW + 50);
    expect(findDuplicateGroups([a, b, c], activeDismissedPairs(afterUnmark)).map((g) => g.map((x) => x.id))).toEqual([
      ['a', 'b'],
    ]);

    // Pruning when c disappeared shrinks {a, b, c} to {a, b} instead of dropping the whole entry.
    const afterPrune = pruneStaleDismissedPairs(marked, [a, b], { allComplete: true }, NOW + 60)!;
    expect(afterPrune[groupKey]).toBeLessThan(0);
    expect(findDuplicateGroups([a, b], activeDismissedPairs(afterPrune))).toEqual([]);
  });

  it('mergeStoredDismissedDuplicates merges per login on the server and keeps stored pairs for older clients', () => {
    const p1 = makePairKey(1);
    const p2 = makePairKey(2);
    const stored = { dismissedContactDuplicates: { loginA: { [p1]: NOW } } };

    // Older client without the field keeps stored pairs.
    expect(mergeStoredDismissedDuplicates(stored, { showPreview: false }, NOW + 10)).toEqual({
      showPreview: false,
      dismissedContactDuplicates: { loginA: { [p1]: NOW } },
    });

    // Second browser pushing another pair merges both.
    const merged = mergeStoredDismissedDuplicates(
      stored,
      { dismissedContactDuplicates: { loginA: { [p2]: NOW + 20 } } },
      NOW + 30,
    );
    expect(merged.dismissedContactDuplicates).toEqual({
      loginA: { [p1]: NOW, [p2]: NOW + 20 },
    });
  });

  it('restoreDismissedPairs turns every active pair into a tombstone and reports the restored keys', () => {
    const p1 = makePairKey(1);
    const p2 = makePairKey(2);
    const map = markPairsNotDuplicate({}, [p1, p2], NOW);
    const { next, restoredKeys } = restoreDismissedPairs(map, NOW + 50);
    expect(restoredKeys.sort()).toEqual([p1, p2].sort());
    expect(activeDismissedPairs(next).size).toBe(0);
    expect(next[p1]).toBeLessThan(0);
    expect(next[p2]).toBeLessThan(0);
  });
});

describe('pruneStaleDismissedPairs', () => {
  const a = card('c1', { uid: 'urn:uuid:a' });
  const b = card('c2', { uid: 'urn:uuid:b' });
  const sa = card('s:c1', { uid: 'urn:uuid:sa', isShared: true, accountId: 'shared-1' });
  const sb = card('s:c2', { uid: 'urn:uuid:sb', isShared: true, accountId: 'shared-1' });

  it('drops pairs whose card disappeared when all owners loaded completely', () => {
    const ownPair = duplicatePairKey(a, b)!;
    const sharedPair = duplicatePairKey(sa, sb)!;
    const current = markPairsNotDuplicate({}, [ownPair, sharedPair], NOW);

    // b was deleted; sa and sb still exist.
    const pruned = pruneStaleDismissedPairs(current, [a, sa, sb], { allComplete: true }, NOW + 100);
    expect(pruned).not.toBeNull();
    expect([...activeDismissedPairs(pruned!)]).toEqual([sharedPair]);
    expect(pruned![ownPair]).toBeLessThan(0);
  });

  it('drops nothing after a failed or empty partial load', () => {
    const ownPair = duplicatePairKey(a, b)!;
    const current = markPairsNotDuplicate({}, [ownPair], NOW);
    expect(pruneStaleDismissedPairs(current, [], { allComplete: false, ownerTags: new Set() }, NOW + 100)).toBeNull();
  });

  it('on a partial load prunes only owners that answered completely and keeps failed owners intact', () => {
    const ownPair = duplicatePairKey(a, b)!;
    const sharedPair = duplicatePairKey(sa, sb)!;
    const current = markPairsNotDuplicate({}, [ownPair, sharedPair], NOW);

    // Own account answered completely (only `a` left), shared account FAILED (not in ownerTags).
    const prunedOwnOnly = pruneStaleDismissedPairs(
      current,
      [a],
      { allComplete: false, ownerTags: new Set(['']) },
      NOW + 100,
    );
    expect(prunedOwnOnly).not.toBeNull();
    expect([...activeDismissedPairs(prunedOwnOnly!)]).toEqual([sharedPair]);

    // Shared account answered completely (only `sa` left), own account FAILED.
    const prunedSharedOnly = pruneStaleDismissedPairs(
      current,
      [sa],
      { allComplete: false, ownerTags: new Set([sharedOwnerTag('shared-1')]) },
      NOW + 100,
    );
    expect(prunedSharedOnly).not.toBeNull();
    expect([...activeDismissedPairs(prunedSharedOnly!)]).toEqual([ownPair]);
  });
});

describe('findDuplicateGroups with dismissed pairs', () => {
  it('stores pairs rather than groups so a third card arriving later still shows with each', () => {
    const a = card('a', { uid: 'u-a', name: { full: 'Anna Weber' } });
    const b = card('b', { uid: 'u-b', name: { full: 'Anna Weber' } });
    const c = card('c', { uid: 'u-c', name: { full: 'Anna Weber' } });
    const dismissed = new Set(pairsOfGroup([a, b]));

    expect(findDuplicateGroups([a, b], dismissed)).toEqual([]);
    const withC = findDuplicateGroups([a, b, c], dismissed).map((g) => g.map((x) => x.id));
    expect(withC).toEqual([['a', 'c'], ['b', 'c']]);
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

  it('is independent of card order, never pairs a dismissed pair, and never loses a possible duplicate (random test)', () => {
    // Deterministic xorshift32 PRNG.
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

    for (let trial = 0; trial < 50; trial++) {
      const count = 4 + Math.floor(rand() * 6); // 4..9 cards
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

      // Pick 1..4 random pairs to mark "not a duplicate".
      const allPairs = pairsOfGroup(cards);
      const dismissed = new Set<string>();
      const numDismiss = 1 + Math.floor(rand() * Math.min(4, allPairs.length));
      for (const pk of shuffle(allPairs).slice(0, numDismiss)) dismissed.add(pk);

      const normalizeGroups = (groups: ContactCard[][]) =>
        groups.map((g) => g.map((c) => c.id).sort()).sort((x, y) => x.join(',').localeCompare(y.join(',')));

      const baseline = normalizeGroups(findDuplicateGroups(cards, dismissed));

      // 1. Order independence across 12 random permutations.
      for (let p = 0; p < 12; p++) {
        const permuted = normalizeGroups(findDuplicateGroups(shuffle(cards), dismissed));
        expect(permuted, `trial ${trial} perm ${p}`).toEqual(baseline);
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

      // 3. Every non-dismissed direct match (name, email, or non-shared/alike-name phone)
      // appears together in at least one group.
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

import { describe, expect, it } from 'vitest';
import {
  EMPTY_SHARED_TAGS,
  applySharedTagChanges,
  groupAccountTags,
  joinChanges,
  markTried,
  ownDefinitions,
  ownTagChanges,
  planSharedTagsSave,
  positionsFor,
  readSharedTags,
  settleChanges,
  sharedDefinitions,
  unmarkTried,
  type SharedTagChange,
  type StoredSharedTags,
} from '../shared-tags';
import { MetadataTooLargeError } from '../jmap/bulwark-metadata';

// Shared tag definitions of a group account, as they sit in the metadata of
// its Inbox: a map by tag id under `tags`, changed one tag at a time.

const MAP = {
  tags: {
    urgent: { label: 'Urgent', color: 'red' },
    other: { label: 'Other', color: 'chartreuse', icon: 'flame' },
  },
  note: 'kept',
};

describe('readSharedTags', () => {
  it('reads the map by id and keeps fields it doesn\'t know', () => {
    const stored = readSharedTags(MAP);
    expect(stored.patchable).toBe(true);
    expect(stored.entries.other).toEqual({ label: 'Other', color: 'chartreuse', icon: 'flame' });
    expect(stored.extra).toEqual({ note: 'kept' });
  });

  it('reads the earlier list and bare-array shapes, for converting', () => {
    const fromList = readSharedTags({ list: [{ id: 'urgent', label: 'Urgent', color: 'red' }, { id: 'URGENT', label: 'Twice' }] });
    expect(fromList).toEqual({ entries: { urgent: { label: 'Urgent', color: 'red' } }, extra: {}, patchable: false });
    expect(readSharedTags([{ id: 'later', label: 'Later', color: 'blue' }]).entries).toEqual({ later: { label: 'Later', color: 'blue' } });
  });

  it('drops what cannot be a tag', () => {
    const stored = readSharedTags({ tags: { 'has space': { label: 'x' }, 'ctl\u0001': { label: 'x' }, fine: 'not an object', ok: {} } });
    expect(Object.keys(stored.entries)).toEqual(['ok']);
    expect(readSharedTags(undefined)).toEqual(EMPTY_SHARED_TAGS);
  });
});

describe('sharedDefinitions', () => {
  it('names each tag, shows a color it doesn\'t know as grey, and sorts by name', () => {
    expect(sharedDefinitions(readSharedTags(MAP))).toEqual([
      { id: 'other', label: 'Other', color: 'gray' },
      { id: 'urgent', label: 'Urgent', color: 'red' },
    ]);
    expect(sharedDefinitions(readSharedTags({ tags: { x: { color: 'blue' } } }))).toEqual([{ id: 'x', label: 'x', color: 'blue' }]);
  });

  it('keeps a #rrggbb color, lowercased, and shows other codes as grey', () => {
    expect(sharedDefinitions(readSharedTags({ tags: {
      a: { label: 'A', color: '#1a73e8' },
      b: { label: 'B', color: '#1A73E8' },
      c: { label: 'C', color: '#abc' },
      d: { label: 'D', color: 'red' },
      e: { label: 'E', color: 'not-a-key' },
    } })).map((tag) => tag.color)).toEqual(['#1a73e8', '#1a73e8', 'gray', 'red', 'gray']);
  });
});

describe('planSharedTagsSave', () => {
  it('patches only the tags that change', () => {
    const { patches, result } = planSharedTagsSave(readSharedTags(MAP), [
      { id: 'new/child', value: { label: 'Child', color: 'blue' } },
      { id: 'URGENT', value: null },
    ]);
    expect(patches).toEqual([
      { path: ['tags', 'new/child'], value: { label: 'Child', color: 'blue' } },
      { path: ['tags', 'urgent'], value: null },
    ]);
    expect(Object.keys(result.entries).sort()).toEqual(['new/child', 'other']);
  });

  it('keeps the fields of a changed tag it doesn\'t know, and its color unless one was picked', () => {
    const { patches } = planSharedTagsSave(readSharedTags(MAP), [{ id: 'other', value: { label: 'Renamed' } }]);
    expect(patches).toEqual([{ path: ['tags', 'other'], value: { label: 'Renamed', color: 'chartreuse', icon: 'flame' } }]);
  });

  it('writes a hex color as given and keeps it through a rename', () => {
    const picked = applySharedTagChanges(readSharedTags(MAP), [{ id: 'urgent', value: { label: 'Urgent', color: '#1a73e8' } }]);
    expect(picked.entries.urgent).toEqual({ label: 'Urgent', color: '#1a73e8' });
    const renamed = applySharedTagChanges(picked, [{ id: 'urgent', value: { label: 'Now' } }]);
    expect(renamed.entries.urgent).toEqual({ label: 'Now', color: '#1a73e8' });
  });

  it('writes an earlier shape once, whole, as the map', () => {
    const { patches, result } = planSharedTagsSave(
      readSharedTags({ list: [{ id: 'urgent', label: 'Urgent', color: 'red' }] }),
      [{ id: 'later', value: { label: 'Later', color: 'blue' } }],
    );
    expect(patches).toEqual([{ path: [], value: { tags: { urgent: { label: 'Urgent', color: 'red' }, later: { label: 'Later', color: 'blue' } } } }]);
    expect(result.patchable).toBe(true);
  });

  it('refuses more than 8 KB of UTF-8, counted in bytes not characters', () => {
    // 100 names of 30 two-byte characters: about 4.9 K characters, over 8 K bytes.
    const changes = Array.from({ length: 100 }, (_, i) => ({ id: `t${i}`, value: { label: 'ä'.repeat(30), color: 'red' } }));
    const json = JSON.stringify({ tags: Object.fromEntries(changes.map((c) => [c.id, c.value])) });
    expect(json.length).toBeLessThan(8192);
    expect(() => planSharedTagsSave(EMPTY_SHARED_TAGS, changes)).toThrow(MetadataTooLargeError);
    expect(() => planSharedTagsSave(EMPTY_SHARED_TAGS, changes.slice(0, 50))).not.toThrow();
  });
});

describe('groupAccountTags', () => {
  it('lists the shared definitions, then every tag on the messages nobody named', () => {
    const { definitions, discoveredIds } = groupAccountTags(
      [{ id: 'urgent', label: 'Urgent', color: 'red' }],
      { '$label:urgent': 4, '$label:q3-invoices': 2 },
      false,
    );
    expect(definitions.map((t) => t.id)).toEqual(['urgent', 'q3-invoices']);
    expect(definitions[1].label).toBe('Q3 Invoices');
    expect(discoveredIds).toEqual(['q3-invoices']);
  });

  it('names a tag by its shared definition whatever case the message uses', () => {
    const { definitions } = groupAccountTags([{ id: 'urgent', label: 'Urgent', color: 'red' }], { '$label:Urgent': 1 }, false);
    expect(definitions).toHaveLength(1);
  });
});

describe('the order of a login\'s own tags', () => {
  const at = { a: 1000, b: 2000, c: 3000, d: 4000 };

  it.each([
    ['one moved down', ['b', 'c', 'a', 'd'], { a: 3500 }],
    ['one moved to the top', ['d', 'a', 'b', 'c'], { d: 0 }],
    ['one moved to the end', ['a', 'c', 'd', 'b'], { b: 5000 }],
    ['a new one', ['a', 'x', 'b', 'c', 'd'], { x: 1500 }],
    ['the same order', ['a', 'b', 'c', 'd'], {}],
  ])('changes the position of as few as possible: %s', (_name, order, changed) => {
    expect(positionsFor(order, at)).toEqual(changed);
  });

  it('gives everything a new place when there is no room between two', () => {
    expect(positionsFor(['a', 'x', 'b'], { a: 1, b: 2 })).toEqual({ a: 1000, x: 2000, b: 3000 });
  });

  it('puts tags without a position last, by name, and a tag moved behind them where it was dropped', () => {
    const stored = readSharedTags({ tags: { b: { label: 'B', color: 'red' }, a: { label: 'A', color: 'red' }, z: { label: 'Z', color: 'red', position: 5 } } });
    const [z, a, b] = ownDefinitions(stored);
    expect([z.id, a.id, b.id]).toEqual(['z', 'a', 'b']);
    const after = applySharedTagChanges(stored, ownTagChanges(stored, [a, z, b], 1));
    expect(ownDefinitions(after).map((tag) => tag.id)).toEqual(['a', 'z', 'b']);
  });

  it('is what the list was, for any list it is changed to', () => {
    let stored = readSharedTags({ tags: {} });
    let seed = 7;
    const random = (below: number) => { seed = (seed * 16807) % 2147483647; return seed % below; };
    for (let round = 0; round < 200; round++) {
      const list = ownDefinitions(stored);
      for (let i = 0; i < 3; i++) {
        if (random(3) === 0 || list.length < 3) list.splice(random(list.length + 1), 0, { id: `t${round}-${i}`, label: `Tag ${random(50)}`, color: 'red' });
        else if (random(4) === 0) list.splice(random(list.length), 1);
        else list.splice(random(list.length), 0, ...list.splice(random(list.length), 1));
      }
      stored = applySharedTagChanges(stored, ownTagChanges(stored, list, round));
      expect(ownDefinitions(stored)).toEqual(list);
    }
  });
});

describe('notes about deleted tags', () => {
  it('make room for the tags, the oldest first', () => {
    const deleted = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`gone-${i}`, 1_767_000_000 + i]));
    const stored = readSharedTags({ tags: {}, deleted });
    const changes = Array.from({ length: 50 }, (_, i) => ({ id: `t${i}`, value: { label: `Tag ${i}`, color: 'red' } }));
    const { result } = planSharedTagsSave(stored, changes);
    expect(Object.keys(result.entries)).toHaveLength(50);
    expect(result.extra.deleted).toHaveProperty('gone-299');
    expect(result.extra.deleted).not.toHaveProperty('gone-0');
  });
});

describe('whether a waiting change still holds', () => {
  const add = { id: 'x', value: { label: 'X' }, at: 100 };
  const readd = { ...add, at: 61 };
  const tag = (made?: number) => ({ tags: { x: { label: 'X', ...(made ? { made } : {}) } }, deleted: {} });
  const note = (at: number) => ({ tags: {}, deleted: { x: at } });
  const nothing = { tags: {}, deleted: {} };
  const tried = ['r1'];

  it.each([
    // A tag the person made. What is there wins; nothing sent, nothing arrived.
    ['make, never sent: no tag', nothing, add, true],
    ['make, never sent: somebody made one', tag(90), add, false],
    ['make, never sent: one was deleted that nobody here had seen, by a clock that is behind', note(50), add, true],
    ['make, never sent: the same, by a clock that is ahead', note(500), add, true],
    // The answer to it was lost.
    ['make, tried: it didn\'t arrive', nothing, { ...add, tried }, true],
    ['make, tried: it did', tag(100), { ...add, tried }, false],
    ['make, tried: it did, and was deleted since, by any clock', note(101), { ...add, tried }, false],
    ['make again, tried: it didn\'t arrive, the note the person saw is still there', note(60), { ...readd, tried }, true],
    ['make, tried: another one was deleted before this one was made', note(70), { ...add, tried }, true],
    // A tag out of a list: nobody made it just now.
    ['from a list: no tag', nothing, { id: 'x', value: {} }, true],
    ['from a list: deleted, however long ago', note(1), { id: 'x', value: {} }, false],
    // Deleting is about the tag the person saw.
    ['delete: that tag', tag(), { id: 'x', value: null, at: 100 }, true],
    ['delete: that tag, made again before', tag(61), { id: 'x', value: null, at: 100, of: 61 }, true],
    ['delete: made again since, by a clock that is behind', tag(30), { id: 'x', value: null, at: 100 }, false],
    ['delete: made again since, by a clock that is ahead', tag(500), { id: 'x', value: null, at: 100, of: 61 }, false],
    ['delete: gone, with a note', note(30), { id: 'x', value: null, at: 100 }, false],
    ['delete: gone without a note', nothing, { id: 'x', value: null, at: 100 }, true],
    // An edit changes what is there, and makes nothing.
    ['edit', tag(500), { id: 'x', value: { label: 'Y' }, edit: true as const, at: 100 }, true],
  ])('%s', (_name, account, change, holds) => {
    const { left, gone } = settleChanges(readSharedTags(account), [change]);
    expect([left.length, gone.length]).toEqual(holds ? [1, 0] : [0, 1]);
  });

  const of = (changes: SharedTagChange[]) => changes.map(({ at, of: tagOf }) => [at, tagOf]);

  it('a tag that goes over a higher note gets a number above it, and what waits behind it follows', () => {
    const queue = [add, { id: 'x', value: null, at: 101, of: 100 }, { ...add, at: 102 }, { id: 'x', value: null, at: 900, of: 102 }];
    const { left } = settleChanges(readSharedTags(note(500)), queue);
    expect(of(left)).toEqual([[501, undefined], [502, 501], [503, undefined], [900, 503]]);
    // It may have arrived with this number, and was deleted since: a second look doesn't give it another one.
    const sent = markTried([left[0]], 'r1');
    expect(settleChanges(readSharedTags(note(500)), sent).left).toEqual(sent);
    expect(settleChanges(readSharedTags(note(502)), sent).left).toEqual([]);
  });

  it('two tabs have one number for a change, and what one of them did behind it is about that', () => {
    const made = { ...add, key: 'k1' };
    const raised = markTried([{ ...made, at: 501 }], 'r1');
    const behind = { id: 'x', value: null, at: 101, of: 100, key: 'k2' };
    const both = joinChanges(raised, [made, behind]);
    expect(of(both)).toEqual([[501, undefined], [502, 501]]);
    expect(joinChanges([made, behind], raised)).toEqual(both);
  });

  it('the numbers of one id go up behind a change that keeps its own, and a delete can name either number of a tag', () => {
    const late = { id: 'x', value: null, at: 100, of: 501, key: 'k2' };
    expect(of(joinChanges([{ ...add, at: 501, key: 'k1' }, late], []))).toEqual([[501, undefined], [502, 501]]);
    const gone = { id: 'x', value: null, at: 600, of: 599, key: 'k0' };
    const [here, there] = [[gone, { ...add, at: 501, key: 'k1' }, late], [{ ...gone, at: 50, of: 49 }, { ...add, key: 'k1' }]];
    const both = joinChanges(here, there);
    expect(of(both)).toEqual([[600, 599], [601, undefined], [602, 601]]);
    expect(joinChanges(there, here)).toEqual(both);
    expect(joinChanges(both, there)).toEqual(both);
  });

  it('a request that was refused says nothing about another one with the same change', () => {
    const both = joinChanges(markTried([{ ...add, key: 'k1' }], 'r2'), markTried([{ ...add, key: 'k1' }], 'r1'));
    expect(both[0].tried).toEqual(['r1', 'r2']);
    const left = unmarkTried(both, new Set(['r1']));
    expect(settleChanges(readSharedTags(note(200)), left).left).toEqual([]);
    expect(unmarkTried(left, new Set(['r2']))).toEqual([{ ...add, key: 'k1' }]);
    expect(['r3', 'r4', 'r5', 'r6'].reduce(markTried, left)[0].tried).toHaveLength(3);
  });

  it('a tag made without a connection leaves the numbers of the ones before it behind', () => {
    // Made by a clock that is ahead, answer lost; deleted; made by a third one offline; deleted again.
    const early = markTried([{ ...add, at: 500 }], 'r1');
    let account = readSharedTags(note(501));
    account = applySharedTagChanges(account, settleChanges(account, [add]).left);
    // A delete of a tag that had the number it was made with before doesn't mean this one.
    expect(settleChanges(account, [{ id: 'x', value: null, at: 101, of: 100 }]).left).toEqual([]);
    account = applySharedTagChanges(account, ownTagChanges(account, [], 101));
    expect(settleChanges(account, early).left).toEqual([]);
  });

  /** One browser's changes to the tag, one after the other, each made on what it saw then. */
  function changesTo(stored: StoredSharedTags, steps: Array<'delete' | 'make'>, now: number): SharedTagChange[] {
    let seen = stored;
    return steps.flatMap((step) => {
      const list = ownDefinitions(seen).filter((known) => known.id !== 'x');
      const changes = ownTagChanges(seen, step === 'make' ? [...list, { id: 'x', label: 'X', color: 'red' }] : list, now);
      seen = applySharedTagChanges(seen, changes);
      return changes;
    });
  }

  /** Every way to go on from here in up to `most` steps: a tag that is there can be deleted, else one is made. */
  const waysOn = (stored: StoredSharedTags, most: number) => Array.from({ length: most + 1 }, (_, count) =>
    Array.from({ length: count }, (_step, i) => ((i % 2 === 0) === ('x' in stored.entries) ? 'delete' as const : 'make' as const)));

  it.each([[0], [300], [-300]])('one browser\'s steps never undo what another did before and after them, its clock %i seconds off', (off) => {
    // The last ones are from a clock that was ahead.
    const starts = [tag(), nothing, note(1000), note(5000), tag(5000)].map(readSharedTags);
    for (const start of starts) {
      for (const steps of waysOn(start, 3)) {
        const waiting = changesTo(start, steps, 1000 + off);
        for (const before of waysOn(start, 2)) {
          const met = applySharedTagChanges(start, changesTo(start, before, 1000));
          const sent = markTried(settleChanges(met, waiting).left, 'r1');
          const arrived = applySharedTagChanges(met, sent);
          for (const later of waysOn(arrived, 3)) {
            const now = applySharedTagChanges(arrived, changesTo(arrived, later, 1005));
            // The answer was lost, and the steps are tried again.
            expect(applySharedTagChanges(now, settleChanges(now, sent).left)).toEqual(now);
          }
          // Had they not arrived, all of them would still be made.
          expect(applySharedTagChanges(met, settleChanges(met, sent).left)).toEqual(arrived);
        }
      }
    }
  });
});

describe('a tag deleted and made again in another spelling', () => {
  it('is deleted under the one and written under the other, in one save', () => {
    const stored = readSharedTags({ tags: { Work: { label: 'Old', color: 'red' } } });
    const { patches, result } = planSharedTagsSave(stored, [{ id: 'Work', value: null }, { id: 'work', value: { label: 'Work', color: 'red' } }]);
    expect(patches).toEqual([{ path: ['tags', 'Work'], value: null }, { path: ['tags', 'work'], value: { label: 'Work', color: 'red' } }]);
    expect(Object.keys(result.entries)).toEqual(['work']);
  });
});

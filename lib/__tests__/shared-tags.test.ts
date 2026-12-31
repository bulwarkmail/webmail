import { describe, expect, it } from 'vitest';
import {
  EMPTY_SHARED_TAGS,
  applySharedTagChanges,
  groupAccountTags,
  ownDefinitions,
  ownTagChanges,
  planSharedTagsSave,
  positionsFor,
  readSharedTags,
  sharedDefinitions,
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

describe('a tag deleted and made again in another spelling', () => {
  it('is deleted under the one and written under the other, in one save', () => {
    const stored = readSharedTags({ tags: { Work: { label: 'Old', color: 'red' } } });
    const { patches, result } = planSharedTagsSave(stored, [{ id: 'Work', value: null }, { id: 'work', value: { label: 'Work', color: 'red' } }]);
    expect(patches).toEqual([{ path: ['tags', 'Work'], value: null }, { path: ['tags', 'work'], value: { label: 'Work', color: 'red' } }]);
    expect(Object.keys(result.entries)).toEqual(['work']);
  });
});

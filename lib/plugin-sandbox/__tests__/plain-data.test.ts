import { describe, it, expect } from 'vitest';
import {
  PLAIN_DATA_CACHE_LIMIT,
  markPlainData,
  parseSharedJson,
  sharedJson,
  type PlainDataCache,
  type PlainDataChannel,
} from '../plain-data';

function largeView(id: string) {
  return markPlainData({
    id,
    subject: `Subject ${id}`,
    source: 'x'.repeat(2048),
    nested: { tags: ['a', 'b'] },
  });
}

describe('plain-data channel deduplication', () => {
  it('sends definition on first message and small reference on subsequent messages', () => {
    const channel: PlainDataChannel = new Map();
    const cache: PlainDataCache = new Map();
    const view = largeView('m1');

    const firstRaw = sharedJson([view], channel);
    const secondRaw = sharedJson({ deviceType: 'desktop', email: view }, channel);
    expect(firstRaw).not.toBeNull();
    expect(secondRaw).not.toBeNull();
    expect(firstRaw!.length).toBeGreaterThan(2000);
    expect(secondRaw!.length).toBeLessThan(80);

    const firstDecoded = parseSharedJson(firstRaw!, cache) as [ReturnType<typeof largeView>];
    const secondDecoded = parseSharedJson(secondRaw!, cache) as { deviceType: string; email: ReturnType<typeof largeView> };
    expect(firstDecoded[0]).toEqual(view);
    expect(secondDecoded.deviceType).toBe('desktop');
    expect(secondDecoded.email).toEqual(view);
  });

  it('deduplicates repeated references within a single outer payload', () => {
    const channel: PlainDataChannel = new Map();
    const cache: PlainDataCache = new Map();
    const view = largeView('dup');

    const raw = sharedJson([view, view], channel)!;
    expect(raw.length).toBeLessThan(2600);
    const decoded = parseSharedJson(raw, cache) as [ReturnType<typeof largeView>, ReturnType<typeof largeView>];
    expect(decoded[0]).toEqual(view);
    expect(decoded[1]).toEqual(view);
    expect(decoded[0]).not.toBe(decoded[1]);
  });

  it('isolates handler mutations on decoded objects from cached copies', () => {
    const channel: PlainDataChannel = new Map();
    const cache: PlainDataCache = new Map();
    const view = largeView('iso');

    const first = parseSharedJson(sharedJson([view], channel)!, cache) as [ReturnType<typeof largeView>];
    first[0].subject = 'mutated-first';
    first[0].nested.tags.push('evil');

    const second = parseSharedJson(sharedJson([view], channel)!, cache) as [ReturnType<typeof largeView>];
    expect(second[0].subject).toBe('Subject iso');
    expect(second[0].nested.tags).toEqual(['a', 'b']);

    second[0].subject = 'mutated-second';
    const third = parseSharedJson(sharedJson([view], channel)!, cache) as [ReturnType<typeof largeView>];
    expect(third[0].subject).toBe('Subject iso');
  });

  it('evicts the least-recently-used entry past PLAIN_DATA_CACHE_LIMIT and re-emits def cleanly', () => {
    const channel: PlainDataChannel = new Map();
    const cache: PlainDataCache = new Map();
    const items = Array.from({ length: PLAIN_DATA_CACHE_LIMIT + 1 }, (_, i) => largeView(`lru-${i}`));

    for (let i = 0; i < PLAIN_DATA_CACHE_LIMIT; i++) {
      const raw = sharedJson({ item: items[i] }, channel)!;
      expect(parseSharedJson(raw, cache)).toEqual({ item: items[i] });
    }
    expect(channel.size).toBe(PLAIN_DATA_CACHE_LIMIT);
    expect(cache.size).toBe(PLAIN_DATA_CACHE_LIMIT);

    // Touch item 0 so item 1 becomes least recently used.
    const touchedRaw = sharedJson({ item: items[0] }, channel)!;
    expect(touchedRaw.length).toBeLessThan(80);
    expect(parseSharedJson(touchedRaw, cache)).toEqual({ item: items[0] });

    // Adding the 17th distinct object evicts item 1, keeping item 0.
    const overflowRaw = sharedJson({ item: items[PLAIN_DATA_CACHE_LIMIT] }, channel)!;
    expect(parseSharedJson(overflowRaw, cache)).toEqual({ item: items[PLAIN_DATA_CACHE_LIMIT] });
    expect(channel.size).toBe(PLAIN_DATA_CACHE_LIMIT);
    expect(cache.size).toBe(PLAIN_DATA_CACHE_LIMIT);

    // Item 0 is still cached (ref); item 1 was evicted (must re-emit def).
    const item0Again = sharedJson({ item: items[0] }, channel)!;
    expect(item0Again.length).toBeLessThan(80);
    expect(parseSharedJson(item0Again, cache)).toEqual({ item: items[0] });

    const item1Again = sharedJson({ item: items[1] }, channel)!;
    expect(item1Again.length).toBeGreaterThan(2000);
    expect(parseSharedJson(item1Again, cache)).toEqual({ item: items[1] });
  });

  it('rolls back channel updates if compose bails on a non-JSON sibling value', () => {
    const channel: PlainDataChannel = new Map();
    const cache: PlainDataCache = new Map();
    const view = largeView('rollback');

    expect(sharedJson({ ok: view, bad: new Date() }, channel)).toBeNull();
    expect(channel.size).toBe(0);

    const validRaw = sharedJson({ ok: view }, channel)!;
    expect(validRaw.length).toBeGreaterThan(2000);
    expect(parseSharedJson(validRaw, cache)).toEqual({ ok: view });
  });

  it('supports legacy no-channel mode and plain JSON decoding', () => {
    const cache: PlainDataCache = new Map();
    const view = largeView('legacy');

    const raw = sharedJson([view])!;
    expect(raw).not.toContain('__bulwark_pd_');
    expect(parseSharedJson(raw, cache)).toEqual([view]);
  });
});

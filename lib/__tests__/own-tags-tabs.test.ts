import { expect, it } from 'vitest';
import { mergeOwnTags, type OwnTagsRecord } from '@/lib/own-tags-storage';
import { readSharedTags, type SharedTagChange } from '@/lib/shared-tags';
import { stableJson } from '@/lib/stable-json';

// Each tab joins its own state with what another one wrote, and writes what differs.
// Whatever three of them start with, they agree after a few writes.

let seed = 0;
const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000; };
const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)];

const STORED = [
  null,
  readSharedTags({ tags: {}, deleted: {} }),
  readSharedTags({ tags: { a: { label: 'A', color: 'red', made: 100 } }, deleted: {} }),
  readSharedTags({ tags: { a: { label: 'A2', color: 'blue', made: 100 } }, deleted: {} }),
  readSharedTags({ tags: {}, deleted: { a: 200 } }),
];
const TRIED = [{}, { tried: ['r1'] }, { tried: ['r2'] }, { tried: ['r1', 'r2'] }];
type Action = (key: string) => SharedTagChange;
/** What was done under one key. The copies of two tabs differ in their numbers, and an edit can have become a new tag. */
const ACTIONS: ((id: string) => Action)[] = [
  (id) => (key) => ({ id, key, value: { label: 'L', color: 'red' }, at: pick([100, 200, 501]) }),
  (id) => (key) => ({ id, key, value: null, at: pick([101, 201, 502]), ...pick([{}, { of: 100 }, { of: 501 }]) }),
  (id) => (key) => ({ id, key, at: 100, ...pick([{ value: { label: 'E' }, edit: true as const }, { value: { label: 'E', color: 'red' } }]) }),
];

function record(times: readonly number[], actions: Record<string, Action>): OwnTagsRecord {
  const stored = pick(STORED);
  return {
    accountId: 'a', server: 's', stored, knownAt: pick(times),
    ...(stored && random() < 0.25 ? { unsaved: true } : {}),
    ...(stored && random() < 0.25 ? { begun: true } : {}),
    pending: Object.keys(actions).filter(() => random() < 0.4).map((key) => ({ ...actions[key](key), ...pick(TRIED) })),
    done: pick([[], ['k1'], ['r1'], ['k1', 'r1'], ['r2']]),
    ...(random() < 0.3 ? { held: { print: pick(['p1', 'p2']), bytes: pick([8000, 8100]) } } : {}),
    told: pick([[], ['t1'], ['t2']]),
  };
}

it.each([
  ['the same time', [1000]],
  ['any times', [0, 1000, 1001, 1002]],
])('three tabs with states of %s agree and stop writing', (_name, times) => {
  for (seed = 1; seed < 3_000_000_000; seed += 1_500_007) {
    const start = seed;
    const actions = Object.fromEntries(['k1', 'k2', 'k3'].map((key) => [key, pick(ACTIONS)(pick(['a', 'b']))]));
    const tabs = [record(times, actions), record(times, actions), record(times, actions)];
    expect(stableJson(mergeOwnTags(tabs[0], tabs[1])), `start ${start}`).toBe(stableJson(mergeOwnTags(tabs[1], tabs[0])));
    let [storage] = tabs;
    let writes = 0;
    for (const queue = [1, 2]; queue.length > 0 && writes < 20;) {
      const tab = queue.shift()!;
      tabs[tab] = mergeOwnTags(storage, tabs[tab]);
      if (stableJson(tabs[tab]) === stableJson(storage)) continue;
      storage = tabs[tab];
      writes++;
      queue.push(...[0, 1, 2].filter((other) => other !== tab && !queue.includes(other)));
    }
    expect(writes, `start ${start}`).toBeLessThan(10);
    expect(new Set(tabs.map(stableJson)).size, `start ${start}`).toBe(1);
    seed = start;
  }
});

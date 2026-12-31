import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { getAccountRecord, isAccountFile, knownStoreFiles, moveAccountRecord, openAccountKey, replaceAccountKey, rewrapAccountKey, takeAccountKey, type WrapLayer } from '../client/keys';

it('a store goes on under another id with its key and its file, and the first id starts anew', async () => {
  const before = await openAccountKey('alice@mail.example.test');
  expect(await moveAccountRecord('alice@mail.example.test', 'aside:1')).toBe(true);
  expect(await getAccountRecord('alice@mail.example.test')).toBeNull();
  const moved = await openAccountKey('aside:1');
  expect([moved.keyHex, moved.record.file, moved.fresh]).toEqual([before.keyHex, before.record.file, false]);
  // Files no record names are pruned.
  expect(await knownStoreFiles()).toEqual([before.record.file]);
  expect((await openAccountKey('alice@mail.example.test')).keyHex).not.toBe(before.keyHex);
  expect(await moveAccountRecord('nobody', 'aside:2')).toBe(false);
});

it('an id that has a store keeps it, and so does the other', async () => {
  const [one, two] = [await openAccountKey('one'), await openAccountKey('two')];
  await expect(moveAccountRecord('one', 'two')).rejects.toThrow();
  expect((await openAccountKey('one')).keyHex).toBe(one.keyHex);
  expect((await openAccountKey('two')).keyHex).toBe(two.keyHex);
});

it('a store that moved while its account is removed keeps its file', async () => {
  const { record } = await openAccountKey('leaves');
  // Both go for the key at once: whoever is second finds none.
  const [, taken] = await Promise.all([moveAccountRecord('leaves', 'aside:leaves'), takeAccountKey('leaves')]);
  expect(taken).toBeNull();
  expect(await isAccountFile('aside:leaves', record.file)).toBe(true);
  expect(await takeAccountKey('aside:leaves')).toMatchObject({ file: record.file });
  expect(await getAccountRecord('aside:leaves')).toBeNull();
});

/** A layer that takes its time: something else happens before it is done. */
const layerThat = (meanwhile: () => Promise<unknown>): WrapLayer => ({
  name: 'slow',
  wrap: async (data) => { await meanwhile(); return new Uint8Array(data); },
  unwrap: async (data) => new Uint8Array(data),
});

it.each([
  ['a key opened with a new layer', (id: string, layer: WrapLayer) => openAccountKey(id, [layer])],
  ['a change of layers', (id: string, layer: WrapLayer) => rewrapAccountKey(id, [], [layer])],
  ['a new key', (id: string, layer: WrapLayer) => replaceAccountKey(id, 'ab'.repeat(32), '/new.db', [layer])],
])('a store that moved meanwhile does not come back under the first id: %s', async (what, change) => {
  const { record } = await openAccountKey(what);
  await expect(change(what, layerThat(() => moveAccountRecord(what, `aside:${what}`)))).rejects.toMatchObject({ name: 'StoreAccountClosedError' });
  expect(await getAccountRecord(what)).toBeNull();
  expect(await isAccountFile(`aside:${what}`, record.file)).toBe(true);
});

it('a new key does not take the place of a store that came meanwhile', async () => {
  const { record } = await openAccountKey('aside:back');
  await expect(openAccountKey('back', [layerThat(() => moveAccountRecord('aside:back', 'back'))])).rejects.toMatchObject({ name: 'StoreAccountClosedError' });
  expect(await isAccountFile('back', record.file)).toBe(true);
});

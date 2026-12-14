import { describe, expect, it } from 'vitest';
import { changesOf, getObjects, queryObjects, setObjects } from '../methods';
import { answering, fakeTransport } from './fake-transport';

const USING = ['urn:ietf:params:jmap:core', 'urn:example:things'];

describe('the standard methods', () => {
  it('send one call named by type, with the arguments and using as given', async () => {
    const { transport, sent } = fakeTransport(answering('Thing/get', { list: [{ id: 'x' }], notFound: [] }));
    const result = await getObjects<{ id: string }>(transport, 'Thing', { accountId: 'a1', ids: ['x'] }, USING, { onError: 'throw', message: 'm' }, { networkOnly: true });
    expect(result.list).toEqual([{ id: 'x' }]);
    expect(sent).toEqual([{ methodCalls: [['Thing/get', { accountId: 'a1', ids: ['x'] }, '0']], using: USING, options: { networkOnly: true } }]);
  });

  it('read query, set and changes answers as their typed results', async () => {
    const q = fakeTransport(answering('Thing/query', { ids: ['a', 'b'], position: 0 }));
    expect((await queryObjects(q.transport, 'Thing', { accountId: 'a1' }, USING, { onError: 'throw', message: 'm' })).ids).toEqual(['a', 'b']);

    const s = fakeTransport(answering('Thing/set', { created: { n: { id: 'new' } }, notUpdated: { o: { type: 'notFound' } } }));
    const set = await setObjects(s.transport, 'Thing', { accountId: 'a1', create: { n: {} } }, USING, { onError: 'throw', message: 'm' });
    expect(set.created?.n.id).toBe('new');
    expect(set.notUpdated?.o.type).toBe('notFound');
    expect(s.sent[0].methodCalls[0][0]).toBe('Thing/set');

    const c = fakeTransport(answering('Thing/changes', { created: ['a'], destroyed: ['b'], newState: 's2', hasMoreChanges: false }));
    const changes = await changesOf(c.transport, 'Thing', { accountId: 'a1', sinceState: 's1' }, USING, { onError: 'fail', what: 'Thing/changes' });
    expect(changes).toMatchObject({ created: ['a'], destroyed: ['b'], newState: 's2' });
  });

  it('apply the error policy to a refused call', async () => {
    const { transport } = fakeTransport(answering('error', { type: 'cannotCalculateChanges' }));
    await expect(changesOf(transport, 'Thing', { accountId: 'a1', sinceState: 's1' }, USING, { onError: 'empty', empty: null })).resolves.toBeNull();
    await expect(setObjects(transport, 'Thing', { accountId: 'a1' }, USING, { onError: 'fail', what: 'Save thing' })).rejects.toThrow('Save thing failed: cannotCalculateChanges');
  });
});

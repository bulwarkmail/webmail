// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { withRealIds, type RealRecord } from '../stand-in-ids';

const REAL: Record<string, RealRecord | null> = {
  'local-a': { jmap: 'own', id: 'm1' },
  'local-b': { jmap: 'group', id: 'm1' },
  'local-new': null,
};
const swap = (...calls: Array<[string, Record<string, unknown>]>) => withRealIds(calls.map(([name, args], i) => [name, args, String(i)] as [string, Record<string, unknown>, string]), REAL, 'own');

describe('withRealIds', () => {
  it.each(['Email', 'CalendarEvent'])('swaps a stand-in only in calls for the account its record is in: %s', (type) => {
    const calls = (accountId: string | undefined, id: string): Array<[string, Record<string, unknown>]> => [
      [`${type}/get`, { accountId, ids: [id] }],
      [`${type}/set`, { accountId, update: { [id]: { 'keywords/$seen': true } } }],
      [`${type}/set`, { accountId, destroy: [id] }],
    ];
    const there = calls('own', 'm1').map(([name, args], i) => [name, args, String(i)]);
    expect(swap(...calls('own', 'local-a'))).toMatchObject({ calls: there, left: false });
    // A call that names no account is for the client's own.
    expect(swap(...calls(undefined, 'local-a')).calls[2][1].destroy).toEqual(['m1']);
    for (const call of calls('group', 'local-a')) expect(swap(call)).toMatchObject({ calls: [[...call, '0']], left: true });
  });

  it('decides for each call of a request, and gives each its own ids back', () => {
    const swapped = swap(
      ['Email/set', { accountId: 'own', destroy: ['local-a'] }],
      ['Email/set', { accountId: 'group', destroy: ['local-b', 'm2'] }],
      ['Email/set', { accountId: 'group', destroy: ['m1'] }],
    );
    expect(swapped.left).toBe(false);
    expect(swapped.calls.map(([, args]) => args.destroy)).toEqual([['m1'], ['m1', 'm2'], ['m1']]);
    const answer = swapped.restore({ methodResponses: swapped.calls.map(([name, args, id]) => [name, { destroyed: args.destroy }, id]), sessionState: 's' } as never) as { methodResponses: Array<[string, { destroyed: string[] }]> };
    expect(answer.methodResponses.map(([, result]) => result.destroyed)).toEqual([['local-a'], ['local-b', 'm2'], ['m1']]);

    const mixed = swap(['Email/get', { accountId: 'own', ids: ['local-a'] }], ['Email/get', { accountId: 'group', ids: ['local-a'] }]);
    expect(mixed.calls.map(([, args]) => args.ids)).toEqual([['m1'], ['local-a']]);
    expect(mixed.left).toBe(true);
  });

  it('leaves one that has not reached the server', () => {
    expect(swap(['Email/get', { accountId: 'own', ids: ['local-new', 'local-a'] }])).toMatchObject({ calls: [['Email/get', { ids: ['local-new', 'm1'] }, '0']], left: true });
  });
});

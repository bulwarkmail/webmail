import { describe, expect, it } from 'vitest';
import { splitOwnedAndShared } from '../owned-and-shared';

describe('splitOwnedAndShared', () => {
  it('keeps the own ones and groups the shared ones by the account they come from', () => {
    const list = [
      { id: 'a' },
      { id: 'b', isShared: true, accountId: 'x', accountName: 'Xena' },
      { id: 'c', isShared: true, accountId: 'y' },
      { id: 'd', isShared: true, accountId: 'x', accountName: 'Xena' },
      { id: 'e', isShared: false },
    ];
    expect(splitOwnedAndShared(list)).toEqual({
      owned: [{ id: 'a' }, { id: 'e', isShared: false }],
      sharedGroups: [
        { label: 'Xena', items: [list[1], list[3]] },
        { label: 'y', items: [list[2]] },
      ],
    });
  });

  it('falls back to the name, then the id, to group a shared one', () => {
    const list = [{ id: 'z', isShared: true, accountName: 'Zed' }, { id: 'q', isShared: true }];
    expect(splitOwnedAndShared(list).sharedGroups).toEqual([
      { label: 'Zed', items: [list[0]] },
      { label: 'q', items: [list[1]] },
    ]);
  });
});

import { describe, expect, it } from 'vitest';
import { setBounded } from '../bounded-map';

describe('setBounded', () => {
  it('drops the entries written longest ago once the limit is passed', () => {
    const map = new Map([['a', 1], ['b', 2], ['c', 3]]);
    setBounded(map, 'd', 4, 2);
    expect([...map]).toEqual([['c', 3], ['d', 4]]);
  });

  it('writes a known key again without dropping another, and moves it to the end', () => {
    const map = new Map([['a', 1], ['b', 2]]);
    setBounded(map, 'a', 9, 2);
    expect([...map]).toEqual([['b', 2], ['a', 9]]);
  });
});

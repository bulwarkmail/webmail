import { describe, expect, it } from 'vitest';
import { sameJson } from '../same-json';

describe('sameJson', () => {
  it('ignores the order of members and members that are undefined', () => {
    expect(sameJson({ a: 1, b: { c: [1], d: null } }, { b: { d: null, c: [1] }, a: 1, e: undefined })).toBe(true);
  });

  it('tells apart the order of a list, a missing member, null and a list from an object', () => {
    expect(sameJson([1, 2], [2, 1])).toBe(false);
    expect(sameJson({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(sameJson({ a: null }, {})).toBe(false);
    expect(sameJson([], {})).toBe(false);
  });
});

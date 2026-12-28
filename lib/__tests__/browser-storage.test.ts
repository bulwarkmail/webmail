import { afterEach, describe, expect, it, vi } from 'vitest';
import { matchingKeys, readText, removeKeys, writeText } from '@/lib/browser-storage';

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

function blockStorage() {
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new DOMException('denied', 'SecurityError'); });
}

describe('texts in browser storage', () => {
  it('keeps a text in the area asked for, and null removes it', () => {
    writeText('a', '1');
    writeText('a', '2', 'session');
    expect([readText('a'), readText('a', 'session')]).toEqual(['1', '2']);
    writeText('a', null);
    expect([readText('a'), readText('a', 'session')]).toEqual([null, '2']);
  });

  it('removes every matching key, also ones next to each other', () => {
    for (const key of ['x:1', 'x:2', 'y', 'x:3']) writeText(key, '1');
    removeKeys((key) => key.startsWith('x:'));
    expect(matchingKeys(() => true)).toEqual(['y']);
  });

  it('reads nothing and goes on when storage is blocked, but never lists it as empty', () => {
    blockStorage();
    expect(readText('a')).toBeNull();
    expect(() => { writeText('a', '1'); removeKeys(() => true); }).not.toThrow();
    expect(() => matchingKeys(() => true)).toThrow('denied');
  });
});

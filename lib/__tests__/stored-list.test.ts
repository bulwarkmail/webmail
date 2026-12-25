import { afterEach, describe, expect, it, vi } from 'vitest';
import { isString, readStoredList, takeNotice, writeStoredJson } from '../stored-record';

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe('lists and notes in browser storage', () => {
  it('gives the entries that pass the check, from the storage they were written to', () => {
    writeStoredJson('list', ['a', 1, null, 'b'], 'session');
    expect(readStoredList('list', isString, 'session')).toEqual(['a', 'b']);
    expect(readStoredList('list', isString)).toEqual([]);
    writeStoredJson('list', null, 'session');
    expect(sessionStorage.getItem('list')).toBeNull();
  });

  it('gives an empty list for damaged JSON, for something else and for blocked storage', () => {
    localStorage.setItem('damaged', '["a"');
    localStorage.setItem('object', '{"a":1}');
    expect(readStoredList('damaged', isString)).toEqual([]);
    expect(readStoredList('object', isString)).toEqual([]);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(() => writeStoredJson('list', ['a'])).not.toThrow();
    expect(readStoredList('list', isString)).toEqual([]);
  });

  it('gives a one-time note once', () => {
    sessionStorage.setItem('note', '');
    expect([takeNotice('note'), takeNotice('note')]).toEqual([true, false]);
  });
});

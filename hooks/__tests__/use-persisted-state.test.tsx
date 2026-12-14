import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { choiceFormat, stringSetFormat, usePersistedState } from '../use-persisted-state';

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('usePersistedState', () => {
  it('starts at the initial value and writes nothing until set', () => {
    const { result } = renderHook(() => usePersistedState('k', true));
    expect(result.current[0]).toBe(true);
    expect(localStorage.getItem('k')).toBeNull();
  });

  it('reads the stored JSON value and writes each new one', () => {
    localStorage.setItem('k', 'false');
    const { result } = renderHook(() => usePersistedState('k', true));
    expect(result.current[0]).toBe(false);
    act(() => result.current[1]((prev) => !prev));
    expect(result.current[0]).toBe(true);
    expect(localStorage.getItem('k')).toBe('true');
  });

  it('takes the initial value when the stored text is broken', () => {
    localStorage.setItem('k', '{not json');
    const { result } = renderHook(() => usePersistedState('k', 7));
    expect(result.current[0]).toBe(7);
  });

  it('keeps working when storage cannot be read or written', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    const { result } = renderHook(() => usePersistedState('k', 'a'));
    expect(result.current[0]).toBe('a');
    act(() => result.current[1]('b'));
    expect(result.current[0]).toBe('b');
  });

  it('keeps a set of strings as a JSON array', () => {
    localStorage.setItem('ids', '["a","b"]');
    const { result } = renderHook(() => usePersistedState('ids', () => new Set<string>(), stringSetFormat));
    expect([...result.current[0]]).toEqual(['a', 'b']);
    act(() => result.current[1]((prev) => new Set([...prev, 'c'])));
    expect(localStorage.getItem('ids')).toBe('["a","b","c"]');
  });

  it('keeps a choice as 1 or 0 and removes it when unset', () => {
    localStorage.setItem('c', '1');
    const { result } = renderHook(() => usePersistedState<boolean | null>('c', null, choiceFormat));
    expect(result.current[0]).toBe(true);
    act(() => result.current[1](false));
    expect(localStorage.getItem('c')).toBe('0');
    act(() => result.current[1](null));
    expect(localStorage.getItem('c')).toBeNull();
  });

  it('gives a setter that stays the same across renders', () => {
    const { result, rerender } = renderHook(() => usePersistedState('k', 1));
    const first = result.current[1];
    rerender();
    expect(result.current[1]).toBe(first);
  });
});

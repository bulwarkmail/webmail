import { beforeEach, describe, expect, it } from 'vitest';
import { GONE_CONFIRM_MS, GONE_FORGET_MS, confirmGone } from '../plugin-gone';

// A browser deletes an admin plugin's code, data and connected accounts when
// the server says it is gone. One answer said so before: a single bad
// registry read on the server deleted them in every open tab.

const T0 = Date.UTC(2026, 11, 17, 9, 0, 0);

beforeEach(() => {
  localStorage.clear();
});

describe('a plugin the server says is gone', () => {
  it('goes only once a second answer, a refresh later, says so too', () => {
    expect(confirmGone(['guard', 'tabs'], ['guard'], T0)).toEqual([]);
    expect(confirmGone(['guard', 'tabs'], ['guard'], T0 + 5_000)).toEqual([]);
    expect(confirmGone(['guard', 'tabs'], ['guard'], T0 + GONE_CONFIRM_MS)).toEqual(['guard']);
    // And that is the end of it.
    expect(confirmGone(['tabs'], [], T0 + GONE_CONFIRM_MS + 1)).toEqual([]);
  });

  it('stays when an answer between still lists it', () => {
    confirmGone(['guard'], ['guard'], T0);
    confirmGone(['guard'], [], T0 + 30_000);
    expect(confirmGone(['guard'], ['guard'], T0 + 2 * GONE_CONFIRM_MS)).toEqual([]);
    expect(confirmGone(['guard'], ['guard'], T0 + 3 * GONE_CONFIRM_MS)).toEqual(['guard']);
  });

  it('starts over when the first answer is too old', () => {
    confirmGone(['guard'], ['guard'], T0);
    expect(confirmGone(['guard'], ['guard'], T0 + GONE_FORGET_MS + 1)).toEqual([]);
    expect(confirmGone(['guard'], ['guard'], T0 + GONE_FORGET_MS + 1 + GONE_CONFIRM_MS)).toEqual(['guard']);
  });

  it('counts the answers of two page loads', () => {
    confirmGone(['guard'], ['guard'], T0);
    // A new page reads what the first one kept.
    expect(localStorage.getItem('plugin-gone-seen')).toContain('guard');
    expect(confirmGone(['guard'], ['guard'], T0 + 10 * 60_000)).toEqual(['guard']);
    expect(localStorage.getItem('plugin-gone-seen')).toBeNull();
  });

  it('takes nothing when storage is blocked', () => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw new Error('blocked'); };
    try {
      confirmGone(['guard'], ['guard'], T0);
      expect(confirmGone(['guard'], ['guard'], T0 + GONE_CONFIRM_MS)).toEqual([]);
    } finally {
      Storage.prototype.setItem = original;
    }
  });
});

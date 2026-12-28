import { afterEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { scrubBrowserStorage } from '@/lib/app-lock/scrub';
import { writeAppLockFile } from '@/lib/app-lock/state';
import { remembered } from '@/lib/remembered';

const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve));
const isNumber = (raw: unknown) => (typeof raw === 'number' ? raw : undefined);

afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
});

describe('remembered while the app is locked', () => {
  it('leaves nothing in storage, and starts empty after the unlock', async () => {
    const map = remembered<number>({ key: 'bulwark-body-heights-v1', max: 10, parse: isNumber });
    map.set('login-a', 'e1', 1);
    await flush();
    writeAppLockFile({ on: true, locked: true });
    await scrubBrowserStorage();
    map.set('login-a', 'e2', 2);
    await flush();
    expect(localStorage.getItem('bulwark-body-heights-v1')).toBeNull();
    writeAppLockFile({ on: true, locked: false });
    map.reload();
    expect(map.entries('login-a')).toEqual([]);
  });
});

describe('remembered', () => {
  it('keeps at most max entries, dropping the oldest, and reads them back after a reload', async () => {
    const map = remembered<number>({ key: 'test-bounds-v1', max: 3, parse: isNumber });
    for (let i = 1; i <= 5; i++) map.set('login-a', `e${i}`, i);
    await flush();
    map.reload();
    expect(map.entries('login-a')).toEqual([['e3', 3], ['e4', 4], ['e5', 5]]);
    expect(JSON.parse(localStorage.getItem('test-bounds-v1')!)).toHaveLength(3);
  });

  it('keeps one login apart from another', () => {
    const map = remembered<number>({ key: 'test-scope-v1', max: 10, parse: isNumber });
    map.set('login-a', 'e1', 1);
    expect(map.get('login-b', 'e1')).toBeUndefined();
    expect(map.get('login-a', 'e1')).toBe(1);
  });

  it('reads corrupt storage as empty and skips entries it cannot use', () => {
    localStorage.setItem('test-corrupt-v1', '{not json');
    const broken = remembered<number>({ key: 'test-corrupt-v1', max: 10, parse: isNumber });
    expect(broken.entries('login-a')).toEqual([]);

    localStorage.setItem('test-mixed-v1', JSON.stringify([
      ['login-a', 'ok', 1, Date.now()],
      ['login-a', 'bad-value', 'one', Date.now()],
      ['login-a', 'no-time', 2],
      'garbage',
      [1, 'bad-scope', 3, Date.now()],
    ]));
    const mixed = remembered<number>({ key: 'test-mixed-v1', max: 10, parse: isNumber });
    expect(mixed.entries('login-a')).toEqual([['ok', 1]]);
  });

  it('lets entries expire after maxAgeMs', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
    const map = remembered<number>({ key: 'test-expiry-v1', max: 10, maxAgeMs: 1000, parse: isNumber });
    map.set('all', 'a', 1);
    vi.setSystemTime(new Date('2026-12-01T00:00:02Z'));
    expect(map.get('all', 'a')).toBeUndefined();
  });

  it('keeps working when storage throws', async () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
    try {
      const map = remembered<number>({ key: 'test-full-v1', max: 10, parse: isNumber });
      map.set('login-a', 'e1', 1);
      await flush();
      expect(spy).toHaveBeenCalled();
      expect(map.get('login-a', 'e1')).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});

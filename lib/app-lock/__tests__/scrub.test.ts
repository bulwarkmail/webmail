/**
 * The scrub at a lock and the restore at an unlock: what waits for the X-Wing code and what never
 * does, and what a restore leaves alone.
 */

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { importLockKey } from '../crypto';
import { APP_LOCK_HOLDER, writeAppLockFile } from '../state';
import { installFakeLocks } from './fake-locks';

// PBKDF2 at the app's 600,000 rounds takes seconds per PIN; vault.test.ts checks that count.
vi.mock('../crypto', async (original) => ({ ...(await original<typeof import('../crypto')>()), PBKDF2_ITERATIONS: 1_000 }));

const PIN = 'correct-pin';

type Modules = {
  scrub: typeof import('../scrub');
  vault: typeof import('../vault');
  code: typeof import('../sealing-code');
};

/** A fresh page whose sealing chunk answers when the test says so (or never). */
async function page(): Promise<Modules & { events: string[]; arrive: () => Promise<void> }> {
  const events: string[] = [];
  let resolve: (module: unknown) => void = () => {};
  vi.resetModules();
  vi.doMock('@/lib/pqc/seal', () => new Promise((r) => {
    events.push('code requested');
    resolve = r as (module: unknown) => void;
  }));
  const modules = { scrub: await import('../scrub'), vault: await import('../vault'), code: await import('../sealing-code') };
  return {
    ...modules,
    events,
    arrive: async () => {
      // The import asks for the chunk a few ticks after it starts.
      await vi.waitFor(() => expect(events).toContain('code requested'));
      resolve(await vi.importActual('@/lib/pqc/seal'));
      await modules.code.whenSealingLoaded();
    },
  };
}

async function rows(): Promise<{ p256: number; xwing: number }> {
  const count = (name: string, store: string) => new Promise<number>((resolve) => {
    const opened = indexedDB.open(name);
    opened.onupgradeneeded = () => opened.result.createObjectStore(store, { keyPath: 'id', autoIncrement: true });
    opened.onsuccess = () => {
      const request = opened.result.transaction(store, 'readonly').objectStore(store).count();
      request.onsuccess = () => {
        opened.result.close();
        resolve(request.result);
      };
    };
  });
  return { p256: await count('bulwark-app-lock', 'sealed'), xwing: await count('bulwark-app-lock-xwing', 'rows') };
}

let raw: Uint8Array;

beforeEach(async () => {
  vi.resetModules();
  const vault = await import('../vault');
  await vault.deleteVault();
  const code = await import('../sealing-code');
  await code.preloadSealing();
  raw = await vault.createVault(PIN);
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('contact-storage', '{"people":["Ada"]}');
  localStorage.setItem('email-snapshot', 'subjects');
  writeAppLockFile({ on: true, locked: true });
});

afterEach(() => {
  vi.doUnmock('@/lib/pqc/seal');
  vi.resetModules();
  localStorage.clear();
});

describe('the lock at a start', () => {
  it('waits for the code when it comes within the wait, and seals with X-Wing', async () => {
    const start = await page();
    void start.code.preloadSealing();
    const scrubbed = start.scrub.scrubBrowserStorage({ waitForCodeMs: 5_000 });
    await Promise.resolve();
    // What needs no sealing is gone before any wait.
    expect(localStorage.getItem('email-snapshot')).toBeNull();
    await start.arrive();
    start.events.push('code arrived');
    await scrubbed;
    start.events.push('scrubbed');
    expect(start.events).toEqual(['code requested', 'code arrived', 'scrubbed']);
    expect(localStorage.getItem('contact-storage')).toBeNull();
    expect(await rows()).toEqual({ p256: 0, xwing: 1 });
    expect(await start.vault.classicalSealNoticeDue()).toBe(false);
  });

  it('seals with P-256 once the wait is over, and the unlock is told the code didn\'t load', async () => {
    const start = await page();
    void start.code.preloadSealing();
    await start.scrub.scrubBrowserStorage({ waitForCodeMs: 50 });
    expect(localStorage.getItem('contact-storage')).toBeNull();
    expect(await rows()).toEqual({ p256: 1, xwing: 0 });
    expect(await start.vault.classicalSealNoticeDue()).toBe(true);
  });

  it('seals nothing when the app was unlocked during the wait: the values belong to the open app', async () => {
    sessionStorage.setItem('bulwark-rescued-drafts', JSON.stringify([{ subject: 'rescued' }]));
    const start = await page();
    void start.code.preloadSealing();
    const scrubbed = start.scrub.scrubBrowserStorage({ waitForCodeMs: 5_000 });
    writeAppLockFile({ on: true, locked: false });
    await start.arrive();
    await scrubbed;
    expect(localStorage.getItem('contact-storage')).toBe('{"people":["Ada"]}');
    expect(sessionStorage.getItem('bulwark-rescued-drafts')).toContain('rescued');
    expect(await rows()).toEqual({ p256: 0, xwing: 0 });
  });
});

describe('the lock at a start, with another tab restored at the same start', () => {
  it('leaves alone what the other tab put back once it unlocked', async () => {
    const locks = installFakeLocks();
    try {
      localStorage.setItem('notification-center', '["notices"]');
      const start = await page();
      void start.code.preloadSealing();
      const scrubbed = start.scrub.scrubBrowserStorage({ waitForCodeMs: 5_000 });
      // The other tab unlocked during the wait: it holds the key now, and put the values back.
      locks.holdForever(APP_LOCK_HOLDER);
      await start.arrive();
      await scrubbed;
      expect(localStorage.getItem('contact-storage')).toBe('{"people":["Ada"]}');
      expect(localStorage.getItem('notification-center')).toBe('["notices"]');
      expect(await rows()).toEqual({ p256: 0, xwing: 0 });
    } finally {
      locks.uninstall();
    }
  });
});

describe('a lock that finds the lock switched off meanwhile', () => {
  it('keeps the values: with no vault there is no lock to keep them from', async () => {
    const { scrubBrowserStorage } = await import('../scrub');
    const { deleteVault } = await import('../vault');
    await deleteVault();
    await scrubBrowserStorage();
    expect(localStorage.getItem('contact-storage')).toBe('{"people":["Ada"]}');
    // What needs no sealing still goes.
    expect(localStorage.getItem('email-snapshot')).toBeNull();
  });
});

describe('the lock of a running page', () => {
  it('never waits for the code', async () => {
    const running = await page();
    void running.code.preloadSealing();
    await running.scrub.scrubBrowserStorage();
    running.events.push('scrubbed');
    await running.arrive();
    expect(running.events).toEqual(['code requested', 'scrubbed']);
    expect(await rows()).toEqual({ p256: 1, xwing: 0 });
  });
});

describe('the restore at an unlock', () => {
  it('writes nothing and leaves the rows when the app locked again meanwhile', async () => {
    const { scrubBrowserStorage, restoreSealedStorage } = await import('../scrub');
    await scrubBrowserStorage();
    await restoreSealedStorage(await importLockKey(raw), () => false);
    expect(localStorage.getItem('contact-storage')).toBeNull();
    expect(await rows()).toEqual({ p256: 0, xwing: 1 });
  });

  it('a late one leaves alone what the open app wrote since, and puts back the rest', async () => {
    localStorage.setItem('notification-center', '["sealed at the lock"]');
    const { scrubBrowserStorage, restoreSealedStorage } = await import('../scrub');
    await scrubBrowserStorage();
    localStorage.setItem('notification-center', '["written after the unlock"]');
    await restoreSealedStorage(await importLockKey(raw), () => true, { late: true });
    expect(localStorage.getItem('notification-center')).toBe('["written after the unlock"]');
    expect(localStorage.getItem('contact-storage')).toBe('{"people":["Ada"]}');
    expect(await rows()).toEqual({ p256: 0, xwing: 0 });
  });
});

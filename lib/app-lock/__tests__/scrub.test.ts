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

describe('what else names people, files and mail', () => {
  const OWN = {
    'files-favorites-by-login': '{"a@x":["/Contracts"]}',
    'account-templates': '{"state":{"personal":{"a@x":{"templates":[{"body":"Dear"}]}}}}',
    'template-storage': '{"state":{"templates":[{"body":"Hello"}]}}',
    'calendar-storage': '{"state":{"icalSubscriptions":[{"url":"https://feeds.example/secret"}]}}',
    'plugin:notes:@a%40x:m1': 'call the lawyer',
    'plugin:notes:@a%40x:m2': 'second note',
  };
  const plant = (values: Record<string, string>) => { for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value); };
  const held = () => Object.fromEntries(Object.keys(OWN).map((key) => [key, localStorage.getItem(key)]));
  const none = Object.fromEntries(Object.keys(OWN).map((key) => [key, null]));

  beforeEach(() => plant(OWN));

  it('is out of plain storage while locked, and all back at the unlock', async () => {
    plant({ 'files-path-stack': '["Contracts"]', 'search-history-storage': 'searches', 'bulwark-files-activity': 'moved files', 'plugin-avatars:a@x': 'senders', 'settings-storage': 'settings' });
    sessionStorage.setItem('bulwark:pending-event-draft', 'the message');
    const { scrubBrowserStorage, restoreSealedStorage } = await import('../scrub');
    await scrubBrowserStorage();
    expect(Object.keys(localStorage).filter((key) => !key.startsWith('bulwark-app-lock') && !key.includes('app-lock'))).toEqual(['settings-storage']);
    expect(sessionStorage.length).toBe(0);
    await restoreSealedStorage(await importLockKey(raw));
    expect(held()).toEqual(OWN);
    expect(localStorage.getItem('search-history-storage')).toBe('searches');
    expect(localStorage.getItem('bulwark-files-activity')).toBe('moved files');
    // Asked for again by the plugins, and the draft was for the calendar page a moment later.
    expect(localStorage.getItem('plugin-avatars:a@x')).toBeNull();
    expect(sessionStorage.getItem('bulwark:pending-event-draft')).toBeNull();
  });

  it('the user\'s own work isn\'t replaced by what a locked page wrote before it had it back', async () => {
    const { scrubBrowserStorage, restoreSealedStorage } = await import('../scrub');
    await scrubBrowserStorage();
    // A store that found nothing writes its empty start.
    plant({ 'calendar-storage': '{"state":{"icalSubscriptions":[]}}', 'plugin:notes:@a%40x:m1': '' });
    await scrubBrowserStorage();
    expect(held()).toEqual(none);
    await restoreSealedStorage(await importLockKey(raw));
    expect(held()).toEqual(OWN);
  });

  it('nor by what the app wrote before a late restore', async () => {
    const { scrubBrowserStorage, restoreSealedStorage } = await import('../scrub');
    await scrubBrowserStorage();
    plant({ 'template-storage': '{"state":{"templates":[]}}' });
    await restoreSealedStorage(await importLockKey(raw), () => true, { late: true });
    expect(held()).toEqual(OWN);
  });

  it('what a session wrote that started without the sealed rows is kept beside them, over any number of locks', async () => {
    const { scrubBrowserStorage, restoreSealedStorage } = await import('../scrub');
    await scrubBrowserStorage();
    for (const day of ['one', 'two']) {
      plant({
        'calendar-storage': JSON.stringify({ state: { icalSubscriptions: [{ url: `https://feeds.example/${day}` }] } }),
        'files-favorites-by-login': JSON.stringify({ 'a@x': [`/${day}`] }),
        [`plugin:notes:@a%40x:${day}`]: `note of day ${day}`,
      });
      await scrubBrowserStorage();
      expect(localStorage.getItem(`plugin:notes:@a%40x:${day}`)).toBeNull();
    }
    await restoreSealedStorage(await importLockKey(raw));
    expect(JSON.parse(localStorage.getItem('calendar-storage')!).state.icalSubscriptions.map((sub: { url: string }) => sub.url))
      .toEqual(['https://feeds.example/two', 'https://feeds.example/one', 'https://feeds.example/secret']);
    expect(JSON.parse(localStorage.getItem('files-favorites-by-login')!)).toEqual({ 'a@x': ['/two', '/one', '/Contracts'] });
    expect([localStorage.getItem('plugin:notes:@a%40x:one'), localStorage.getItem('plugin:notes:@a%40x:two')]).toEqual(['note of day one', 'note of day two']);
    expect(localStorage.getItem('plugin:notes:@a%40x:m1')).toBe('call the lawyer');
    expect(localStorage.getItem('template-storage')).toBe(OWN['template-storage']);
  });

  it('a late restore joins the rows with what the open app wrote since', async () => {
    const { scrubBrowserStorage, restoreSealedStorage } = await import('../scrub');
    await scrubBrowserStorage();
    plant({ 'template-storage': '{"state":{"templates":[{"body":"New"}]}}', 'plugin:notes:@a%40x:m1': 'call the notary' });
    await restoreSealedStorage(await importLockKey(raw), () => true, { late: true });
    expect(JSON.parse(localStorage.getItem('template-storage')!).state.templates).toEqual([{ body: 'New' }, { body: 'Hello' }]);
    expect(localStorage.getItem('plugin:notes:@a%40x:m1')).toBe('call the notary');
    expect(localStorage.getItem('plugin:notes:@a%40x:m2')).toBe('second note');
  });

  it('the user\'s own work stays when it can\'t be sealed: it may be in no other place', async () => {
    const vault = await import('../vault');
    const seal = vi.spyOn(vault, 'sealLocal').mockRejectedValue(new Error('the database is full'));
    const { scrubBrowserStorage } = await import('../scrub');
    await scrubBrowserStorage();
    expect(held()).toEqual(OWN);
    expect(localStorage.getItem('contact-storage')).toBeNull();
    seal.mockRestore();
  });

  it('a store that loaded while locked reads its values again', async () => {
    const { scrubBrowserStorage, restoreSealedStorage, reloadSealedStores } = await import('../scrub');
    plant({ 'search-history-storage': JSON.stringify({ state: { recentSearches: ['divorce lawyer'] }, version: 0 }) });
    await scrubBrowserStorage();
    const { useSearchHistoryStore } = await import('@/stores/search-history-store');
    expect(useSearchHistoryStore.getState().recentSearches).toEqual([]);
    await restoreSealedStorage(await importLockKey(raw));
    await reloadSealedStores();
    expect(useSearchHistoryStore.getState().recentSearches).toEqual(['divorce lawyer']);
  });
});

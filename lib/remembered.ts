/**
 * Small maps kept in browser storage between visits, so the first render can
 * draw what the last visit learned from the server (which accounts are team
 * mailboxes, which emails have attachments, how tall a body was) instead of
 * an empty space that the answer fills later.
 *
 * What is kept here only decides what is drawn before the server answers.
 * The answer always replaces it, and nothing here may grant access.
 *
 * Each map lives under one key whose name carries the format version, holds
 * at most `max` entries (the oldest go first), and splits its entries by a
 * scope, the login or account they belong to, so one login's memory never
 * shows for another. Reads and writes never throw: blocked, full or corrupt
 * storage reads as empty and keeps the values for this visit only. Every map
 * is emptied when everyone signs out.
 */

import { onFullSignOut } from '@/lib/sign-out-cleanup';

export interface RememberedOptions<V> {
  /** The storage key, with the format version in it (`bulwark-...-v1`). */
  key: string;
  /** Most entries kept, over all scopes; the oldest are dropped first. */
  max: number;
  /** Entries older than this (ms) read as absent. Left out: kept until pushed out. */
  maxAgeMs?: number;
  /** The stored value when it is usable, else undefined (the entry is skipped). */
  parse: (raw: unknown) => V | undefined;
  /** Keep it in sessionStorage (this tab) instead of localStorage. */
  session?: boolean;
}

export interface Remembered<V> {
  get(scope: string, id: string): V | undefined;
  /** Stores the value; the same value again only renews an entry that is half way to its expiry. */
  set(scope: string, id: string, value: V): void;
  delete(scope: string, id: string): void;
  /** The entries of one scope, oldest first. */
  entries(scope: string): Array<[string, V]>;
  /** Drops every entry, here and in storage. */
  clear(): void;
  /** Forgets what was read, so the next access reads storage again (another tab's writes, tests). */
  reload(): void;
}

interface Entry<V> {
  value: V;
  at: number;
}

const SEPARATOR = '\u0000';
const all = new Set<Remembered<unknown>>();

export function remembered<V>(options: RememberedOptions<V>): Remembered<V> {
  let cache: Map<string, Entry<V>> | null = null;
  let flushQueued = false;

  const storage = (): Storage | null => {
    try {
      if (typeof window === 'undefined') return null;
      return options.session ? window.sessionStorage : window.localStorage;
    } catch {
      return null;
    }
  };

  const expired = (entry: Entry<V>, now: number) =>
    options.maxAgeMs !== undefined && now - entry.at > options.maxAgeMs;

  const load = (): Map<string, Entry<V>> => {
    if (cache) return cache;
    const map = new Map<string, Entry<V>>();
    cache = map;
    try {
      const raw = storage()?.getItem(options.key);
      const list: unknown = raw ? JSON.parse(raw) : null;
      if (!Array.isArray(list)) return map;
      const now = Date.now();
      for (const item of list.slice(-options.max)) {
        if (!Array.isArray(item) || item.length !== 4) continue;
        const [scope, id, value, at] = item as unknown[];
        if (typeof scope !== 'string' || typeof id !== 'string' || typeof at !== 'number' || !Number.isFinite(at)) continue;
        const parsed = options.parse(value);
        if (parsed === undefined) continue;
        const entry = { value: parsed, at };
        if (!expired(entry, now)) map.set(scope + SEPARATOR + id, entry);
      }
    } catch {
      // Corrupt or blocked: start empty.
    }
    return map;
  };

  const flush = () => {
    flushQueued = false;
    const target = storage();
    if (!target || !cache) return;
    try {
      if (cache.size === 0) {
        target.removeItem(options.key);
        return;
      }
      const list: unknown[] = [];
      for (const [key, entry] of cache) {
        const cut = key.indexOf(SEPARATOR);
        list.push([key.slice(0, cut), key.slice(cut + 1), entry.value, entry.at]);
      }
      target.setItem(options.key, JSON.stringify(list));
    } catch {
      // Full or blocked: the values stay for this visit.
    }
  };

  // Many answers arrive in one go (a batch of emails): one write for all of them.
  const queueFlush = () => {
    if (flushQueued) return;
    flushQueued = true;
    queueMicrotask(flush);
  };

  const map: Remembered<V> = {
    get(scope, id) {
      const entries = load();
      const key = scope + SEPARATOR + id;
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (expired(entry, Date.now())) {
        entries.delete(key);
        queueFlush();
        return undefined;
      }
      return entry.value;
    },
    set(scope, id, value) {
      const entries = load();
      const key = scope + SEPARATOR + id;
      const now = Date.now();
      const existing = entries.get(key);
      if (existing && !expired(existing, now) && sameValue(existing.value, value)
        && (options.maxAgeMs === undefined || now - existing.at < options.maxAgeMs / 2)) return;
      entries.delete(key);
      entries.set(key, { value, at: now });
      while (entries.size > options.max) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      queueFlush();
    },
    delete(scope, id) {
      if (load().delete(scope + SEPARATOR + id)) queueFlush();
    },
    entries(scope) {
      const prefix = scope + SEPARATOR;
      const now = Date.now();
      const out: Array<[string, V]> = [];
      for (const [key, entry] of load()) {
        if (key.startsWith(prefix) && !expired(entry, now)) out.push([key.slice(prefix.length), entry.value]);
      }
      return out;
    },
    clear() {
      cache = new Map();
      flushQueued = false;
      try {
        storage()?.removeItem(options.key);
      } catch {
        // Blocked: nothing was stored either.
      }
    },
    reload() {
      cache = null;
    },
  };
  all.add(map as Remembered<unknown>);
  return map;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

// Nothing the accounts produced stays for the next person at this computer.
onFullSignOut(() => {
  for (const map of all) map.clear();
});

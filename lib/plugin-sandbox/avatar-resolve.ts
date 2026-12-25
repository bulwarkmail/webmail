// The sender pictures plugins resolve (onAvatarResolve: Gravatar,
// Libravatar). Every avatar in the app reads them from here:
//
// - asked once per address while an avatar for it is on screen, never per
//   render, and never holding up the row (the initials show until an answer
//   comes);
// - remembered per account in this browser, at most MAX_ENTRIES addresses
//   for a week (an address without a picture for a day), so the next page
//   load draws the picture with the row, before the plugins have started;
// - asked again after a few minutes when a plugin failed or took too long,
//   which says nothing about the picture: only this page remembers that;
// - asked again when the plugins that resolve avatars change (one starts,
//   stops, is updated) or one of them gets new settings. Until the new
//   answer comes the old picture stays, so nothing flashes to initials and
//   back.
//
// A remembered picture is drawn only while every plugin that gave it is
// still installed and on, in the same version and with the same settings,
// as the list the plugin store keeps in this browser says; never before that
// list is read. Removing the plugin removes what it gave (host-keys.ts).
//
// Deliberately free of store imports: the plugin list comes from
// known-plugins.ts, the hook from whoever calls setAvatarAsker.

import { knownPlugins, knownPluginsRead, subscribeKnownPlugins } from './known-plugins';
import { AVATARS_PREFIX } from './host-keys';
import { onForgetPluginAccount } from './storage-scope';
import { setBounded } from '@/lib/bounded-map';
import { comparableAddress } from '@/lib/rfc5322-mailbox';
import { createListeners } from '../listeners';
import { removeKeys } from '@/lib/browser-storage';

/** Addresses remembered per account. */
export const MAX_ENTRIES = 500;
/** How long a picture is kept before it is asked for again (it still shows meanwhile). */
export const PICTURE_TTL_MS = 7 * 24 * 60 * 60_000;
/** How long "no picture" is kept. */
export const NONE_TTL_MS = 24 * 60 * 60_000;
/** How long an address isn't asked for again after a lookup that failed. */
export const FAILED_TTL_MS = 5 * 60_000;
/** Writes to storage wait this long, so a list of answers is one write. */
const WRITE_DELAY_MS = 2000;
/** After the plugins change, asks wait this long for the rest of them to start. */
const SETTLE_MS = 300;
/** ...but no longer than this. */
const SETTLE_MAX_MS = 15_000;

interface Entry {
  url: string | null;
  at: number;
}

interface AccountRecord {
  /** The plugins that gave the entries, with version and settings: see signatureOf. */
  sig: string;
  /** The plugin ids in `sig`. */
  resolvers: string[];
  entries: Map<string, Entry>;
  /** Asked again (the plugins changed) or past its time. */
  stale: Set<string>;
}

/** Answers with the picture's address, or nothing when there is none; rejects when that can't be told. */
type Asker = (email: string, name: string | undefined) => Promise<unknown>;

const records = new Map<string, AccountRecord | null>();
const watched = new Map<string, { account: string; email: string; name?: string; count: number }>();
const inflight = new Set<string>();
/** The lookups that failed, by keyOf: when, and with which plugins (signatureOf). */
const failures = new Map<string, { sig: string; at: number }>();
const listeners = createListeners();
let asker: Asker | null = null;
let handlerIds: string[] = [];
let settleTimer: ReturnType<typeof setTimeout> | null = null;
let settleSince = 0;
const writeTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Bumped when an account's pictures are forgotten: an answer asked for before then is dropped. */
const epochs = new Map<string, number>();
let forgottenAll = 0;

export const subscribeAvatars = listeners.subscribe;

/** The function that runs the hook (hooks/use-plugin-avatar.ts sets it). */
export function setAvatarAsker(fn: Asker | null): void {
  asker = fn;
}

function hashOf(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** The resolving plugins as they are now: id, version and a hash of their settings. */
function signatureOf(ids: readonly string[]): string | null {
  const plugins = knownPlugins();
  const parts: string[] = [];
  for (const id of [...ids].sort()) {
    const p = plugins.find((x) => x.id === id);
    // Not in the list (yet): it counts as a plugin of its own, unlike any remembered one.
    if (!p) { parts.push(`${id}@?`); continue; }
    if (!p.enabled || p.status === 'error' || p.status === 'disabled') return null;
    parts.push(`${id}@${p.version}#${hashOf(JSON.stringify(p.settings ?? {}))}`);
  }
  return parts.join(',');
}

/**
 * The resolving plugins' presence: id and version of each, or null when one
 * is missing from the list or turned off. A plugin that is on but stopped for
 * a moment (restarting with new settings, or a start that failed) is present:
 * its pictures stay until it answers again.
 */
function presenceOf(ids: readonly string[]): string | null {
  const plugins = knownPlugins();
  const parts: string[] = [];
  for (const id of [...ids].sort()) {
    const p = plugins.find((x) => x.id === id);
    if (!p || !p.enabled) return null;
    parts.push(`${id}@${p.version}`);
  }
  return parts.join(',');
}

/** A signature without its settings hashes (see signatureOf), to compare with presenceOf. */
function presenceIn(sig: string): string {
  return sig.split(',').map((part) => part.replace(/#[^,]*$/, '')).join(',');
}

function keyOf(account: string, email: string): string {
  return `${account}\u0000${email}`;
}

/** A picture kept across page loads: a web address (a blob: link dies with the page, a data: image is too big). */
function keepable(url: unknown): url is string {
  return typeof url === 'string' && url.length <= 2048 && /^https?:\/\//i.test(url);
}

function load(account: string): AccountRecord | null {
  if (records.has(account)) return records.get(account) ?? null;
  let rec: AccountRecord | null = null;
  try {
    const raw = localStorage.getItem(AVATARS_PREFIX + account);
    if (raw) {
      const parsed = JSON.parse(raw) as { sig?: unknown; resolvers?: unknown; entries?: unknown };
      if (typeof parsed.sig === 'string' && Array.isArray(parsed.resolvers) && parsed.entries && typeof parsed.entries === 'object') {
        const entries = new Map<string, Entry>();
        for (const [email, value] of Object.entries(parsed.entries as Record<string, unknown>)) {
          if (!Array.isArray(value) || typeof value[1] !== 'number') continue;
          if (value[0] !== null && !keepable(value[0])) continue;
          entries.set(email, { url: value[0] as string | null, at: value[1] });
          if (entries.size >= MAX_ENTRIES) break;
        }
        rec = { sig: parsed.sig, resolvers: parsed.resolvers.filter((x): x is string => typeof x === 'string'), entries, stale: new Set() };
      }
    }
  } catch {
    rec = null;
  }
  // Plugins turned off, removed or updated since. Before the plugin list is
  // read this can't be told: the record waits (pluginAvatarFor).
  if (rec && knownPluginsRead() && !stillGood(rec)) rec = null;
  records.set(account, rec);
  return rec;
}

/**
 * Whether a remembered record may still be drawn: its plugins are installed,
 * on, and in the version that gave it, as the list this browser keeps says.
 * With no plugin in that list, none is. Settings that changed don't take the
 * pictures away: they are asked for again (recheck, load).
 */
function valid(rec: AccountRecord): boolean {
  const present = presenceOf(rec.resolvers);
  return present !== null && present === presenceIn(rec.sig);
}

/**
 * Checks a record against the plugins as they are now: false when it may not
 * be drawn any more (valid). Given by plugins set up differently, or by others
 * than those that answer now, its pictures show and are asked for again.
 */
function stillGood(rec: AccountRecord): boolean {
  const sigNow = handlerIds.length > 0 ? signatureOf(handlerIds) : null;
  if (sigNow !== null && rec.sig === sigNow) return true;
  if (!valid(rec)) return false;
  if ((sigNow ?? signatureOf(rec.resolvers)) !== rec.sig) for (const email of rec.entries.keys()) rec.stale.add(email);
  return true;
}

function save(account: string): void {
  clearTimeout(writeTimers.get(account));
  writeTimers.set(account, setTimeout(() => {
    writeTimers.delete(account);
    const rec = records.get(account);
    try {
      if (!rec || rec.entries.size === 0) {
        localStorage.removeItem(AVATARS_PREFIX + account);
        return;
      }
      const entries: Record<string, [string | null, number]> = {};
      for (const [email, e] of rec.entries) if (e.url === null || keepable(e.url)) entries[email] = [e.url, e.at];
      localStorage.setItem(AVATARS_PREFIX + account, JSON.stringify({ sig: rec.sig, resolvers: rec.resolvers, entries }));
    } catch {
      // Storage blocked or full: the next page load asks again.
    }
  }, WRITE_DELAY_MS));
}

function drop(account: string): void {
  const rec = records.get(account);
  if (!rec) return;
  records.set(account, null);
  save(account);
}

/**
 * The picture a plugin gave for this address, as remembered, or null. Read
 * on every render of an avatar, so it only looks things up.
 */
export function pluginAvatarFor(account: string, email: string | undefined): string | null {
  // Not before the plugin store has read its list: a picture of a plugin
  // turned off or removed since would load from its service first.
  if (!email || !knownPluginsRead()) return null;
  const rec = load(account);
  if (!rec) return null;
  return rec.entries.get(comparableAddress(email))?.url ?? null;
}

function due(rec: AccountRecord | null, email: string, now: number): boolean {
  if (!rec || rec.stale.has(email)) return true;
  const e = rec.entries.get(email);
  if (!e) return true;
  return now - e.at > (e.url ? PICTURE_TTL_MS : NONE_TTL_MS);
}

function ask(account: string, email: string, name: string | undefined): void {
  const key = keyOf(account, email);
  if (!asker || handlerIds.length === 0 || inflight.has(key)) return;
  if (!due(load(account), email, Date.now())) return;
  const sig = signatureOf(handlerIds);
  if (sig === null) return;
  const failure = failures.get(key);
  if (failure && failure.sig === sig && Date.now() - failure.at < FAILED_TTL_MS) return;
  inflight.add(key);
  const resolvers = [...handlerIds];
  const epoch = `${forgottenAll}:${epochs.get(account) ?? 0}`;
  asker(email, name).then(
    (answer) => (typeof answer === 'string' && answer ? answer : null),
    () => undefined,
  ).then((url) => {
    inflight.delete(key);
    // The account signed out meanwhile: nothing of it is written again.
    if (`${forgottenAll}:${epochs.get(account) ?? 0}` !== epoch) return;
    // The plugins changed meanwhile: a new ask follows.
    if (signatureOf(resolvers) !== sig) return;
    // What is remembered stays as it is.
    if (url === undefined) {
      setBounded(failures, key, { sig, at: Date.now() }, MAX_ENTRIES);
      return;
    }
    failures.delete(key);
    let rec = load(account);
    if (!rec || rec.sig !== sig) {
      rec = { sig, resolvers, entries: rec?.entries ?? new Map(), stale: rec?.stale ?? new Set() };
      records.set(account, rec);
    }
    const before = rec.entries.get(email)?.url ?? null;
    setBounded(rec.entries, email, { url, at: Date.now() }, MAX_ENTRIES);
    rec.stale.delete(email);
    save(account);
    if (url !== before) listeners.notify();
  });
}

/**
 * An avatar for this address is on screen: ask for it when nothing fresh is
 * remembered. Returns the call that says it is gone.
 */
export function watchAvatar(account: string, email: string, name?: string): () => void {
  const address = comparableAddress(email);
  const key = keyOf(account, address);
  const w = watched.get(key);
  if (w) w.count += 1;
  else watched.set(key, { account, email: address, name, count: 1 });
  if (!settleTimer) ask(account, address, name);
  return () => {
    const cur = watched.get(key);
    if (!cur) return;
    cur.count -= 1;
    if (cur.count <= 0) watched.delete(key);
  };
}

/** Plugins still starting: asks wait for them, so an answer isn't made of half the plugins. */
function pluginsStarting(): boolean {
  return knownPlugins().some((p) => p.enabled && p.status === 'enabled');
}

function settle(): void {
  if (settleTimer) clearTimeout(settleTimer);
  if (!settleSince) settleSince = Date.now();
  settleTimer = setTimeout(() => {
    settleTimer = null;
    if (pluginsStarting() && Date.now() - settleSince < SETTLE_MAX_MS) {
      settle();
      return;
    }
    settleSince = 0;
    for (const { account, email, name } of watched.values()) ask(account, email, name);
  }, SETTLE_MS);
}

/**
 * Check every record against the plugins as they are now. One whose plugins
 * aren't all installed, on and in the same version any more goes, its pictures
 * with it, also while others answer. A restart, which stops the plugin and its
 * handler for a moment, keeps them (stillGood).
 */
function recheck(): void {
  let changed = false;
  if (knownPluginsRead()) {
    for (const [account, rec] of records) {
      if (!rec || stillGood(rec)) continue;
      drop(account);
      changed = true;
    }
  }
  if (changed) listeners.notify();
  if (handlerIds.length > 0 && signatureOf(handlerIds) !== null) settle();
}

/** The onAvatarResolve handlers changed (plugin-hooks.ts). */
export function avatarHandlersChanged(ids: readonly string[]): void {
  handlerIds = [...ids];
  recheck();
}

let lastKnown: unknown = null;
let wasRead = false;
subscribeKnownPlugins(() => {
  const now = knownPlugins();
  const firstRead = !wasRead && knownPluginsRead();
  wasRead = knownPluginsRead();
  if (now === lastKnown && !firstRead) return;
  lastKnown = now;
  recheck();
  // Avatars drawn before held back their remembered pictures.
  if (firstRead) listeners.notify();
});

/**
 * Forget the pictures of `account` (null: every account) in memory and in
 * storage, with a write still waiting: the addresses are the account's
 * correspondents. At sign-out and at a device wipe (storage-scope.ts).
 */
export function forgetAvatars(account: string | null): void {
  if (account === null) forgottenAll += 1;
  const accounts = account === null ? new Set([...records.keys(), ...writeTimers.keys()]) : new Set([account]);
  for (const a of accounts) {
    clearTimeout(writeTimers.get(a));
    writeTimers.delete(a);
    records.delete(a);
    epochs.set(a, (epochs.get(a) ?? 0) + 1);
  }
  for (const keys of [inflight, failures]) {
    for (const key of [...keys.keys()]) if (account === null || key.startsWith(`${account}\u0000`)) keys.delete(key);
  }
  removeKeys((key) => (account === null ? key.startsWith(AVATARS_PREFIX) : key === AVATARS_PREFIX + account));
  listeners.notify();
}

onForgetPluginAccount(forgetAvatars);

/** Test helper. */
export function resetAvatarResolve(): void {
  records.clear();
  watched.clear();
  inflight.clear();
  failures.clear();
  handlerIds = [];
  if (settleTimer) clearTimeout(settleTimer);
  settleTimer = null;
  settleSince = 0;
  for (const t of writeTimers.values()) clearTimeout(t);
  writeTimers.clear();
}

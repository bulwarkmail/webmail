/**
 * The user's own work in browser storage while the app is locked: cut into one sealed row per
 * account, and put together again at the unlock.
 *
 * A session can start without what a lock sealed (its restore failed, or waits for code that has
 * to load). What it writes is sealed beside the older rows then, and joined with them, so neither
 * is given up for the other.
 */

import { FAVORITES_BY_LOGIN_KEY, RECENT_BY_LOGIN_KEY } from '@/lib/files-login-lists';
import { OWN_TAGS_KEY, joinOwnTags } from '@/lib/own-tags-storage';

const TEMPLATES_KEY = 'account-templates';
/**
 * File names and folders, the templates' texts, the names of tags, calendar subscriptions (their addresses are often
 * secret). They may be in no other place.
 */
const OWN_KEYS = [
  FAVORITES_BY_LOGIN_KEY, RECENT_BY_LOGIN_KEY, 'files-favorites', 'files-recent-files',
  TEMPLATES_KEY, OWN_TAGS_KEY, 'template-storage', 'calendar-storage',
];
/** What plugins store (notes on messages, for one): many small values, sealed as one per account. */
const PLUGIN_VALUES_PREFIX = 'plugin:';
/** `plugin:<id>:@<account>:<key>`, or the host's own `plugin:<id>:!<name>:@<account>:` (lib/plugin-sandbox/storage-scope.ts). */
const PLUGIN_ACCOUNT = /^plugin:[^:]*:(?:![^:]*:)?@([^:]*):/;

const ROW_PREFIX = 'own-work:';

/** Storage keys with their values, of one account, or (`owner` null) of nobody in particular. */
interface OwnPart {
  owner: string | null;
  values: Record<string, string>;
}

const isPluginValue = (key: string) => key.startsWith(PLUGIN_VALUES_PREFIX);

export const isOwnWork = (key: string) => OWN_KEYS.includes(key) || isPluginValue(key);

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const isMap = (value: Json | undefined): value is { [key: string]: Json } => !!value && typeof value === 'object' && !Array.isArray(value);

function parsed(value: string): Json | undefined {
  try {
    return JSON.parse(value) as Json;
  } catch {
    return undefined;
  }
}

/** The value cut by account, as far as it names them. */
function partsOf(key: string, value: string): OwnPart[] {
  const whole = (owner: string | null): OwnPart[] => [{ owner, values: { [key]: value } }];
  const part = (owner: string | null, json: Json): OwnPart => ({ owner, values: { [key]: JSON.stringify(json) } });
  if (isPluginValue(key)) {
    const account = PLUGIN_ACCOUNT.exec(key)?.[1];
    try {
      return whole(account === undefined ? null : decodeURIComponent(account));
    } catch {
      return whole(null);
    }
  }
  const json = parsed(value);
  if (key === FAVORITES_BY_LOGIN_KEY || key === RECENT_BY_LOGIN_KEY || key === OWN_TAGS_KEY) {
    return isMap(json) ? Object.entries(json).map(([login, list]) => part(login, { [login]: list })) : whole(null);
  }
  if (key === TEMPLATES_KEY && isMap(json) && isMap(json.state) && isMap(json.state.personal)) {
    const { personal, ...rest } = json.state;
    return [
      ...Object.entries(personal as { [key: string]: Json }).map(([account, own]) => part(account, { ...json, state: { personal: { [account]: own } } })),
      part(null, { ...json, state: { ...rest, personal: {} } }),
    ];
  }
  return whole(null);
}

/** Nothing the user could miss: an empty note, a store as it is before anything is in it. */
function saysNothing(value: Json | undefined, store: boolean): boolean {
  if (value === null || value === undefined || value === '') return true;
  if (value === false) return store;
  return typeof value === 'object' && Object.values(value).every((entry) => saysNothing(entry as Json, store));
}

function isBlank(key: string, value: string): boolean {
  const json = parsed(value);
  if (json === undefined) return value.trim() === '';
  const store = !isPluginValue(key);
  return saysNothing(store && isMap(json) && isMap(json.state) ? json.state : json, store);
}

const idOf = (value: Json) => (isMap(value) && (typeof value.id === 'string' || typeof value.id === 'number') ? value.id : null);

/** `newer` wins where both say something, and keeps what only `older` has. `store`: the app's own data, where a list is a set. */
function joined(older: Json, newer: Json, store: boolean): Json {
  if (saysNothing(newer, store)) return older;
  if (saysNothing(older, store)) return newer;
  if (Array.isArray(older) && Array.isArray(newer)) {
    const byId = [...older, ...newer].every((entry) => idOf(entry) !== null);
    // A plugin's list can mean anything by its order.
    if (!byId && !store) return newer;
    const name = (entry: Json) => JSON.stringify(byId ? idOf(entry) : entry);
    const had = new Set(newer.map(name));
    return [...newer, ...older.filter((entry) => !had.has(name(entry)))];
  }
  if (isMap(older) && isMap(newer)) {
    const all = new Map(Object.entries(older));
    for (const [key, value] of Object.entries(newer)) all.set(key, all.has(key) ? joined(all.get(key)!, value, store) : value);
    return Object.fromEntries(all);
  }
  return newer;
}

/** Two values of one storage key, the later written second. */
export function joinOwnWork(key: string, older: string, newer: string): string {
  if (older === newer || isBlank(key, newer)) return older;
  if (isBlank(key, older)) return newer;
  const [before, after] = [parsed(older), parsed(newer)];
  if (before === undefined || after === undefined) return newer;
  // Joined entry by entry, a deleted tag would come back.
  if (key === OWN_TAGS_KEY) return joinOwnTags(older, newer);
  const both = joined(before, after, !isPluginValue(key));
  // Read by the older version's rules: a store's migration takes what is newer already as it is.
  if (isMap(both) && isMap(before) && isMap(after) && typeof before.version === 'number' && typeof after.version === 'number') {
    both.version = Math.min(before.version, after.version);
  }
  return JSON.stringify(both);
}

/** What of `storage` is the user's own work, ready to seal: the rows' texts and names (none with nothing to seal), and the storage keys each is from. */
export function ownWorkRows(storage: Storage): Array<{ name: string; text: string; keys: string[] }> {
  const parts = new Map<string, OwnPart & { keys: string[] }>();
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key === null || !isOwnWork(key)) continue;
    for (const { owner, values } of partsOf(key, storage.getItem(key) ?? '')) {
      const id = JSON.stringify([isPluginValue(key) ? PLUGIN_VALUES_PREFIX : key, owner]);
      const row = parts.get(id) ?? { owner, values: {}, keys: [] };
      // A store without anything in it starts the same without its key. A plugin may tell the two apart.
      for (const [name, value] of Object.entries(values)) if (isPluginValue(name) || !isBlank(name, value)) row.values[name] = value;
      row.keys.push(key);
      parts.set(id, row);
    }
  }
  return [...parts.values()].map(({ owner, values, keys }) => ({
    // A name of its own for every row: one sealed later joins the older ones instead of replacing them.
    name: Object.keys(values).length > 0 ? `${ROW_PREFIX}${JSON.stringify([owner, crypto.randomUUID()])}` : '',
    text: JSON.stringify(values),
    keys,
  }));
}

/** The storage values in a sealed row of own work; null for any other row. */
export function ownWorkIn(name: string, text: string): Array<[string, string]> | null {
  return name.startsWith(ROW_PREFIX) ? Object.entries(JSON.parse(text) as Record<string, string>) : null;
}

/** The account a sealed row is of. Null: of nobody in particular, or not told by its name. */
export function ownerOfRow(name: string | undefined): string | null {
  if (!name?.startsWith(ROW_PREFIX)) return null;
  return (JSON.parse(name.slice(ROW_PREFIX.length)) as [string | null, string])[0];
}

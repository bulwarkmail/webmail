import { PUSH_STATE_CACHE, putPushState } from '@/lib/push-preferences';
import { loginFingerprint } from '@/lib/pwa-notify/login-fingerprint';

/**
 * What the service worker needs for a notification's buttons. It has no
 * settings store and no translations, so the page mirrors these into the
 * worker's Cache store, as it does the sound setting (lib/push-preferences.ts).
 * Signing out deletes the store with the rest of the push state.
 */
export interface NotificationActionPrefs {
  archiveEnabled: boolean;
  archiveMode: 'single' | 'year' | 'month';
  /** An enabled plugin may stop or watch these actions: the worker leaves the route alone. */
  pluginsMayVeto: boolean;
  labels: {
    archive: string;
    markRead: string;
    reply: string;
    replyPlaceholder: string;
    /** A team note's mention: "{name}" and "{subject}" are left for the worker to fill in. */
    mentionedYou?: string;
    /** The same without sender and subject. */
    mentionedHidden?: string;
  };
}

const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH ?? '').replace(/\/+$/, '');

/** A reply typed on a notification waits this long for the page it opened. */
const PENDING_REPLY_MAX_AGE_MS = 5 * 60 * 1000;

/** The cache key sw.js reads the prefs from. */
export function notificationActionPrefsKey(origin: string): string {
  return `${origin}${BASE_PATH}/__push-state/actions`;
}

/** The cache key sw.js keeps a reply typed on a notification under. */
export function pendingReplyKey(origin: string): string {
  return `${origin}${BASE_PATH}/__push-state/pending-reply`;
}

/** The cache key sw.js finds the relay registrations under. */
export function relayRegistrationsKey(origin: string): string {
  return `${origin}${BASE_PATH}/__push-state/relay-registrations`;
}

const LEGACY_V1_SUB_PREFIX = 'bulwark.push.subscriptionId.v1.';
const LEGACY_V1_DEV_PREFIX = 'bulwark.push.deviceClientId.v1.';

/**
 * True while any pre-v2 bare-account push registration key remains in
 * localStorage. Falls to true when storage cannot be read so the service
 * worker never assumes per-login isolation on a guess.
 */
export function hasLegacyPushRegistrations(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && (key.startsWith(LEGACY_V1_SUB_PREFIX) || key.startsWith(LEGACY_V1_DEV_PREFIX))) {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

export interface RelayRegistration {
  relay: string;
  subscriptionId: string;
  accountLabel?: string;
  /** True when this record belongs to one login (v2), never shared across servers. */
  perLogin?: boolean;
}

interface RelayRegistrations {
  applicationServerKey?: string;
  /** True while any v1 bare-account registration still lives in this browser; missing counts as true. */
  legacyLeft?: boolean;
  entries: Record<string, RelayRegistration>;
}

async function readStored(cache: Cache, key: string): Promise<RelayRegistrations> {
  const stored = (await (await cache.match(key))?.json()) as RelayRegistrations | undefined;
  return stored?.entries ? stored : { entries: {} };
}

/** Every login's relay registration on this browser, keyed by login id. */
export async function readRelayRegistrations(): Promise<Record<string, RelayRegistration>> {
  try {
    if (typeof caches === 'undefined') return {};
    const cache = await caches.open(PUSH_STATE_CACHE);
    return (await readStored(cache, relayRegistrationsKey(window.location.origin))).entries;
  } catch {
    return {};
  }
}

/**
 * Lets the worker re-register a new browser endpoint with the relay when no tab
 * is open (pushsubscriptionchange). None of this is secret to the browser that
 * subscribed, and it opens nothing but the relay record.
 */
export async function keepRelayRegistration(loginKey: string, entry: RelayRegistration, applicationServerKey: string): Promise<void> {
  try {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(PUSH_STATE_CACHE);
    const key = relayRegistrationsKey(window.location.origin);
    const stored = await readStored(cache, key);
    stored.entries[loginKey] = { ...entry, perLogin: true };
    stored.applicationServerKey = applicationServerKey;
    stored.legacyLeft = hasLegacyPushRegistrations();
    delete (stored as { perLogin?: unknown }).perLogin;
    await cache.put(key, new Response(JSON.stringify(stored), { headers: { 'Content-Type': 'application/json' } }));
  } catch {
    // A new endpoint then waits for the page's re-sync.
  }
}

export async function clearRelayRegistrations(): Promise<void> {
  try {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(PUSH_STATE_CACHE);
    await cache.delete(relayRegistrationsKey(window.location.origin));
  } catch {
    // Signing out deletes the store anyway.
  }
}

export async function forgetRelayRegistration(loginKey: string): Promise<void> {
  try {
    if (typeof caches === 'undefined' || !(await caches.has(PUSH_STATE_CACHE))) return;
    const cache = await caches.open(PUSH_STATE_CACHE);
    const key = relayRegistrationsKey(window.location.origin);
    const res = await cache.match(key);
    if (!res) return;
    const parsed = (await res.json().catch(() => null)) as RelayRegistrations | null;
    const stored = parsed?.entries ? parsed : { entries: {} };
    const legacyLeft = hasLegacyPushRegistrations();
    if (!(loginKey in stored.entries) && stored.legacyLeft === legacyLeft) return;
    delete stored.entries[loginKey];
    stored.legacyLeft = legacyLeft;
    await cache.put(key, new Response(JSON.stringify(stored), { headers: { 'Content-Type': 'application/json' } }));
  } catch {
    // Signing out deletes the store anyway.
  }
}

export interface WorkerPushLogin {
  username: string;
  serverUrl: string;
}

/**
 * Scrubs the service worker's push state store (public/sw.js) for a login
 * leaving this browser (single-account sign-out, account removal, or device
 * wipe). Deletes the whole store when no signed-in login stays; otherwise
 * removes only the leaving login's entries while keeping the other logins'
 * entries and shared worker settings intact.
 */
export async function scrubWorkerPushStateFor(params: {
  account: string | null;
  leaving?: WorkerPushLogin;
  staying: readonly { username: string }[];
}): Promise<void> {
  if (typeof caches === 'undefined') return;
  const { account, leaving, staying } = params;
  if (staying.length === 0) {
    await caches.delete(PUSH_STATE_CACHE);
    return;
  }
  if (!leaving || !(await caches.has(PUSH_STATE_CACHE))) return;
  const cache = await caches.open(PUSH_STATE_CACHE);
  const requests = await cache.keys();
  const pathOf = (request: Request) => new URL(request.url).pathname;
  const find = (path: string) => requests.find((request) => pathOf(request).endsWith(`/__push-state/${path}`));
  const readObject = async (request: Request | undefined): Promise<Record<string, unknown> | null> => {
    const value: unknown = request ? await (await cache.match(request))?.json().catch(() => null) : null;
    return value && typeof value === 'object' ? value as Record<string, unknown> : null;
  };
  const write = (request: Request, value: unknown) =>
    cache.put(request, new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } }));

  // When an alert last rang, and for which account: its tag holds the username, and the next alert rings either way.
  const lastAlert = find('last-alert');
  if (lastAlert) await cache.delete(lastAlert);

  // The fingerprint names server and user (lib/pwa-notify/login-fingerprint.ts).
  const fingerprint = await loginFingerprint(leaving.serverUrl, leaving.username);
  const replyKey = find('pending-reply');
  const reply = await readObject(replyKey);
  // One kept by an older worker names no login.
  if (replyKey && (!reply || typeof reply.login !== 'string' || reply.login === fingerprint)) {
    await cache.delete(replyKey);
  }
  const tabsKey = find('client-logins');
  const tabs = await readObject(tabsKey);
  if (tabsKey && tabs) {
    const next = Object.fromEntries(
      Object.entries(tabs).map(([tab, held]) => [tab, Array.isArray(held) ? held.filter((login) => login !== fingerprint) : held]),
    );
    await write(tabsKey, next);
  }

  const relayKey = find('relay-registrations');
  const relays = await readObject(relayKey);
  const entries = (relays?.entries && typeof relays.entries === 'object' ? relays.entries : {}) as Record<string, { accountLabel?: unknown } | null>;
  const name = leaving.username;
  const nameShared = staying.some((entry) => entry.username === name);
  const droppedRelayKeys = Object.keys(entries).filter((id) =>
    id === account || (!nameShared && entries[id]?.accountLabel === name));
  if (relayKey && relays && droppedRelayKeys.length > 0) {
    for (const id of droppedRelayKeys) delete entries[id];
    if ('legacyLeft' in relays) relays.legacyLeft = hasLegacyPushRegistrations();
    await write(relayKey, relays);
  }

  // A push names its login by the user name (lib/web-push.ts). Logins that share one share these entries.
  if (nameShared) return;
  const quietKey = find('quiet-logins');
  const quiet = await readObject(quietKey);
  if (quietKey && quiet && name in quiet) {
    delete quiet[name];
    await write(quietKey, quiet);
  }
  const badgeKey = find('app-badge');
  const badge = await readObject(badgeKey);
  const badgeLogins = badge?.logins && typeof badge.logins === 'object' && !Array.isArray(badge.logins)
    ? badge.logins as Record<string, { unread?: unknown }>
    : null;
  if (badgeKey && badge && badgeLogins && name in badgeLogins) {
    const unread = typeof badgeLogins[name]?.unread === 'number' ? badgeLogins[name].unread : 0;
    delete badgeLogins[name];
    if (typeof badge.total === 'number') badge.total = Math.max(0, badge.total - unread);
    await write(badgeKey, badge);
  }
  const ownLists = `/__push-state/notified/${encodeURIComponent(name)}/`;
  for (const request of requests) {
    if (pathOf(request).includes(ownLists)) await cache.delete(request);
  }
}

/**
 * Refresh `legacyLeft` in the cached relay registrations right after v1 keys
 * are removed from localStorage, even when no legacy entry existed in Cache API.
 */
export async function syncRelayLegacyState(): Promise<void> {
  try {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(PUSH_STATE_CACHE);
    const key = relayRegistrationsKey(window.location.origin);
    const res = await cache.match(key);
    if (!res) return;
    const stored = (await res.json()) as RelayRegistrations | undefined;
    if (!stored?.entries) return;
    const legacyLeft = hasLegacyPushRegistrations();
    if (stored.legacyLeft === legacyLeft) return;
    stored.legacyLeft = legacyLeft;
    await cache.put(key, new Response(JSON.stringify(stored), { headers: { 'Content-Type': 'application/json' } }));
  } catch {
    // A missing or stale flag falls to the safe side in the worker.
  }
}

export function writeNotificationActionPrefs(prefs: NotificationActionPrefs): Promise<void> {
  return putPushState(notificationActionPrefsKey, prefs);
}

/** The text typed on this message's notification, once. */
export async function consumePendingReplyText(emailId: string): Promise<string> {
  return takePendingReply({ emailId });
}

/** The text typed on whichever notification, once. One of a login that `leave` names stays for its page. */
export async function takePendingReply({ emailId, leave }: { emailId?: string; leave?: (login: string) => Promise<boolean> } = {}): Promise<string> {
  try {
    if (typeof caches === 'undefined') return '';
    const cache = await caches.open(PUSH_STATE_CACHE);
    const key = pendingReplyKey(window.location.origin);
    const res = await cache.match(key);
    if (!res) return '';
    const pending = (await res.json()) as { emailId?: unknown; text?: unknown; login?: unknown; at?: unknown };
    if (typeof pending.login === 'string' && await leave?.(pending.login)) return '';
    await cache.delete(key);
    const fresh = typeof pending.at === 'number' && Date.now() - pending.at < PENDING_REPLY_MAX_AGE_MS;
    return fresh && (emailId === undefined || pending.emailId === emailId) && typeof pending.text === 'string' ? pending.text : '';
  } catch {
    return '';
  }
}

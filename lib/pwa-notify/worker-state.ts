import { PUSH_STATE_CACHE, putPushState } from '@/lib/push-preferences';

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

export interface RelayRegistration {
  relay: string;
  subscriptionId: string;
  accountLabel?: string;
}

interface RelayRegistrations {
  applicationServerKey?: string;
  entries: Record<string, RelayRegistration>;
}

async function readStored(cache: Cache, key: string): Promise<RelayRegistrations> {
  const stored = (await (await cache.match(key))?.json()) as RelayRegistrations | undefined;
  return stored?.entries ? stored : { entries: {} };
}

/** Every login's relay registration on this browser, by JMAP account id. */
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
export async function keepRelayRegistration(accountId: string, entry: RelayRegistration, applicationServerKey: string): Promise<void> {
  try {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(PUSH_STATE_CACHE);
    const key = relayRegistrationsKey(window.location.origin);
    const stored = await readStored(cache, key);
    stored.entries[accountId] = entry;
    stored.applicationServerKey = applicationServerKey;
    await cache.put(key, new Response(JSON.stringify(stored), { headers: { 'Content-Type': 'application/json' } }));
  } catch {
    // A new endpoint then waits for the page's re-sync.
  }
}

export async function forgetRelayRegistration(accountId: string): Promise<void> {
  try {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(PUSH_STATE_CACHE);
    const key = relayRegistrationsKey(window.location.origin);
    const stored = await readStored(cache, key);
    if (!(accountId in stored.entries)) return;
    delete stored.entries[accountId];
    await cache.put(key, new Response(JSON.stringify(stored), { headers: { 'Content-Type': 'application/json' } }));
  } catch {
    // Signing out deletes the store anyway.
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

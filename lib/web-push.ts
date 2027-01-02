// Browser-side Web Push setup. Mirrors the React Native flow in
// repos/react-native/src/lib/push-notifications.ts so the relay sees the same
// shape from both clients - the only differences are which native API
// produces the push token (PushManager.subscribe here, FCM there) and which
// register endpoint we hit on the relay.

import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { isDesktopApp } from '@/lib/desktop/bridge';
import type { Mailbox } from '@/lib/jmap/types';
import type { EmailPushConfig } from '@/lib/jmap/core/push-subscriptions';
import { isJmapSetError, jmapErrorType } from '@/lib/jmap/core/errors';
import { WebPushStepError } from '@/lib/web-push-errors';
import {
  clearLoginJmapKeys,
  createSubscriptionWithKeyFallback,
  readRelayJmapKeys,
  readStoredSubscriptionKeys,
  sameRelayJmapKeys,
  writeRequiresKeys,
  writeStoredSubscriptionKeys,
  type RelayJmapKeys,
} from '@/lib/web-push-jmap-keys';
import { DEFAULT_RELAY_BASE_URL } from '@/lib/push-relays';
import { base64UrlToBytes, bytesToBase64Url } from '@/lib/base64url';
import { isBuiltInHost, relayAllowed } from '@/lib/outgoing-hosts';
import { noThirdPartyTraffic } from '@/lib/third-party-mode';
import { usePolicyStore } from '@/stores/policy-store';
import { IS_LITE } from '@/lib/lite';
import { appServiceWorker, serviceWorkerUrl, SW_SCOPE } from '@/lib/app-update';
import { loginOfClient } from '@/lib/account-utils';
import {
  clearRelayRegistrations,
  forgetRelayRegistration,
  hasLegacyPushRegistrations,
  keepRelayRegistration,
  readRelayRegistrations,
  syncRelayLegacyState,
} from '@/lib/pwa-notify/worker-state';
import { useAccountStore } from '@/stores/account-store';
import { stableJson } from '@/lib/stable-json';
import { NOTE_KEYWORD } from '@/lib/team-mailboxes/hidden-folders';
import {
  EMPTY_NOTIFICATION_MUTES,
  isAccountMuted,
  isMailboxMuted,
  mailboxOverridesForAccount,
  type NotificationMutes,
} from '@/lib/notification-mutes';
import { withTimeout } from '@/lib/timeout';
import { randomHex } from '@/lib/hex';
import { matchingKeys, removeKeys } from '@/lib/browser-storage';
import { onSignedOutElsewhere } from '@/lib/sign-out-cleanup';

// Legacy v1 keys (1.26.4 and earlier), keyed by bare JMAP account id.
// Each login moves off them on its own at its first renewal: first creating
// its own v2 subscription and relay record, then destroying any v1 subscription
// on its own server, and retiring the v1 keys only once no other login in the
// account list still needs them.
const LEGACY_DEVICE_CLIENT_ID_PREFIX = 'bulwark.push.deviceClientId.v1.';
const LEGACY_SUBSCRIPTION_ID_PREFIX = 'bulwark.push.subscriptionId.v1.';
const LEGACY_RELAY_BASE_PREFIX = 'bulwark.push.relayBase.v1.';
const LEGACY_ENDPOINT_PREFIX = 'bulwark.push.endpoint.v1.';
const LEGACY_EMPTY_TYPES_TRIED_PREFIX = 'bulwark.push.emptyTypesTried.v1.';
const LEGACY_DISMISSED_PREFIX = 'bulwark.push.onboarding.dismissed.v1.';
// Accounts the server refused in the emailPush map, which earlier builds kept
// per account. Nothing reads it now; enabling push clears it.
const STALE_EMAIL_PUSH_REFUSED_PREFIX = 'bulwark.push.emailPushRefused.v1.';

// Per-login keys: a single browser may be signed in to multiple logins on
// different servers that happen to assign the same bare JMAP account id ("a",
// "b"). Keying every registration by the account list's login id keeps each
// login's JMAP PushSubscription, relay record and renewal state separate.
const DEVICE_CLIENT_ID_PREFIX = 'bulwark.push.deviceClientId.v2.';
const SUBSCRIPTION_ID_PREFIX = 'bulwark.push.subscriptionId.v2.';
const DISMISSED_PREFIX = 'bulwark.push.onboarding.dismissed.v2.';
// Per bare JMAP account id: which logins have already finished handling the
// current legacy v1 entry (keyed by its deviceClientId/subId tag, so a new v1
// entry made after rolling back to 1.26.4 resets cleanly).
const LEGACY_MOVED_PREFIX = 'bulwark.push.legacyMoved.v2.';

function deviceClientIdKey(loginKey: string): string {
  return DEVICE_CLIENT_ID_PREFIX + loginKey;
}

function subscriptionIdKey(loginKey: string): string {
  return SUBSCRIPTION_ID_PREFIX + loginKey;
}

function legacyMovedKey(jmapAccountId: string): string {
  return LEGACY_MOVED_PREFIX + jmapAccountId;
}

/**
 * The relay base a registration was made with. The server's PushSubscription
 * points at it, so a later change of relay (the admin's list, or the built-in
 * one going away with no third-party traffic, #903) needs a new record.
 */
const RELAY_BASE_PREFIX = 'bulwark.push.relayBase.v2.';
function relayBaseKey(loginKey: string): string {
  return RELAY_BASE_PREFIX + loginKey;
}

/** The browser endpoint this login last gave the relay: see relayDroppedOurEndpoint. */
const ENDPOINT_PREFIX = 'bulwark.push.endpoint.v2.';
function endpointKey(loginKey: string): string {
  return ENDPOINT_PREFIX + loginKey;
}

// Match the mobile app's lifetime hint. The JMAP server may clamp this down.
const SUBSCRIPTION_EXPIRES_DAYS = 90;
const SUBSCRIPTION_REFRESH_THRESHOLD_DAYS = 7;

// Relay deletions that could not complete during sign-out, disable, or wipe.
// Kept outside `bulwark.push.*` so sign-out cleanup leaves them intact for the
// next page start, and holds only the random id, relay URL, and timestamp.
export const PENDING_RELAY_DELETES_KEY = 'bulwark-push-pending-deletes';
const PENDING_RELAY_DELETE_MAX_AGE_MS = SUBSCRIPTION_EXPIRES_DAYS * 24 * 60 * 60 * 1000;

interface PendingRelayDelete {
  id: string;
  relay: string;
  at: number;
}

function readPendingRelayDeletes(now = Date.now()): PendingRelayDelete[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(PENDING_RELAY_DELETES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      localStorage.removeItem(PENDING_RELAY_DELETES_KEY);
      return [];
    }
    const fresh: PendingRelayDelete[] = [];
    for (const item of parsed) {
      if (
        item && typeof item === 'object'
        && typeof item.id === 'string' && item.id
        && typeof item.relay === 'string' && item.relay
        && typeof item.at === 'number' && Number.isFinite(item.at)
        && now - item.at < PENDING_RELAY_DELETE_MAX_AGE_MS
      ) {
        fresh.push({ id: item.id, relay: item.relay, at: item.at });
      }
    }
    if (fresh.length !== parsed.length) writePendingRelayDeletes(fresh);
    return fresh;
  } catch {
    return [];
  }
}

function writePendingRelayDeletes(entries: PendingRelayDelete[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (entries.length === 0) localStorage.removeItem(PENDING_RELAY_DELETES_KEY);
    else localStorage.setItem(PENDING_RELAY_DELETES_KEY, JSON.stringify(entries));
  } catch {
    /* storage unavailable */
  }
}

function queuePendingRelayDelete(relayBaseUrl: string, deviceClientId: string): void {
  if (!relayBaseUrl || !deviceClientId || !relayAllowed(relayBaseUrl)) return;
  const entries = readPendingRelayDeletes();
  if (entries.some((e) => e.relay === relayBaseUrl && e.id === deviceClientId)) return;
  entries.push({ id: deviceClientId, relay: relayBaseUrl, at: Date.now() });
  writePendingRelayDeletes(entries);
}

function unqueuePendingRelayDelete(relayBaseUrl: string, deviceClientId: string): void {
  const entries = readPendingRelayDeletes();
  const next = entries.filter((e) => !(e.relay === relayBaseUrl && e.id === deviceClientId));
  if (next.length !== entries.length) writePendingRelayDeletes(next);
}

async function deviceInUseAtRelay(relayBaseUrl: string, deviceClientId: string): Promise<boolean> {
  if (!relayBaseUrl || !deviceClientId) return false;
  if (typeof localStorage !== 'undefined') {
    for (const key of matchingKeys((k) => k.startsWith(DEVICE_CLIENT_ID_PREFIX))) {
      if (localStorage.getItem(key) !== deviceClientId) continue;
      const loginKey = key.slice(DEVICE_CLIENT_ID_PREFIX.length);
      if (localStorage.getItem(subscriptionIdKey(loginKey)) === null) continue;
      const r = localStorage.getItem(relayBaseKey(loginKey)) ?? relayBase(undefined);
      if (r === relayBaseUrl) return true;
    }
    for (const key of matchingKeys((k) => k.startsWith(LEGACY_DEVICE_CLIENT_ID_PREFIX))) {
      if (localStorage.getItem(key) !== deviceClientId) continue;
      const acct = key.slice(LEGACY_DEVICE_CLIENT_ID_PREFIX.length);
      if (localStorage.getItem(LEGACY_SUBSCRIPTION_ID_PREFIX + acct) === null) continue;
      const r = localStorage.getItem(LEGACY_RELAY_BASE_PREFIX + acct) ?? relayBase(undefined);
      if (r === relayBaseUrl) return true;
    }
  }
  const cached = await readRelayRegistrations();
  for (const entry of Object.values(cached)) {
    if (entry && entry.relay === relayBaseUrl && entry.subscriptionId === deviceClientId) {
      return true;
    }
  }
  return false;
}

/**
 * Retry relay deletions that could not finish during an earlier sign-out or
 * teardown. Works when nobody is signed in, shares the cross-tab push lock,
 * re-reads the queue before each deletion, skips any id currently in use at
 * that relay, and drops entries once accepted or past the 90-day relay window.
 */
export async function flushPendingRelayDeletes(): Promise<void> {
  if (readPendingRelayDeletes().length === 0) return;
  await oneTabAtATime(async () => {
    const initial = readPendingRelayDeletes();
    for (const entry of initial) {
      const stillPending = readPendingRelayDeletes().some(
        (e) => e.relay === entry.relay && e.id === entry.id,
      );
      if (!stillPending) continue;
      if (await deviceInUseAtRelay(entry.relay, entry.id)) {
        unqueuePendingRelayDelete(entry.relay, entry.id);
        continue;
      }
      if (await dropRelayRecord(entry.relay, entry.id)) {
        unqueuePendingRelayDelete(entry.relay, entry.id);
      }
    }
  });
}

// Monotonic sign-out counters so an in-flight renewal or move never writes
// keys or cached registrations back after the login (or all logins) signed out.
let globalSignOutGen = 0;
const loginSignOutGen = new Map<string, number>();

function bumpGlobalSignOut(): void {
  globalSignOutGen++;
}

function bumpLoginSignOut(loginKey: string): void {
  loginSignOutGen.set(loginKey, (loginSignOutGen.get(loginKey) ?? 0) + 1);
}

if (typeof window !== 'undefined') {
  onSignedOutElsewhere(() => bumpGlobalSignOut());
}

function registryHasLogin(loginKey: string): boolean {
  try {
    const raw = localStorage.getItem('account-registry');
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { state?: { accounts?: Array<{ id?: unknown }> } };
    const list = parsed?.state?.accounts;
    return Array.isArray(list) && list.some((a) => a?.id === loginKey);
  } catch {
    return false;
  }
}

// Only `EmailDelivery` state-changes when new mail is actually delivered.
// `Email` fires for any mutation (sending, drafting, moving, marking read,
// deleting) and `Mailbox` fires for mailbox edits - both produced spurious
// system notifications, so we keep them out of the push subscription.
// In-app sync uses a separate StateChange channel and is unaffected.
const PUSH_TYPES = ['EmailDelivery'] as const;

// With a delivery filter, new mail comes as EmailPush items, and Stalwart sends
// those whatever `types` says. Saving a draft is an Email/set, which bumps the
// EmailDelivery state, and that goes out as a plain StateChange: with
// EmailDelivery in `types` every autosave woke the device (#1650). A
// subscription created with an empty list gets no StateChange at all. The
// list goes out empty on create; an update keeps what the subscription has.
//
// Subscriptions made before this have EmailDelivery and are replaced once per
// browser and login; this key says the empty list was tried here.
const EMPTY_TYPES_TRIED_PREFIX = 'bulwark.push.emptyTypesTried.v2.';

function emptyTypesTriedKey(loginKey: string): string {
  return EMPTY_TYPES_TRIED_PREFIX + loginKey;
}

function serverOriginKey(serverUrl: string): string {
  try {
    const parsed = new URL(serverUrl);
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  } catch {
    return serverUrl.replace(/\/+$/, '');
  }
}

/**
 * Storage and in-memory scope for a login's push registration: the account
 * list's login id, never the bare JMAP account id when the login can be named.
 */
export function pushLoginKey(client: IJMAPClient, loginId?: string | null): string {
  if (loginId) return loginId;
  const accounts = useAccountStore.getState?.()?.accounts ?? [];
  const resolved = loginOfClient(client as { getUsername?: () => string; getServerUrl?: () => string }, accounts);
  if (resolved) return resolved;
  return client.getAccountId();
}

function legacyOwnershipState(jmapAccountId?: string | null): 'none' | 'certain' | 'ambiguous' {
  if (!jmapAccountId) return 'none';
  if (localStorage.getItem(LEGACY_SUBSCRIPTION_ID_PREFIX + jmapAccountId) === null) return 'none';
  const accounts = useAccountStore.getState?.()?.accounts ?? [];
  if (accounts.length <= 1) return 'certain';
  const servers = new Set(accounts.map((a) => serverOriginKey(a.serverUrl)));
  return servers.size <= 1 ? 'certain' : 'ambiguous';
}

/** True when a legacy v1 onboarding dismissal exists and unambiguously belongs to this single-server browser. */
export function isLegacyPushDismissed(jmapAccountId?: string | null): boolean {
  if (!jmapAccountId || typeof localStorage === 'undefined') return false;
  try {
    if (localStorage.getItem(LEGACY_DISMISSED_PREFIX + jmapAccountId) === null) return false;
    const accounts = useAccountStore.getState?.()?.accounts ?? [];
    if (accounts.length <= 1) return true;
    const servers = new Set(accounts.map((a) => serverOriginKey(a.serverUrl)));
    return servers.size <= 1;
  } catch {
    return false;
  }
}

function safeAccountId(client: IJMAPClient): string {
  try {
    return client.getAccountId();
  } catch {
    return '';
  }
}

function safeUsername(client: IJMAPClient): string {
  try {
    return client.getUsername?.() ?? '';
  } catch {
    return '';
  }
}

function legacyTagOf(jmapAccountId: string): string | null {
  if (!jmapAccountId || typeof localStorage === 'undefined') return null;
  const dev = localStorage.getItem(LEGACY_DEVICE_CLIENT_ID_PREFIX + jmapAccountId);
  const sub = localStorage.getItem(LEGACY_SUBSCRIPTION_ID_PREFIX + jmapAccountId);
  if (dev === null && sub === null) return null;
  return `${dev ?? ''}\0${sub ?? ''}`;
}

async function legacyTagFor(jmapAccountId: string): Promise<string | null> {
  const base = legacyTagOf(jmapAccountId);
  if (base === null) return null;
  const entry = (await readRelayRegistrations())[jmapAccountId];
  const label = entry && entry.perLogin !== true && typeof entry.accountLabel === 'string'
    ? entry.accountLabel.toLowerCase()
    : '';
  return `${base}\0${label}`;
}

// The label comes from the cache, which the browser may clear on its own. Not
// knowing it must not undo what is recorded: a login that turned push off
// would get it back.
function sameLegacyTag(a: string, b: string): boolean {
  const [deviceA, subA, labelA = ''] = a.split('\0');
  const [deviceB, subB, labelB = ''] = b.split('\0');
  return deviceA === deviceB && subA === subB && (!labelA || !labelB || labelA === labelB);
}

function readLegacyMoved(jmapAccountId: string, tag: string): Set<string> {
  try {
    const raw = localStorage.getItem(legacyMovedKey(jmapAccountId));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as { tag?: unknown; moved?: unknown };
    if (typeof parsed?.tag !== 'string' || !Array.isArray(parsed.moved)) return new Set();
    if (!sameLegacyTag(parsed.tag, tag)) return new Set();
    return new Set(parsed.moved.filter((id): id is string => typeof id === 'string'));
  } catch {
    return new Set();
  }
}

function recordLegacyMoved(jmapAccountId: string, tag: string, loginKey: string): void {
  try {
    const moved = readLegacyMoved(jmapAccountId, tag);
    moved.add(loginKey);
    localStorage.setItem(legacyMovedKey(jmapAccountId), JSON.stringify({ tag, moved: [...moved] }));
  } catch {
    /* storage unavailable */
  }
}

function hasUnmovedLegacySync(jmapAccountId: string, loginKey: string): boolean {
  const base = legacyTagOf(jmapAccountId);
  if (base === null) return false;
  return !readLegacyMoved(jmapAccountId, base).has(loginKey);
}

async function hasUnmovedLegacyFor(jmapAccountId: string, loginKey: string): Promise<boolean> {
  const tag = await legacyTagFor(jmapAccountId);
  if (tag === null) return false;
  return !readLegacyMoved(jmapAccountId, tag).has(loginKey);
}

function removeLegacyKeys(jmapAccountId: string): void {
  localStorage.removeItem(LEGACY_DEVICE_CLIENT_ID_PREFIX + jmapAccountId);
  localStorage.removeItem(LEGACY_SUBSCRIPTION_ID_PREFIX + jmapAccountId);
  localStorage.removeItem(LEGACY_RELAY_BASE_PREFIX + jmapAccountId);
  localStorage.removeItem(LEGACY_ENDPOINT_PREFIX + jmapAccountId);
  localStorage.removeItem(LEGACY_EMPTY_TYPES_TRIED_PREFIX + jmapAccountId);
  localStorage.removeItem(LEGACY_DISMISSED_PREFIX + jmapAccountId);
  localStorage.removeItem(STALE_EMAIL_PUSH_REFUSED_PREFIX + jmapAccountId);
  localStorage.removeItem(legacyMovedKey(jmapAccountId));
}

async function destroyUnlessGone(client: IJMAPClient, id: string): Promise<void> {
  try {
    await client.destroyPushSubscription(id);
  } catch (err) {
    if (!(isJmapSetError(err) && jmapErrorType(err) === 'notFound')) throw err;
  }
}

// Every server subscription that used it is gone by the time this is asked, so
// a relay this browser has left gets one request and not one every 15 minutes.
function hasLeftRelay(relay: string): boolean {
  const inUse = matchingKeys((key) => key.startsWith(RELAY_BASE_PREFIX)).map((key) => localStorage.getItem(key));
  return inUse.length > 0 && !inUse.includes(relay);
}

function clearLoginLocalKeys(loginKey: string): void {
  localStorage.removeItem(subscriptionIdKey(loginKey));
  localStorage.removeItem(relayBaseKey(loginKey));
  localStorage.removeItem(endpointKey(loginKey));
  localStorage.removeItem(emptyTypesTriedKey(loginKey));
  localStorage.removeItem(deviceClientIdKey(loginKey));
  localStorage.removeItem(DISMISSED_PREFIX + loginKey);
  clearLoginJmapKeys(loginKey);
}

/**
 * True when another account in the account list (including one awaiting
 * sign-in or currently offline) could still have `jmapAccountId` and has not
 * moved off `tag` yet.
 */
async function otherAccountStillNeedsLegacy(
  jmapAccountId: string,
  tag: string,
  leavingLoginKey?: string,
  knownAccounts?: Map<string, string>,
): Promise<boolean> {
  const accounts = useAccountStore.getState?.()?.accounts ?? [];
  const moved = readLegacyMoved(jmapAccountId, tag);
  if (knownAccounts) {
    for (const [id, acct] of knownAccounts) {
      if (id === leavingLoginKey) continue;
      if (!moved.has(id) && acct === jmapAccountId) return true;
    }
  }
  const connectedIds = new Map<string, string>(knownAccounts);
  try {
    const { useAuthStore } = await import('@/stores/auth-store');
    const auth = useAuthStore.getState?.();
    for (const [id, other] of auth?.getAllConnectedClients?.() ?? []) {
      if (other && !connectedIds.has(id)) {
        const acct = safeAccountId(other);
        if (acct) connectedIds.set(id, acct);
      }
    }
    if (auth?.activeAccountId && auth.client && !connectedIds.has(auth.activeAccountId)) {
      const acct = safeAccountId(auth.client);
      if (acct) connectedIds.set(auth.activeAccountId, acct);
    }
  } catch {
    /* ignore */
  }

  // A server's primary account id belongs to at most one login on that server:
  // only a login whose live client actually reported `jmapAccountId` rules out
  // other offline logins on the same server (an offline-removed login recorded
  // in `moved` never proved it owned `jmapAccountId`).
  const ownerServers = new Set<string>();
  for (const [id, acct] of connectedIds) {
    if (acct !== jmapAccountId) continue;
    const acc = accounts.find((a) => a.id === id);
    if (acc) ownerServers.add(serverOriginKey(acc.serverUrl));
  }
  const v1RelayEntry = (await readRelayRegistrations())[jmapAccountId];

  for (const entry of accounts) {
    if (entry.id === leavingLoginKey) continue;
    if (moved.has(entry.id)) continue;
    const knownAcct = connectedIds.get(entry.id);
    if (knownAcct !== undefined) {
      if (knownAcct === jmapAccountId) return true;
      continue;
    }
    // Offline, restoring, or awaitingSignIn: keep v1 unless another connected
    // login on the same server already owns jmapAccountId, or if v1's relay
    // label names this login.
    if (!ownerServers.has(serverOriginKey(entry.serverUrl))) return true;
    if (v1RelayEntry?.accountLabel && entry.username.toLowerCase() === v1RelayEntry.accountLabel.toLowerCase()) {
      return true;
    }
  }
  return false;
}

type LegacyRetireOutcome = 'none' | 'waiting' | 'retired' | 'failed';

/**
 * Step 3 of the per-login move: retire the legacy v1 keys and old relay record
 * only once no other login in the account list still needs them. When
 * `forceLocalCleanup` is off (move/resync), a failed relay DELETE keeps the v1
 * keys and cache entry so a later resync retries it. Sign-out and wipe pass
 * `forceLocalCleanup: true` so no local keys stay behind if the relay is down.
 */
async function retireLegacyIfDone(
  jmapAccountId: string,
  opts: { leavingLoginKey?: string; knownAccounts?: Map<string, string>; forceLocalCleanup?: boolean } = {},
): Promise<LegacyRetireOutcome> {
  if (!jmapAccountId || typeof localStorage === 'undefined') return 'none';
  const tag = await legacyTagFor(jmapAccountId);
  if (tag === null) {
    localStorage.removeItem(legacyMovedKey(jmapAccountId));
    return 'none';
  }
  if (await otherAccountStillNeedsLegacy(jmapAccountId, tag, opts.leavingLoginKey, opts.knownAccounts)) {
    return 'waiting';
  }
  const v1DeviceId = localStorage.getItem(LEGACY_DEVICE_CLIENT_ID_PREFIX + jmapAccountId);
  // Guard against an ABA rollback to 1.26.4 (another login moved, rolled back
  // to 1.26.4 reusing v1DeviceId, then a second rollback restored the old tag):
  // if another connected login with the same bare account id still holds
  // v1DeviceId on its own server, unmark it so its own login ends it first.
  // One without a registration of its own turned push off while its server
  // could not be told: end the old one there, or its renewal would take it
  // for a login that still wants push.
  if (v1DeviceId && !opts.forceLocalCleanup) {
    try {
      const { useAuthStore } = await import('@/stores/auth-store');
      const connected = useAuthStore.getState?.()?.getAllConnectedClients?.() ?? new Map<string, IJMAPClient>();
      let reopened = false;
      const moved = readLegacyMoved(jmapAccountId, tag);
      for (const [otherId, otherClient] of connected) {
        if (otherId === opts.leavingLoginKey) continue;
        if (opts.knownAccounts?.has(otherId)) continue;
        if (safeAccountId(otherClient) !== jmapAccountId) continue;
        const otherSubs = await otherClient.listPushSubscriptions();
        const otherV2Dev = localStorage.getItem(deviceClientIdKey(otherId));
        const stale = v1DeviceId === otherV2Dev ? [] : otherSubs.filter((s) => s.deviceClientId === v1DeviceId);
        if (stale.length === 0) continue;
        if (localStorage.getItem(subscriptionIdKey(otherId)) === null) {
          for (const s of stale) await destroyUnlessGone(otherClient, s.id);
          continue;
        }
        moved.delete(otherId);
        reopened = true;
      }
      if (reopened) {
        localStorage.setItem(legacyMovedKey(jmapAccountId), JSON.stringify({ tag, moved: [...moved] }));
        return 'waiting';
      }
    } catch {
      return 'failed';
    }
  }
  const v1RelayEntry = (await readRelayRegistrations())[jmapAccountId];
  const v1Relay = localStorage.getItem(LEGACY_RELAY_BASE_PREFIX + jmapAccountId) ?? v1RelayEntry?.relay ?? '';
  const deviceStillUsedByV2 = !!v1DeviceId && matchingKeys((key) =>
    key.startsWith(DEVICE_CLIENT_ID_PREFIX) && localStorage.getItem(key) === v1DeviceId,
  ).length > 0;
  let relayDropFailed = false;
  if (v1DeviceId && v1Relay && !deviceStillUsedByV2) {
    const dropped = await dropRelayRecord(v1Relay, v1DeviceId);
    if (!dropped && !hasLeftRelay(v1Relay)) {
      if (!opts.forceLocalCleanup) return 'failed';
      queuePendingRelayDelete(v1Relay, v1DeviceId);
      relayDropFailed = true;
    }
  }
  // Order matters for a push arriving in the service worker mid-retirement:
  // 1. dropRelayRecord above already stopped the v1 relay record delivering.
  // 2. Remove v1 keys from localStorage first.
  // 3. Only then update Cache API so legacyLeft flips to false only after
  //    no v1 key remains anywhere in localStorage.
  removeLegacyKeys(jmapAccountId);
  if (v1RelayEntry && v1RelayEntry.perLogin !== true) {
    await forgetRelayRegistration(jmapAccountId);
  } else {
    await syncRelayLegacyState();
  }
  return relayDropFailed ? 'failed' : 'retired';
}

/**
 * Local-only retirement for sign-out and wipe: removes v1 keys and Cache API
 * entry before any network call, returning the relay pair (if any) so the
 * caller can queue and delete it afterwards.
 */
async function retireLegacyLocal(
  jmapAccountId: string,
  opts: { leavingLoginKey?: string; knownAccounts?: Map<string, string> } = {},
): Promise<{ retired: boolean; relay?: string; deviceId?: string }> {
  if (!jmapAccountId || typeof localStorage === 'undefined') return { retired: false };
  const tag = await legacyTagFor(jmapAccountId);
  if (tag === null) {
    localStorage.removeItem(legacyMovedKey(jmapAccountId));
    return { retired: false };
  }
  if (await otherAccountStillNeedsLegacy(jmapAccountId, tag, opts.leavingLoginKey, opts.knownAccounts)) {
    return { retired: false };
  }
  const v1DeviceId = localStorage.getItem(LEGACY_DEVICE_CLIENT_ID_PREFIX + jmapAccountId);
  const v1RelayEntry = (await readRelayRegistrations())[jmapAccountId];
  const v1Relay = localStorage.getItem(LEGACY_RELAY_BASE_PREFIX + jmapAccountId) ?? v1RelayEntry?.relay ?? '';
  const deviceStillUsedByV2 = !!v1DeviceId && matchingKeys((key) =>
    key.startsWith(DEVICE_CLIENT_ID_PREFIX) && localStorage.getItem(key) === v1DeviceId,
  ).length > 0;
  const pair = v1DeviceId && v1Relay && !deviceStillUsedByV2 ? { relay: v1Relay, deviceId: v1DeviceId } : undefined;
  if (pair) queuePendingRelayDelete(pair.relay, pair.deviceId);
  removeLegacyKeys(jmapAccountId);
  if (v1RelayEntry && v1RelayEntry.perLogin !== true) {
    await forgetRelayRegistration(jmapAccountId);
  } else {
    await syncRelayLegacyState();
  }
  return { retired: true, ...pair };
}

async function retireAllDoneLegacyLocal(opts: {
  leavingLoginKey?: string;
  knownAccounts?: Map<string, string>;
  skipAccountId?: string;
} = {}): Promise<{ retiredAny: boolean; relayPairs: Array<{ relay: string; deviceId: string }> }> {
  if (typeof localStorage === 'undefined') return { retiredAny: false, relayPairs: [] };
  const legacyAccounts = new Set<string>([
    ...matchingKeys((k) => k.startsWith(LEGACY_SUBSCRIPTION_ID_PREFIX)).map((k) => k.slice(LEGACY_SUBSCRIPTION_ID_PREFIX.length)),
    ...matchingKeys((k) => k.startsWith(LEGACY_DEVICE_CLIENT_ID_PREFIX)).map((k) => k.slice(LEGACY_DEVICE_CLIENT_ID_PREFIX.length)),
  ]);
  let retiredAny = false;
  const relayPairs: Array<{ relay: string; deviceId: string }> = [];
  for (const acct of legacyAccounts) {
    if (opts.skipAccountId && acct === opts.skipAccountId) continue;
    const res = await retireLegacyLocal(acct, opts);
    if (res.retired) retiredAny = true;
    if (res.relay && res.deviceId) relayPairs.push({ relay: res.relay, deviceId: res.deviceId });
  }
  return { retiredAny, relayPairs };
}

/** Retire every legacy v1 entry that no remaining login in the account list needs. */
async function retireAllDoneLegacy(opts: {
  leavingLoginKey?: string;
  knownAccounts?: Map<string, string>;
  forceLocalCleanup?: boolean;
  skipAccountId?: string;
} = {}): Promise<{ retiredAny: boolean; failedAny: boolean }> {
  if (typeof localStorage === 'undefined') return { retiredAny: false, failedAny: false };
  const legacyAccounts = new Set<string>([
    ...matchingKeys((k) => k.startsWith(LEGACY_SUBSCRIPTION_ID_PREFIX)).map((k) => k.slice(LEGACY_SUBSCRIPTION_ID_PREFIX.length)),
    ...matchingKeys((k) => k.startsWith(LEGACY_DEVICE_CLIENT_ID_PREFIX)).map((k) => k.slice(LEGACY_DEVICE_CLIENT_ID_PREFIX.length)),
  ]);
  let retiredAny = false;
  let failedAny = false;
  for (const acct of legacyAccounts) {
    if (opts.skipAccountId && acct === opts.skipAccountId) continue;
    const outcome = await retireLegacyIfDone(acct, opts);
    if (outcome === 'retired') retiredAny = true;
    else if (outcome === 'failed') failedAny = true;
  }
  return { retiredAny, failedAny };
}

/**
 * Step 2 + 3 of the per-login move: only after the login's own v2 subscription
 * and relay record are live, destroy any legacy v1 subscription on THIS login's
 * server, record this login as moved once every destroy succeeded (notFound
 * counts as gone), and retire the v1 keys if nobody else waits. Returns false
 * when a destroy or relay DELETE failed so the caller retries later.
 */
async function finishLegacyMoveForLogin(
  client: IJMAPClient,
  loginKey: string,
  jmapAccountId: string,
  newDeviceClientId: string,
  keepServerId: string,
  existingSubs: ReadonlyArray<{ id: string; deviceClientId: string }>,
  isAborted?: () => boolean,
): Promise<boolean> {
  const tag = await legacyTagFor(jmapAccountId);
  if (tag === null) return true;
  if (isAborted?.()) return false;
  const v1DeviceId = localStorage.getItem(LEGACY_DEVICE_CLIENT_ID_PREFIX + jmapAccountId);
  if (v1DeviceId && v1DeviceId !== newDeviceClientId) {
    let allDestroyed = true;
    for (const s of existingSubs) {
      if (s.id === keepServerId) continue;
      if (s.deviceClientId === v1DeviceId) {
        await destroyUnlessGone(client, s.id).catch(() => { allDestroyed = false; });
      }
    }
    if (!allDestroyed) return false;
  }
  if (isAborted?.()) return false;
  const dismissed = localStorage.getItem(LEGACY_DISMISSED_PREFIX + jmapAccountId);
  if (dismissed !== null && localStorage.getItem(DISMISSED_PREFIX + loginKey) === null && legacyOwnershipState(jmapAccountId) === 'certain') {
    localStorage.setItem(DISMISSED_PREFIX + loginKey, dismissed);
  }
  recordLegacyMoved(jmapAccountId, tag, loginKey);
  const outcome = await retireLegacyIfDone(jmapAccountId, { knownAccounts: new Map([[loginKey, jmapAccountId]]) });
  return outcome !== 'failed';
}

// The types a refresh keeps: an empty list only where the subscription has one
// and the filter is still wanted.
function refreshTypes(
  current: readonly string[] | null | undefined,
  desiredEmailPush: Record<string, EmailPushConfig> | null,
): readonly string[] {
  return desiredEmailPush !== null && Array.isArray(current) && current.length === 0 ? [] : PUSH_TYPES;
}

// draft-ietf-jmap-emailpush. `EmailDelivery` alone
// still fires for every ingested message - including spam the server files
// straight into Junk - because the server can't know which folders a client
// cares about. With `emailPush` the server evaluates a per-account filter
// against each new message before pushing and stays silent on a miss, so
// junk-filed mail never wakes the device. Older servers don't advertise the
// capability and get the plain EmailDelivery subscription as before.
export const EMAIL_PUSH_CAPABILITY = 'urn:ietf:params:jmap:emailpush';

// Only ids: the relay stays content-blind and the SW dedupes on them. Never
// add from, subject or preview: they would reach the push service around
// the device policy "Push without sender and subject" (its text is held
// back in app/api/push/preview). A test keeps this list as it is.
export const EMAIL_PUSH_PROPERTIES: readonly string[] = ['id', 'threadId'];

function sameTypes(a: readonly string[] | null | undefined, b: readonly string[]): boolean {
  if (!a || a.length !== b.length) return false;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((t, i) => t === sortedB[i]);
}

export function serverSupportsEmailPush(client: IJMAPClient): boolean {
  try {
    return EMAIL_PUSH_CAPABILITY in (client.getCapabilities() ?? {});
  } catch {
    return false;
  }
}

/**
 * The delivery filter we want on every account the subscription fans out to.
 *
 * Default mode: skip anything the spam filter tagged `$junk` and anything
 * that lives only in a Junk-role mailbox (Sieve `fileinto` doesn't set the
 * keyword). The two are ANDed so a stale mailbox id - the user deleted and
 * recreated Junk - degrades to keyword-only filtering rather than letting
 * everything through.
 *
 * Inbox-only mode: same `$junk` keyword guard, but the mailbox condition
 * requires the message to be IN the account's Inbox rather than merely NOT
 * in Junk - mail a Sieve rule files into any other folder stays silent. A
 * group account with no Inbox we can see gets a filter that never matches:
 * leaving it out of the map would make the server fall back to unfiltered
 * pushes for that account.
 *
 * Only the primary account and the accounts that list emailpush in their
 * accountCapabilities go in the map. Stalwart fans a subscription out to the
 * user's own account and their groups only, and refuses the whole map as
 * `forbidden` when it names a mailbox shared by ACL. It lists emailpush on
 * exactly those accounts.
 *
 * Muted accounts and folders (#1169) are cut out of the same filter. In the
 * default mode a muted folder joins Junk in the "not only in" list; a muted
 * account only lets through mail in the folders the user unmuted again, or
 * nothing at all. In inbox-only mode a muted Inbox silences the account.
 */
export async function buildEmailPushConfig(
  client: IJMAPClient,
  inboxOnly: boolean,
  mutes: NotificationMutes = EMPTY_NOTIFICATION_MUTES,
): Promise<Record<string, EmailPushConfig>> {
  const primary = client.getAccountId();
  // Every such account that has any mailbox gets a filter entry - a group
  // account without a Junk-role mailbox still needs one so its subscription
  // isn't left unfiltered.
  const accountIds = new Set<string>([primary]);
  const junkByAccount = new Map<string, string[]>();
  const inboxByAccount = new Map<string, string>();
  const mailboxIdsByAccount = new Map<string, Set<string>>();
  // In inbox-only mode a swallowed fetch failure would masquerade as "no Inbox
  // mailbox" below, and with mutes it would drop them all and unmute
  // everything, so let the real error surface; otherwise the default mode can
  // still degrade to keyword-only filtering on a transient miss.
  const hasMutes = mutes.accounts.length > 0 || Object.keys(mutes.mailboxes).length > 0;
  const mailboxes = inboxOnly || hasMutes
    ? await client.getAllMailboxes()
    : await client.getAllMailboxes().catch(() => [] as Mailbox[]);
  for (const m of mailboxes) {
    const accountId = m.accountId || primary;
    if (accountId !== primary && !client.hasAccountCapability(EMAIL_PUSH_CAPABILITY, accountId)) continue;
    accountIds.add(accountId);
    // Shared-account mailboxes carry a client-side "<account>:<id>" id;
    // the server only knows the original.
    const serverId = m.originalId ?? m.id;
    const ids = mailboxIdsByAccount.get(accountId) ?? new Set<string>();
    ids.add(serverId);
    mailboxIdsByAccount.set(accountId, ids);
    if (m.role === 'junk') {
      const junk = junkByAccount.get(accountId) ?? [];
      junk.push(serverId);
      junkByAccount.set(accountId, junk);
    }
    if (m.role === 'inbox') inboxByAccount.set(accountId, serverId);
  }

  const config: Record<string, EmailPushConfig> = {};
  for (const accountId of accountIds) {
    const junkIds = junkByAccount.get(accountId) ?? [];
    // Settings for folders that no longer exist are left out.
    const existing = mailboxIdsByAccount.get(accountId) ?? new Set<string>();
    const overrides = mailboxOverridesForAccount(mutes, accountId);
    // Team notes (lib/team-mailboxes/hidden-folders.ts) are never pushed as
    // mail. Stalwart only applies this to delivered mail today; a note
    // written by another client through IMAP or Email/import reaches it too.
    const conditions: Record<string, unknown>[] = [{ notKeyword: '$junk' }, { notKeyword: NOTE_KEYWORD }];
    if (inboxOnly) {
      const inboxId = inboxByAccount.get(accountId);
      // The primary account always has an Inbox; missing it means its
      // Mailbox/get failed, and muting it would be worse than failing loudly.
      if (!inboxId && accountId === primary) {
        throw new Error(`No Inbox mailbox found for account ${accountId}; cannot build an inbox-only push filter`);
      }
      conditions.push(inboxId && !isMailboxMuted(mutes, accountId, inboxId)
        ? { inMailbox: inboxId }
        : NEVER_MATCH);
    } else if (isAccountMuted(mutes, accountId)) {
      const allowed = overrides.unmuted
        .filter((id) => existing.has(id) && !junkIds.includes(id))
        .sort();
      if (allowed.length === 0) conditions.push(NEVER_MATCH);
      else if (allowed.length === 1) conditions.push({ inMailbox: allowed[0] });
      else conditions.push({ operator: 'OR', conditions: allowed.map((id) => ({ inMailbox: id })) });
    } else {
      const excluded = new Set([...junkIds, ...overrides.muted.filter((id) => existing.has(id))]);
      if (excluded.size > 0) conditions.push({ inMailboxOtherThan: [...excluded].sort() });
    }
    config[accountId] = {
      // Always the operator form: that's how the server echoes it back, so a
      // stored config compares equal to a freshly built one.
      filter: { operator: 'AND', conditions },
      properties: [...EMAIL_PUSH_PROPERTIES],
      urgency: 'high',
    };
  }
  return config;
}

// Contradicts the `notKeyword: '$junk'` every filter starts with, so the AND
// never matches: the account stays in the map but never pushes.
const NEVER_MATCH = { hasKeyword: '$junk' } as const;

function sameEmailPush(
  a: Record<string, EmailPushConfig> | null | undefined,
  b: Record<string, EmailPushConfig>,
): boolean {
  if (!a) return false;
  return stableJson(a) === stableJson(b);
}

/**
 * The emailPush maps to try, widest first. Stalwart refuses the whole map as
 * `forbidden` when it names an account the user neither owns nor belongs to
 * as a group member - a mailbox shared by ACL - and only fans a subscription
 * out to owned accounts anyway, so dropping the others loses nothing. The
 * map already holds only the accounts the capabilities allow, so the only
 * fallback is the primary account, which is always accepted.
 */
function emailPushFallbacks(
  client: IJMAPClient,
  desired: Record<string, EmailPushConfig>,
): Record<string, EmailPushConfig>[] {
  const primary = client.getAccountId();
  const primaryOnly = Object.fromEntries(Object.entries(desired).filter(([id]) => id === primary));
  // Only a map that actually drops an account is worth another round-trip.
  return Object.keys(primaryOnly).length < Object.keys(desired).length ? [desired, primaryOnly] : [desired];
}

/**
 * Run a subscription write that carries `emailPush`, narrowing the map along
 * emailPushFallbacks while the server refuses it with a `forbidden` SetError.
 * Anything else - a method-level error, overQuota, a failed request - would
 * fail the same way with a narrower map, so it is thrown as is. Resolves to
 * the write's result and the map the server took.
 */
async function writeWithEmailPush<T>(
  client: IJMAPClient,
  emailPush: Record<string, EmailPushConfig> | null,
  write: (emailPush: Record<string, EmailPushConfig> | null) => Promise<T>,
): Promise<{ result: T; emailPush: Record<string, EmailPushConfig> | null }> {
  let attempts: (Record<string, EmailPushConfig> | null)[] = [emailPush];
  for (let i = 0; ; i++) {
    try {
      return { result: await write(attempts[i]), emailPush: attempts[i] };
    } catch (err) {
      // Only a refused map is worth retrying with a narrower one.
      if (!emailPush || !isJmapSetError(err) || jmapErrorType(err) !== 'forbidden') throw err;
      // The narrower maps are worked out only once the server refused one.
      if (i === 0) attempts = emailPushFallbacks(client, emailPush);
      if (i === attempts.length - 1) throw err;
    }
  }
}

/**
 * Which of `accountIds` (accounts the user sees mailboxes in) background
 * notifications don't reach: mailboxes others share with the user by ACL.
 * Stalwart only fans a subscription out to the user's own account and their
 * groups, whatever the emailPush map says, and leaves emailpush out of
 * exactly those accounts' capabilities. A server without emailpush says
 * nothing about it: none are named there.
 */
export function mailAccountsWithoutPush(client: IJMAPClient, accountIds: Iterable<string>): string[] {
  if (!serverSupportsEmailPush(client)) return [];
  const primary = client.getAccountId();
  const others = Array.from(new Set(accountIds)).filter((id) => id && id !== primary);
  return others.filter((id) => !client.hasAccountCapability(EMAIL_PUSH_CAPABILITY, id));
}

export interface EnableWebPushParams {
  client: IJMAPClient;
  // The login id (AccountEntry.id) this registration belongs to.
  loginId?: string;
  // Optional - falls back to DEFAULT_RELAY_BASE_URL.
  relayBaseUrl?: string;
  // Free-form label (callers pass the sign-in name). The relay stores it with
  // the registration and copies it into every push it forwards: encrypted for
  // the browser in a Web Push payload, readable to Google and Apple in the FCM
  // and APNs payloads of the native apps. It is not part of the relay's
  // /metrics.
  accountLabel?: string;
  // Destroy the recorded server-side subscription and create a brand-new one
  // instead of refreshing the existing record's expiry. Stalwart binds the set
  // of accounts a subscription fans out to at creation time, so a subscription
  // that outlives a permission change keeps pushing for mailboxes the user can
  // no longer read - recreating is the only client-side remedy (#841).
  forceRecreate?: boolean;
  // For a re-sync: stop if another tab turned push off while this waited its turn.
  onlyIfStillOn?: boolean;
  // Scope OS push notifications to Inbox-only mail: the login's own
  // pushNotifyInboxOnly (stores/login-notification-filters.ts). Required, not
  // optional: it changes the server-side delivery filter, so every caller
  // must decide explicitly.
  inboxOnly: boolean;
  // The login's muted accounts and folders, its notificationMutes (#1169).
  mutes?: NotificationMutes;
  // This device knows none of the login's own settings (not on screen yet, or
  // its copy could not be read): its subscription keeps the delivery filter it
  // has. Only a new subscription is built from inboxOnly and mutes.
  keepServerFilter?: boolean;
}

export interface EnableWebPushResult {
  subscriptionId: string;
}

export class WebPushUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebPushUnsupportedError';
  }
}

export const PUSH_REGISTRATION_CHANGE = 'bulwark:push-registration-change';

/** A saved opt-in survives a dropped browser subscription while renewal repairs it. */
export function hasStoredPushSubscription(loginId: string, jmapAccountId?: string | null): boolean | null {
  try {
    if (localStorage.getItem(subscriptionIdKey(loginId)) !== null) return true;
    const acct = jmapAccountId ?? loginId;
    if (!acct || !hasUnmovedLegacySync(acct, loginId)) return false;
    const legacy = legacyOwnershipState(acct);
    if (legacy === 'certain') return true;
    if (legacy === 'ambiguous') return null;
    return false;
  } catch {
    // When storage is unavailable, skip onboarding for this load.
    return null;
  }
}

export function isWebPushSupported(): boolean {
  if (typeof window === 'undefined') return false;
  // No service worker is registered in the static Lite build (see
  // components/service-worker-registration.tsx), so push cannot be enabled.
  if (IS_LITE) return false;
  // Electron has the API, but subscribing always fails: it has no push service.
  if (isDesktopApp()) return false;
  return (
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

/** The relay a call names, or the built-in one, without trailing slashes. */
function relayBase(relayBaseUrl: string | undefined): string {
  return (relayBaseUrl ?? DEFAULT_RELAY_BASE_URL).replace(/\/+$/, '');
}

/** Every relay request is built here, so the built-in relay can't be reached in the no-third-party mode (#903). */
function buildRelayUrl(base: string, suffix: string): string {
  if (!relayAllowed(base)) throw new Error('The built-in push relay is off: this server does not contact outside services');
  return base.replace(/\/+$/, '') + suffix;
}

function expiresFromNow(days: number): string {
  // Whole seconds: a fraction of zero isn't allowed (RFC 8620 §1.4).
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function getOrCreateDeviceClientId(loginKey: string, avoid?: string | null): string {
  const key = deviceClientIdKey(loginKey);
  const existing = localStorage.getItem(key);
  if (existing && existing !== avoid) return existing;
  let next = randomHex(16);
  while (avoid && next === avoid) next = randomHex(16);
  localStorage.setItem(key, next);
  return next;
}

function anyOtherAccountHasSubscription(loginKey: string): boolean {
  const skipSub = subscriptionIdKey(loginKey);
  return matchingKeys((key) =>
    key !== skipSub
    && (key.startsWith(SUBSCRIPTION_ID_PREFIX)
      || key.startsWith(LEGACY_SUBSCRIPTION_ID_PREFIX))).length > 0;
}

// A browser that doesn't expose the key it subscribed with counts as a
// mismatch: we can't prove the subscription belongs to this relay.
function sameKey(existing: ArrayBuffer | null | undefined, expected: Uint8Array): boolean {
  if (!existing) return false;
  const bytes = new Uint8Array(existing);
  if (bytes.length !== expected.length) return false;
  return bytes.every((byte, i) => byte === expected[i]);
}

function readPushKey(
  sub: PushSubscription,
  name: 'p256dh' | 'auth',
): string {
  const raw = sub.getKey(name);
  if (!raw) throw new Error(`PushSubscription is missing the ${name} key`);
  // Browsers want application/json over the wire so encode as base64url.
  return bytesToBase64Url(raw);
}

async function fetchVapidPublicKey(relayBaseUrl: string): Promise<string> {
  const res = await fetch(buildRelayUrl(relayBaseUrl, '/api/push/vapid-public-key')).catch((err: unknown) => {
    throw new WebPushStepError('relay', `Could not reach the push relay: ${String(err)}`);
  });
  if (!res.ok) {
    if (res.status === 503) {
      throw new Error('The push relay does not have Web Push configured');
    }
    throw new WebPushStepError('relay', `Failed to fetch VAPID key: ${res.status}`);
  }
  const body = (await res.json()) as { publicKey?: string };
  if (!body.publicKey) throw new Error('Relay returned an empty VAPID key');
  return body.publicKey;
}

async function ensurePermission(): Promise<void> {
  if (Notification.permission === 'granted') return;
  if (Notification.permission === 'denied') {
    throw new WebPushStepError('blocked', 'Notifications are blocked - allow them in browser settings to continue');
  }
  const result = await Notification.requestPermission();
  if (result !== 'granted') {
    // The browser may not support watching permission changes in other panes.
    if (result === 'denied') window.dispatchEvent(new Event(PUSH_REGISTRATION_CHANGE));
    throw new WebPushStepError(result === 'denied' ? 'blocked' : 'not-granted', 'Notification permission was not granted');
  }
}

async function ensureServiceWorker(): Promise<ServiceWorkerRegistration> {
  // The webmail's PWA already registers /sw.js for installability. If it
  // hasn't been picked up yet (e.g. first load), kick it ourselves so the
  // push handler is in place.
  let registration = await navigator.serviceWorker.getRegistration(SW_SCOPE);
  if (!registration) {
    registration = await navigator.serviceWorker.register(serviceWorkerUrl(), { scope: SW_SCOPE });
  }
  await navigator.serviceWorker.ready;
  return registration;
}

async function registerWithRelay(params: {
  relayBaseUrl: string;
  subscriptionId: string;
  // Subset of PushSubscriptionJSON we actually serialise. Inlined so eslint's
  // no-undef rule (which doesn't know about DOM type-only globals) is happy.
  subscription: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  };
  accountLabel?: string;
}): Promise<RelayJmapKeys | null> {
  const { endpoint, keys } = params.subscription;
  if (!endpoint || !keys?.p256dh || !keys?.auth) {
    throw new Error('Browser returned an incomplete PushSubscription');
  }
  // Drop any queued deletion for this id at this relay before sending POST so
  // a later flush (or another tab) cannot remove the record we are creating.
  unqueuePendingRelayDelete(params.relayBaseUrl, params.subscriptionId);
  const res = await fetch(buildRelayUrl(params.relayBaseUrl, '/api/push/register/web'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      subscriptionId: params.subscriptionId,
      subscription: { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } },
      accountLabel: params.accountLabel,
    }),
  }).catch((err: unknown) => {
    throw new WebPushStepError('relay', `Could not reach the push relay: ${String(err)}`);
  });
  if (!res.ok) {
    throw new WebPushStepError('relay', `Relay register failed: ${res.status}`);
  }
  return readRelayJmapKeys(res);
}

/** The relay's view of a subscription - see relayStatusFor. */
export type PushRelayStatus = 'active' | 'inactive' | 'unknown';

/**
 * Ask the relay what it knows about a subscription. `inactive` means the relay
 * recognises the record and it is provably dead - it has never forwarded a push
 * and isn't freshly registered. `unknown` covers everything we cannot vouch for:
 * the relay doesn't recognise the id, an older relay without this endpoint, or a
 * network blip. Callers must treat `unknown` as "leave it alone", never as dead.
 */
async function relayStatusFor(
  relayBaseUrl: string,
  subscriptionId: string,
): Promise<PushRelayStatus> {
  if (!relayBaseUrl || !subscriptionId) return 'unknown';
  try {
    const res = await fetch(
      buildRelayUrl(relayBaseUrl, `/api/push/active/${encodeURIComponent(subscriptionId)}`),
    );
    if (!res.ok) return 'unknown';
    const body = (await res.json()) as { active?: unknown };
    if (body.active === true) return 'active';
    if (body.active === false) return 'inactive';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Returns true ONLY when the relay positively reports a subscription inactive,
 * so we never reap anything we can't confirm is dead. This lets enableWebPush
 * clear its own abandoned attempts - and dead siblings left by cleared site data
 * that regenerated the deviceClientId - without disturbing another live device
 * or the mobile app that shares the account.
 */
async function relayReportsDead(
  relayBaseUrl: string,
  subscriptionId: string,
): Promise<boolean> {
  return (await relayStatusFor(relayBaseUrl, subscriptionId)) === 'inactive';
}

// Stalwart rate-limits PushVerification per account (60 s by default).
const VERIFICATION_RESEND_AFTER_MS = 62_000;
const VERIFICATION_TIMEOUT_MS = 80_000;

/**
 * The relay deletes a record when the push service answers 404 or 410. The browser
 * doesn't get told: it keeps the subscription, and registering that endpoint again
 * only lasts until the next push. Only for the endpoint this account registered:
 * after another account moved the browser on, a missing record means nothing.
 */
async function relayDroppedOurEndpoint(
  loginKey: string,
  relayBaseUrl: string,
  subscriptionId: string,
  endpoint: string,
): Promise<boolean> {
  if (localStorage.getItem(relayBaseKey(loginKey)) !== relayBaseUrl) return false;
  if (localStorage.getItem(endpointKey(loginKey)) !== endpoint) return false;
  try {
    const res = await fetch(buildRelayUrl(relayBaseUrl, `/api/push/active/${encodeURIComponent(subscriptionId)}`));
    if (res.status !== 404) return false;
    // An old relay without this route answers 404 for everything.
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    return body?.error === 'Unknown subscription';
  } catch {
    return false;
  }
}

/** The browser moved to a new endpoint: every other login's relay record has to follow, connected in this tab or not. */
async function moveOtherLogins(loginKey: string, subscription: PushSubscription): Promise<void> {
  const others = Object.entries(await readRelayRegistrations()).filter(([id]) => id !== loginKey);
  for (const [, entry] of others) {
    await registerWithRelay({
      relayBaseUrl: entry.relay,
      subscriptionId: entry.subscriptionId,
      subscription: { endpoint: subscription.endpoint, keys: { p256dh: readPushKey(subscription, 'p256dh'), auth: readPushKey(subscription, 'auth') } },
      accountLabel: entry.accountLabel,
    }).catch(() => undefined);
  }
}

async function pollVerificationCode(
  relayBaseUrl: string,
  subscriptionId: string,
  askAgain: () => Promise<unknown>,
): Promise<string> {
  // If there are leftover unverified subscriptions on the account, our new one
  // queues up behind them, so we wait long enough to clear one verify window.
  //
  // Stalwart hands out the lowest free subscription id, so one destroyed and
  // created again within the window (off and on again, or a retry) gets the same
  // id. It takes that for a repeat and drops the verification for good
  // (push.rs: `verified_id == subscription.id`). Any change to the
  // subscription after the window makes it send one.
  const startedAt = Date.now();
  const timeoutAt = startedAt + VERIFICATION_TIMEOUT_MS;
  let askedAgain = false;
  let delay = 400;
  while (Date.now() < timeoutAt) {
    if (!askedAgain && Date.now() - startedAt >= VERIFICATION_RESEND_AFTER_MS) {
      askedAgain = true;
      await askAgain().catch(() => undefined);
    }
    try {
      const res = await fetch(
        buildRelayUrl(relayBaseUrl, `/api/push/verify/${encodeURIComponent(subscriptionId)}`),
      );
      if (res.ok) {
        const body = (await res.json()) as { verificationCode?: string | null };
        if (body.verificationCode) return body.verificationCode;
      }
    } catch {
      // A blip on the way to the relay; the code is still coming.
    }
    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(delay * 1.5, 2000);
  }
  throw new WebPushStepError('verification-timeout', 'Timed out waiting for PushVerification from the JMAP server');
}

// Push the subscription's expiry forward and re-sync `types` / the delivery
// filter when they drift. Resolves to false when the server refused the
// update with a SetError (the subscription is gone, or no narrower map is
// accepted), which the caller answers with a replacement; otherwise to the
// emailPush map the update installed (null when it left the filter alone).
// Every other failure - the network, a timeout, rate limiting, a method-level
// error - says nothing about the subscription and is thrown.
async function refreshSubscriptionExpires(
  client: IJMAPClient,
  sub: {
    id: string;
    expires: string | null;
    types: string[] | null;
    emailPush?: Record<string, EmailPushConfig> | null;
  },
  // null when the server has no emailPush support - leave the property alone.
  desiredEmailPush: Record<string, EmailPushConfig> | null,
): Promise<false | { emailPush: Record<string, EmailPushConfig> | null }> {
  const desiredTypes = refreshTypes(sub.types, desiredEmailPush);
  const typesNeedUpdate = !sameTypes(sub.types, desiredTypes);
  // Also re-sync the delivery filter: a subscription created before this
  // client learned about emailPush has none, and the Junk mailbox id can
  // change under us.
  const emailPushNeedsUpdate = desiredEmailPush !== null && !sameEmailPush(sub.emailPush, desiredEmailPush);
  if (!typesNeedUpdate && !emailPushNeedsUpdate && sub.expires) {
    const remainingMs = new Date(sub.expires).getTime() - Date.now();
    const thresholdMs = SUBSCRIPTION_REFRESH_THRESHOLD_DAYS * 24 * 60 * 60 * 1000;
    if (Number.isFinite(remainingMs) && remainingMs > thresholdMs) return { emailPush: null };
  }
  const patch: { expires?: string; types?: string[] } = {
    expires: expiresFromNow(SUBSCRIPTION_EXPIRES_DAYS),
  };
  if (typesNeedUpdate) patch.types = [...desiredTypes];
  try {
    const { emailPush } = await writeWithEmailPush(
      client,
      emailPushNeedsUpdate ? desiredEmailPush : null,
      (filter) => client.updatePushSubscription(sub.id, filter ? { ...patch, emailPush: filter } : patch),
    );
    return { emailPush };
  } catch (err) {
    if (isJmapSetError(err)) return false;
    throw err;
  }
}

// Another tab may be on the same steps, and the relay and the server only know
// one registration per device: one tab would reap the subscription the other is
// verifying. Tabs take turns, in every browser that has Web Locks. Whoever comes
// second finds the first one's work and only refreshes it.
function oneTabAtATime<T>(run: () => Promise<T>): Promise<T> {
  const limited = () => withTimeout(run(), PUSH_SETUP_LIMIT_MS,
    () => new WebPushStepError('verification-timeout', 'Push setup took too long'));
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  return locks ? locks.request('bulwark-web-push', limited) as Promise<T> : limited();
}

// A worker that never gets ready or a subscribe() that never answers would hold up
// every tab and every login, for good. Verification alone can take 80 s.
const PUSH_SETUP_LIMIT_MS = 120_000;

interface InternalEnableWebPushResult extends EnableWebPushResult {
  legacyCleanupIncomplete?: boolean;
  abortedBySignOut?: boolean;
}

interface SignOutFence {
  globalGen: number;
  loginGen: number;
  hadRegistryEntry: boolean;
  hadStoreEntry: boolean;
}

function captureSignOutFence(loginKey: string): SignOutFence {
  return {
    globalGen: globalSignOutGen,
    loginGen: loginSignOutGen.get(loginKey) ?? 0,
    hadRegistryEntry: registryHasLogin(loginKey),
    hadStoreEntry: useAccountStore.getState?.()?.accounts.some((a) => a.id === loginKey) ?? false,
  };
}

async function enableWebPushInternal(
  params: EnableWebPushParams,
): Promise<InternalEnableWebPushResult> {
  if (!isWebPushSupported()) {
    throw new WebPushUnsupportedError(
      'This browser does not support Web Push. On iOS the site needs to be installed to the home screen.',
    );
  }

  const relayBaseUrl = relayBase(params.relayBaseUrl);
  if (!relayBaseUrl) throw new Error('relayBaseUrl is required');

  const loginKey = pushLoginKey(params.client, params.loginId);
  const fence = captureSignOutFence(loginKey);

  // Outside the lock: the browser's question must come with the user's click.
  await ensurePermission();
  return oneTabAtATime(() => enableWebPushForThisTab(params, relayBaseUrl, fence));
}

export async function enableWebPush(
  params: EnableWebPushParams,
): Promise<EnableWebPushResult> {
  const { subscriptionId } = await enableWebPushInternal(params);
  return { subscriptionId };
}

async function enableWebPushForThisTab(
  params: EnableWebPushParams,
  relayBaseUrl: string,
  fence: SignOutFence,
): Promise<InternalEnableWebPushResult> {
  const jmapAccountId = params.client.getAccountId();
  const loginKey = pushLoginKey(params.client, params.loginId);
  const hadV2AtStart = localStorage.getItem(subscriptionIdKey(loginKey)) !== null;
  const legacyTag = await legacyTagFor(jmapAccountId);
  const unmovedLegacy = legacyTag !== null && !readLegacyMoved(jmapAccountId, legacyTag).has(loginKey);
  const v1DeviceId = legacyTag !== null ? localStorage.getItem(LEGACY_DEVICE_CLIENT_ID_PREFIX + jmapAccountId) : null;
  const v1SubId = unmovedLegacy ? localStorage.getItem(LEGACY_SUBSCRIPTION_ID_PREFIX + jmapAccountId) : null;
  const hasV2 = hadV2AtStart;

  let writtenDeviceClientId: string | null = null;
  let finishingLegacyOurselves = false;
  const abortedBySignOut = (): boolean => {
    if (globalSignOutGen !== fence.globalGen) return true;
    if ((loginSignOutGen.get(loginKey) ?? 0) !== fence.loginGen) return true;
    if (fence.hadRegistryEntry && !registryHasLogin(loginKey)) return true;
    if (fence.hadStoreEntry && !useAccountStore.getState?.()?.accounts.some((a) => a.id === loginKey)) return true;
    if (params.onlyIfStillOn && hadV2AtStart && localStorage.getItem(subscriptionIdKey(loginKey)) === null) return true;
    if (!finishingLegacyOurselves && params.onlyIfStillOn && !hadV2AtStart && unmovedLegacy && !hasUnmovedLegacySync(jmapAccountId, loginKey)) return true;
    if (writtenDeviceClientId !== null && localStorage.getItem(deviceClientIdKey(loginKey)) !== writtenDeviceClientId) return true;
    return false;
  };
  const rollbackAborted = async (opts: { serverSubId?: string; deviceId?: string } = {}): Promise<InternalEnableWebPushResult> => {
    const currentDev = localStorage.getItem(deviceClientIdKey(loginKey));
    const replacedByNewLogin = currentDev !== null && writtenDeviceClientId !== null && currentDev !== writtenDeviceClientId;
    if (!replacedByNewLogin) {
      clearLoginLocalKeys(loginKey);
      await forgetRelayRegistration(loginKey);
    }
    if (opts.serverSubId) {
      await params.client.destroyPushSubscription(opts.serverSubId).catch(() => undefined);
    }
    if (opts.deviceId && !(await deviceInUseAtRelay(relayBaseUrl, opts.deviceId))) {
      queuePendingRelayDelete(relayBaseUrl, opts.deviceId);
      if (await dropRelayRecord(relayBaseUrl, opts.deviceId)) {
        unqueuePendingRelayDelete(relayBaseUrl, opts.deviceId);
      }
    }
    return { subscriptionId: '', abortedBySignOut: true };
  };

  if (abortedBySignOut()) return { subscriptionId: '', abortedBySignOut: true };

  let preListedSubs: Awaited<ReturnType<IJMAPClient['listPushSubscriptions']>> | null = null;
  if (params.onlyIfStillOn && !hasV2) {
    if (!unmovedLegacy) return { subscriptionId: '' };
    // Before creating anything for a login with no v2 registration yet, verify
    // it actually had notifications on under v1 rather than stealing another
    // server's v1 keys while this login had notifications off.
    preListedSubs = await params.client.listPushSubscriptions();
    if (abortedBySignOut()) return { subscriptionId: '', abortedBySignOut: true };
    const serverHoldsLegacy = !!v1DeviceId && preListedSubs.some((s) => s.deviceClientId === v1DeviceId);
    if (!serverHoldsLegacy) {
      let hadLegacyPush = false;
      if (v1SubId !== null) {
        const certain = legacyOwnershipState(jmapAccountId) === 'certain';
        const v1RelayEntry = (await readRelayRegistrations())[jmapAccountId];
        if (abortedBySignOut()) return { subscriptionId: '', abortedBySignOut: true };
        const cachedLabel = v1RelayEntry?.accountLabel?.toLowerCase() ?? '';
        const thisName = (params.accountLabel || safeUsername(params.client) || '').toLowerCase();
        if (cachedLabel) {
          if (thisName && cachedLabel === thisName) {
            const accounts = useAccountStore.getState?.()?.accounts ?? [];
            const sharedLabel = accounts.filter((a) => a.username.toLowerCase() === cachedLabel).length > 1;
            hadLegacyPush = certain || !sharedLabel;
          }
        } else {
          hadLegacyPush = certain;
        }
      }
      if (!hadLegacyPush) {
        if (abortedBySignOut()) return { subscriptionId: '', abortedBySignOut: true };
        const knownAccounts = new Map([[loginKey, jmapAccountId]]);
        recordLegacyMoved(jmapAccountId, legacyTag!, loginKey);
        const outcome = await retireLegacyIfDone(jmapAccountId, { knownAccounts });
        let legacyCleanupIncomplete = outcome === 'failed';
        if (hasLegacyPushRegistrations() && !abortedBySignOut()) {
          const extra = await retireAllDoneLegacy({ knownAccounts, skipAccountId: jmapAccountId });
          if (extra.failedAny) legacyCleanupIncomplete = true;
        }
        return { subscriptionId: '', legacyCleanupIncomplete };
      }
    }
  }
  const registration = await ensureServiceWorker();

  const vapidPublicKey = await fetchVapidPublicKey(relayBaseUrl);
  if (abortedBySignOut()) return { subscriptionId: '', abortedBySignOut: true };

  // Reuse an existing browser PushSubscription when possible - resubscribing
  // with the same VAPID key produces the same endpoint, but the call still
  // costs a network round-trip the user can feel.
  //
  // Only reuse it if it was made with THIS relay's key. A subscription is
  // bound to the VAPID key it was created with, so one left over from another
  // relay (or from before this relay rotated its keys) is rejected by the push
  // service on every send - Mozilla answers 401 "VAPID public key mismatch" -
  // while isWebPushEnabled keeps reporting push as on.
  // PushManager.subscribe wants the key as a BufferSource.
  const applicationServerKey = base64UrlToBytes(vapidPublicKey);
  // A stale or broken local record makes Firefox reject the lookup itself with
  // `AbortError: Error retrieving push subscription`, which would abort the
  // whole enable. There is nothing to reuse in that case, so carry on to
  // subscribe() and let its own error surface if the push service is really
  // unreachable.
  let pushSubscription = await registration.pushManager.getSubscription().catch(() => null);
  if (abortedBySignOut()) return { subscriptionId: '', abortedBySignOut: true };
  if (
    pushSubscription
    && !sameKey(pushSubscription.options?.applicationServerKey, applicationServerKey)
  ) {
    // An unsubscribe that fails leaves the old record in place; subscribing
    // with the right key is what matters, so don't abort the enable for it.
    await pushSubscription.unsubscribe().catch(() => undefined);
    pushSubscription = null;
  }
  if (abortedBySignOut()) return { subscriptionId: '', abortedBySignOut: true };
  const deviceClientId = getOrCreateDeviceClientId(loginKey, v1DeviceId);
  writtenDeviceClientId = deviceClientId;
  let endpointGivenUp = false;
  if (pushSubscription && await relayDroppedOurEndpoint(loginKey, relayBaseUrl, deviceClientId, pushSubscription.endpoint)) {
    if (abortedBySignOut()) return rollbackAborted();
    await pushSubscription.unsubscribe().catch(() => undefined);
    pushSubscription = null;
    endpointGivenUp = true;
    // The other logins' records point at the old endpoint: their turn comes too.
    lastResync.clear();
  }
  if (!pushSubscription) {
    if (abortedBySignOut()) return rollbackAborted();
    pushSubscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    });
    if (endpointGivenUp) await moveOtherLogins(loginKey, pushSubscription);
  }
  if (abortedBySignOut()) return rollbackAborted();

  const relayJmapKeys = await registerWithRelay({
    relayBaseUrl,
    subscriptionId: deviceClientId,
    subscription: {
      endpoint: pushSubscription.endpoint,
      keys: {
        p256dh: readPushKey(pushSubscription, 'p256dh'),
        auth: readPushKey(pushSubscription, 'auth'),
      },
    },
    accountLabel: params.accountLabel,
  });
  if (abortedBySignOut()) return rollbackAborted({ deviceId: deviceClientId });
  localStorage.setItem(endpointKey(loginKey), pushSubscription.endpoint);
  await keepRelayRegistration(loginKey, {
    relay: relayBaseUrl,
    subscriptionId: deviceClientId,
    ...(params.accountLabel ? { accountLabel: params.accountLabel } : {}),
  }, vapidPublicKey);
  if (abortedBySignOut()) return rollbackAborted({ deviceId: deviceClientId });

  // Reuse the JMAP-side PushSubscription if the server still has it, just
  // refreshing the expiry so it doesn't time out between sessions. With
  // forceRecreate we replace it instead: the account set a Stalwart
  // subscription fans out to is fixed at creation time, so refreshing
  // `expires` carries stale permissions forward and only a new record picks up
  // revoked shared-mailbox access (#841). Either way the old record keeps
  // delivering until its replacement is verified, so a replacement the server
  // refuses never leaves the browser without push.
  //
  // A failed listing ends the run here: taken for "the server has no
  // subscription", it would drop the key of a working registration and push
  // would read as off from then on.
  const existingSubs = preListedSubs ?? await params.client.listPushSubscriptions();
  if (abortedBySignOut()) return rollbackAborted({ deviceId: deviceClientId });
  localStorage.removeItem(STALE_EMAIL_PUSH_REFUSED_PREFIX + jmapAccountId);
  const subIdKey = subscriptionIdKey(loginKey);
  const storedServerId = localStorage.getItem(subIdKey);
  // By device too: Stalwart gives the id of an expired subscription to the next
  // one, which may be another device's.
  const match = storedServerId
    ? existingSubs.find((s) => s.id === storedServerId && s.deviceClientId === deviceClientId)
    : undefined;
  const legacyMatch = !match && unmovedLegacy && v1DeviceId
    ? existingSubs.find((s) => s.deviceClientId === v1DeviceId)
    : undefined;
  const keptEmailPush = params.keepServerFilter ? (match?.emailPush ?? legacyMatch?.emailPush ?? null) : null;
  const emailPush = serverSupportsEmailPush(params.client)
    ? keptEmailPush ?? await buildEmailPushConfig(params.client, params.inboxOnly, params.mutes)
    : null;
  if (abortedBySignOut()) return rollbackAborted({ deviceId: deviceClientId });
  let replacedServerId: string | null = null;
  const storedSubKeys = readStoredSubscriptionKeys(loginKey);
  if (storedServerId) {
    if (match) {
      // Made with EmailDelivery before the empty list was tried in this browser.
      const emptyTypesUntried = emailPush !== null
        && sameTypes(match.types, PUSH_TYPES)
        && !localStorage.getItem(emptyTypesTriedKey(loginKey));
      // An encrypted subscription is tied to the relay key it was created with.
      const keysMismatch = storedSubKeys !== null && !sameRelayJmapKeys(storedSubKeys, relayJmapKeys);
      if (!params.forceRecreate && !emptyTypesUntried && !keysMismatch) {
        const refreshed = await refreshSubscriptionExpires(params.client, match, emailPush);
        if (abortedBySignOut()) return rollbackAborted({ deviceId: deviceClientId });
        if (refreshed) {
          // Unless it moved, which goes the other way, this is where it lives.
          if (!localStorage.getItem(relayBaseKey(loginKey))) localStorage.setItem(relayBaseKey(loginKey), relayBaseUrl);
          let legacyCleanupIncomplete = false;
          const hasLegacySubHere = !!v1DeviceId && v1DeviceId !== deviceClientId
            && existingSubs.some((s) => s.id !== storedServerId && s.deviceClientId === v1DeviceId);
          if (unmovedLegacy || hasLegacySubHere) {
            finishingLegacyOurselves = true;
            const moveOk = await finishLegacyMoveForLogin(
              params.client, loginKey, jmapAccountId, deviceClientId, storedServerId, existingSubs, abortedBySignOut,
            );
            if (!moveOk) legacyCleanupIncomplete = true;
          }
          if (abortedBySignOut()) return rollbackAborted({ deviceId: deviceClientId });
          if (hasLegacyPushRegistrations()) {
            const extra = await retireAllDoneLegacy({
              knownAccounts: new Map([[loginKey, jmapAccountId]]),
              skipAccountId: (unmovedLegacy || hasLegacySubHere) ? jmapAccountId : undefined,
            });
            if (extra.failedAny) legacyCleanupIncomplete = true;
          }
          return { subscriptionId: storedServerId, legacyCleanupIncomplete };
        }
      }
      // The server refused the refresh, the caller asked for a fresh record,
      // or the record still has EmailDelivery: create a replacement below and
      // destroy this one once the replacement is verified.
      replacedServerId = storedServerId;
    }
    // When the server no longer has it (expired, or revoked elsewhere), the
    // stored id stays until the replacement is verified below: it is
    // what tells resyncWebPush this login opted in, so dropping it here
    // would end recovery for good after one interrupted attempt.
  }

  // Reap leftover subscriptions that would otherwise starve the new one's
  // verification. Stalwart emits only one PushVerification per account per
  // ~60s, and every leftover takes one of the account's places. We can't read a subscription's
  // verified state or URL over JMAP (Stalwart hides both), only its
  // deviceClientId, so we decide what's safe to remove like this:
  //   - same deviceClientId as ours: a previous attempt from THIS browser,
  //     always safe to reap.
  //   - legacy v1DeviceId we are moving off: kept untouched until our new
  //     subscription is verified below, so a failed setup never drops it.
  //   - a different deviceClientId: could be another live device or the mobile
  //     app on this account. Ask the relay whether it's still alive and only
  //     reap the ones it confirms are dead. Anything live - or anything the
  //     relay can't vouch for (a different relay, a non-Bulwark client, a
  //     network blip) - is left untouched.
  for (const s of existingSubs) {
    if (abortedBySignOut()) return rollbackAborted({ deviceId: deviceClientId });
    if (s.id === replacedServerId) continue;
    if (v1DeviceId && s.deviceClientId === v1DeviceId) continue;
    if (s.deviceClientId === deviceClientId) {
      await params.client.destroyPushSubscription(s.id).catch(() => undefined);
      continue;
    }
    if (await relayReportsDead(relayBaseUrl, s.deviceClientId)) {
      await params.client.destroyPushSubscription(s.id).catch(() => undefined);
    }
  }
  if (abortedBySignOut()) return rollbackAborted({ deviceId: deviceClientId });
  if (emailPush !== null) localStorage.setItem(emptyTypesTriedKey(loginKey), '1');

  // Empty only when the filter covers every account the subscription fans out
  // to: one left out of the map gets its mail as an EmailDelivery state change.
  const typesFor = (filter: Record<string, EmailPushConfig> | null): string[] =>
    emailPush !== null && filter === emailPush ? [] : [...PUSH_TYPES];
  const create = () => createSubscriptionWithKeyFallback({
    loginKey,
    relayKeys: relayJmapKeys,
    createOnce: (keys) => writeWithEmailPush(params.client, emailPush, (filter) =>
      params.client.createPushSubscription({
        deviceClientId,
        url: buildRelayUrl(relayBaseUrl, `/api/push/jmap/${encodeURIComponent(deviceClientId)}`),
        types: typesFor(filter),
        expires: expiresFromNow(SUBSCRIPTION_EXPIRES_DAYS),
        ...(filter ? { emailPush: filter } : {}),
        ...(keys ? { keys } : {}),
      }),
    ),
  });
  let created: Awaited<ReturnType<typeof create>>;
  try {
    created = await create();
  } catch (err) {
    // Stalwart caps the subscriptions of an account (15 by default) and counts
    // the one being replaced, so at the cap Re-register could never create
    // its replacement. The user asked for a new record: free the old one's
    // place and try once more. Should that fail too, push is off and the
    // error says why.
    if (abortedBySignOut()) return rollbackAborted({ deviceId: deviceClientId });
    if (!params.forceRecreate || !replacedServerId || jmapErrorType(err) !== 'overQuota') throw err;
    await params.client.destroyPushSubscription(replacedServerId);
    if (abortedBySignOut()) return rollbackAborted({ deviceId: deviceClientId });
    localStorage.removeItem(subIdKey);
    writeStoredSubscriptionKeys(loginKey, null);
    replacedServerId = null;
    try {
      created = await create();
    } catch (retryErr) {
      if (abortedBySignOut()) return rollbackAborted({ deviceId: deviceClientId });
      throw retryErr;
    }
  }
  const serverAssignedId = created.created.result;
  const { usedKeys } = created;
  if (abortedBySignOut()) return rollbackAborted({ serverSubId: serverAssignedId, deviceId: deviceClientId });
  writeRequiresKeys(loginKey, usedKeys !== null);

  try {
    const verificationCode = await pollVerificationCode(relayBaseUrl, deviceClientId, () =>
      params.client.updatePushSubscription(serverAssignedId, { expires: expiresFromNow(SUBSCRIPTION_EXPIRES_DAYS) }),
    );
    if (abortedBySignOut()) return rollbackAborted({ serverSubId: serverAssignedId, deviceId: deviceClientId });
    await params.client.verifyPushSubscription(serverAssignedId, verificationCode);
  } catch (err) {
    // Unverified, it never delivers anything, takes up one of the account's
    // places and stands in the way of the next verification.
    await params.client.destroyPushSubscription(serverAssignedId).catch(() => undefined);
    if (abortedBySignOut()) return rollbackAborted({ deviceId: deviceClientId });
    throw err;
  }
  if (abortedBySignOut()) return rollbackAborted({ serverSubId: serverAssignedId, deviceId: deviceClientId });
  const previousRelay = localStorage.getItem(relayBaseKey(loginKey));
  localStorage.setItem(subIdKey, serverAssignedId);
  writeStoredSubscriptionKeys(loginKey, usedKeys);
  // Storage events only reach other windows. Settings may be a tab in this one.
  window.dispatchEvent(new Event(PUSH_REGISTRATION_CHANGE));
  localStorage.setItem(relayBaseKey(loginKey), relayBaseUrl);
  if (replacedServerId) {
    await params.client.destroyPushSubscription(replacedServerId).catch(() => undefined);
  }
  // Moved: the old relay would otherwise keep this browser's endpoint for 90 days.
  if (previousRelay && previousRelay !== relayBaseUrl) {
    if (!(await dropRelayRecord(previousRelay, deviceClientId))) {
      queuePendingRelayDelete(previousRelay, deviceClientId);
    }
  }
  if (abortedBySignOut()) return rollbackAborted({ serverSubId: serverAssignedId, deviceId: deviceClientId });
  let legacyCleanupIncomplete = false;
  const hasLegacySubHere = !!v1DeviceId && v1DeviceId !== deviceClientId
    && existingSubs.some((s) => s.id !== serverAssignedId && s.deviceClientId === v1DeviceId);
  if (unmovedLegacy || hasLegacySubHere) {
    finishingLegacyOurselves = true;
    const moveOk = await finishLegacyMoveForLogin(
      params.client, loginKey, jmapAccountId, deviceClientId, serverAssignedId, existingSubs, abortedBySignOut,
    );
    if (!moveOk) legacyCleanupIncomplete = true;
  }
  if (abortedBySignOut()) return rollbackAborted({ serverSubId: serverAssignedId, deviceId: deviceClientId });
  if (hasLegacyPushRegistrations()) {
    const extra = await retireAllDoneLegacy({
      knownAccounts: new Map([[loginKey, jmapAccountId]]),
      skipAccountId: (unmovedLegacy || hasLegacySubHere) ? jmapAccountId : undefined,
    });
    if (extra.failedAny) legacyCleanupIncomplete = true;
  }

  return { subscriptionId: serverAssignedId, legacyCleanupIncomplete };
}

export interface DisableWebPushParams {
  client: IJMAPClient;
  loginId?: string;
  relayBaseUrl?: string;
}

/** Nothing is sent to a relay that may not be used, such as the built-in one in the no-third-party mode. */
async function dropRelayRecord(relayBaseUrl: string, deviceClientId: string): Promise<boolean> {
  if (!relayBaseUrl || !relayAllowed(relayBaseUrl)) return true;
  try {
    const res = await fetch(
      buildRelayUrl(relayBaseUrl, `/api/push/register/${encodeURIComponent(deviceClientId)}`),
      { method: 'DELETE' },
    );
    return res.ok || res.status === 404;
  } catch {
    return false;
  }
}

// Teardown: clear the JMAP subscription, the relay mapping, and (only when no
// other logins still need it) the browser-wide PushSubscription. A failed step
// doesn't stop the others, and the browser always ends up "disabled" locally, so
// a later page load won't bring push back. But a server or relay that couldn't be
// told keeps pinging this browser for days, so the caller hears about it at the end.
export function disableWebPush(params: DisableWebPushParams): Promise<void> {
  // Read now: a client signing out loses it while this waits its turn.
  const jmapAccountId = params.client.getAccountId();
  const loginKey = pushLoginKey(params.client, params.loginId);
  return oneTabAtATime(() => disableWebPushForThisTab(params, loginKey, jmapAccountId));
}

async function disableWebPushForThisTab(
  params: DisableWebPushParams,
  loginKey: string,
  jmapAccountId: string,
  opts: { forgetLogin?: boolean } = {},
): Promise<void> {
  const relayBaseUrl = relayBase(params.relayBaseUrl);

  const subIdKey = subscriptionIdKey(loginKey);
  const devIdKey = deviceClientIdKey(loginKey);

  const storedServerId = localStorage.getItem(subIdKey);
  const deviceClientId = localStorage.getItem(devIdKey);
  const registeredWith = localStorage.getItem(relayBaseKey(loginKey));
  const legacyTag = await legacyTagFor(jmapAccountId);
  const unmovedLegacy = legacyTag !== null && !readLegacyMoved(jmapAccountId, legacyTag).has(loginKey);
  const v1DeviceId = legacyTag !== null ? localStorage.getItem(LEGACY_DEVICE_CLIENT_ID_PREFIX + jmapAccountId) : null;
  const v1SubId = unmovedLegacy ? localStorage.getItem(LEGACY_SUBSCRIPTION_ID_PREFIX + jmapAccountId) : null;

  // Destroy every subscription the server holds for this device, not just the
  // id we happen to have recorded. A destroy that lost its round-trip, a failed
  // enable, or site data cleared between sessions can leave a registration this
  // client no longer tracks - and Stalwart keeps fanning StateChanges out to it
  // until it expires, so "disable" has to mean gone (#841).
  const failed: string[] = [];
  const idsToDestroy = new Set<string>();
  const deviceIdsToMatch = new Set<string>();
  if (deviceClientId) deviceIdsToMatch.add(deviceClientId);
  if (v1DeviceId) deviceIdsToMatch.add(v1DeviceId);
  // The stored id alone can have gone to another device since (Stalwart reuses them).
  if (storedServerId && !deviceClientId) idsToDestroy.add(storedServerId);
  if (v1SubId && !v1DeviceId && legacyOwnershipState(jmapAccountId) === 'certain') idsToDestroy.add(v1SubId);
  if (deviceIdsToMatch.size > 0) {
    const existingSubs = await params.client.listPushSubscriptions().catch(() => {
      failed.push('listing the subscriptions');
      return [];
    });
    for (const s of existingSubs) {
      if (deviceIdsToMatch.has(s.deviceClientId)) idsToDestroy.add(s.id);
    }
  }
  for (const id of idsToDestroy) {
    await params.client.destroyPushSubscription(id).catch(() => {
      failed.push('destroying a subscription');
    });
  }
  if (opts.forgetLogin) {
    clearLoginLocalKeys(loginKey);
    lastResync.delete(loginKey);
  } else {
    localStorage.removeItem(subIdKey);
    localStorage.removeItem(relayBaseKey(loginKey));
    localStorage.removeItem(endpointKey(loginKey));
    clearLoginJmapKeys(loginKey);
  }
  await forgetRelayRegistration(loginKey);

  if (deviceClientId) {
    // The relay this device registered with can differ from the current choice.
    for (const relay of new Set([registeredWith ?? relayBaseUrl, relayBaseUrl])) {
      if (!(await dropRelayRecord(relay, deviceClientId))) {
        queuePendingRelayDelete(relay, deviceClientId);
        failed.push('dropping the relay record');
      }
    }
  }
  // When signing out, also retire any legacy v1 entry that no other login needs.
  // When staying signed in and turning push off, record this login as done with
  // v1 so its next renewal does not re-enable push from v1.
  const knownAccounts = new Map([[loginKey, jmapAccountId]]);
  if (legacyTag !== null) {
    recordLegacyMoved(jmapAccountId, legacyTag, loginKey);
    const outcome = await retireLegacyIfDone(jmapAccountId, {
      leavingLoginKey: opts.forgetLogin ? loginKey : undefined,
      knownAccounts,
      forceLocalCleanup: true,
    });
    if (outcome === 'failed') failed.push('dropping the relay record');
  }
  if (opts.forgetLogin && hasLegacyPushRegistrations()) {
    const extra = await retireAllDoneLegacy({
      leavingLoginKey: loginKey,
      knownAccounts,
      forceLocalCleanup: true,
      skipAccountId: legacyTag !== null ? jmapAccountId : undefined,
    });
    if (extra.failedAny) failed.push('dropping the relay record');
  }

  // The browser-wide PushSubscription is shared by every login on this
  // origin, so only tear it down if no other login is still using it.
  if (
    !anyOtherAccountHasSubscription(loginKey)
    && typeof navigator !== 'undefined'
    && 'serviceWorker' in navigator
  ) {
    const registration = await navigator.serviceWorker.getRegistration(SW_SCOPE);
    // Firefox rejects the lookup when its local record is stale; there is nothing to end then.
    const sub = await registration?.pushManager.getSubscription().catch(() => null);
    if (sub) await sub.unsubscribe().catch(() => undefined);
  }

  if (failed.length > 0) {
    throw new WebPushStepError('teardown', `Push is off in this browser, but ${failed.join(' and ')} failed`);
  }
}

/**
 * A login is signing out or being removed: read what is needed, clear its
 * local keys and cached registration before waiting on any lock or network
 * call, and then tear down the server subscription and relay record.
 */
export async function endWebPushForSignOut(client: IJMAPClient, loginId?: string): Promise<void> {
  let jmapAccountId: string;
  try {
    jmapAccountId = client.getAccountId();
  } catch {
    if (loginId) await dropWebPushRegistrationForLogin(loginId);
    return;
  }
  const loginKey = pushLoginKey(client, loginId);
  if (!loginKey || typeof localStorage === 'undefined') return;

  // 1. Read local state and clear this login's keys synchronously before any
  //    await, lock, or network call so an early navigation leaves no address.
  bumpLoginSignOut(loginKey);
  const storedServerId = localStorage.getItem(subscriptionIdKey(loginKey));
  const deviceClientId = localStorage.getItem(deviceClientIdKey(loginKey));
  const registeredWith = localStorage.getItem(relayBaseKey(loginKey));
  const v1BaseTag = legacyTagOf(jmapAccountId);
  const v1DeviceId = v1BaseTag !== null ? localStorage.getItem(LEGACY_DEVICE_CLIENT_ID_PREFIX + jmapAccountId) : null;
  const v1SubId = v1BaseTag !== null ? localStorage.getItem(LEGACY_SUBSCRIPTION_ID_PREFIX + jmapAccountId) : null;
  const v1Certain = legacyOwnershipState(jmapAccountId) === 'certain';
  const hasOwn = storedServerId !== null;
  const hadUnmovedV1Sync = v1BaseTag !== null && hasUnmovedLegacySync(jmapAccountId, loginKey);

  clearLoginLocalKeys(loginKey);
  lastResync.delete(loginKey);

  const pendingRelayPairs: Array<{ relay: string; deviceId: string }> = [];
  const ownRelay = registeredWith ?? (deviceClientId ? relayBase(undefined) : '');
  if (deviceClientId && ownRelay) {
    queuePendingRelayDelete(ownRelay, deviceClientId);
    pendingRelayPairs.push({ relay: ownRelay, deviceId: deviceClientId });
  }

  // 2. Clear the cached registration and retire any completed legacy entries
  //    locally before any network call.
  const v1RelayEntry = v1BaseTag !== null ? (await readRelayRegistrations())[jmapAccountId] : undefined;
  const legacyTag = v1BaseTag !== null
    ? `${v1BaseTag}\0${v1RelayEntry && v1RelayEntry.perLogin !== true && typeof v1RelayEntry.accountLabel === 'string' ? v1RelayEntry.accountLabel.toLowerCase() : ''}`
    : null;
  const hasLegacy = legacyTag !== null && !readLegacyMoved(jmapAccountId, legacyTag).has(loginKey);
  await forgetRelayRegistration(loginKey);

  const knownAccounts = new Map([[loginKey, jmapAccountId]]);
  let retiredLegacy = false;
  if (legacyTag !== null) {
    recordLegacyMoved(jmapAccountId, legacyTag, loginKey);
    const v1Res = await retireLegacyLocal(jmapAccountId, { leavingLoginKey: loginKey, knownAccounts });
    if (v1Res.retired) retiredLegacy = true;
    if (v1Res.relay && v1Res.deviceId) {
      pendingRelayPairs.push({ relay: v1Res.relay, deviceId: v1Res.deviceId });
    }
  }
  if (hasLegacyPushRegistrations()) {
    const extra = await retireAllDoneLegacyLocal({
      leavingLoginKey: loginKey,
      knownAccounts,
      skipAccountId: legacyTag !== null ? jmapAccountId : undefined,
    });
    if (extra.retiredAny) retiredLegacy = true;
    pendingRelayPairs.push(...extra.relayPairs);
  }

  // 3. Unsubscribe the browser subscription if no login still needs it, then
  //    do the best-effort network teardown.
  if (
    (hasOwn || hasLegacy || hadUnmovedV1Sync || retiredLegacy)
    && !anyOtherAccountHasSubscription(loginKey)
    && typeof navigator !== 'undefined'
    && 'serviceWorker' in navigator
  ) {
    const registration = await navigator.serviceWorker.getRegistration(SW_SCOPE);
    const sub = await registration?.pushManager.getSubscription().catch(() => null);
    if (sub) await sub.unsubscribe().catch(() => undefined);
  }

  if (hasOwn || hasLegacy || deviceClientId) {
    const idsToDestroy = new Set<string>();
    const deviceIdsToMatch = new Set<string>();
    if (deviceClientId) deviceIdsToMatch.add(deviceClientId);
    if (v1DeviceId) deviceIdsToMatch.add(v1DeviceId);
    if (storedServerId && !deviceClientId) idsToDestroy.add(storedServerId);
    if (v1SubId && !v1DeviceId && v1Certain) idsToDestroy.add(v1SubId);
    if (deviceIdsToMatch.size > 0) {
      const existingSubs = await client.listPushSubscriptions().catch(() => []);
      for (const s of existingSubs) {
        if (deviceIdsToMatch.has(s.deviceClientId)) idsToDestroy.add(s.id);
      }
    }
    for (const id of idsToDestroy) {
      await client.destroyPushSubscription(id).catch(() => undefined);
    }
  }

  for (const { relay, deviceId } of pendingRelayPairs) {
    if (await dropRelayRecord(relay, deviceId)) {
      unqueuePendingRelayDelete(relay, deviceId);
    }
  }
}

/**
 * A login without a live client is leaving (removed offline, wiped, or
 * forgotten): clear its local keys and cached registration first, then drop
 * its relay record without touching any other login's registration.
 */
export async function dropWebPushRegistrationForLogin(
  loginId: string,
  opts: { lockTimeoutMs?: number; skipBrowserUnsubscribe?: boolean } = {},
): Promise<void> {
  if (!loginId || typeof localStorage === 'undefined') return;
  bumpLoginSignOut(loginId);
  const hadOwnSub = localStorage.getItem(subscriptionIdKey(loginId)) !== null;
  const relay = localStorage.getItem(relayBaseKey(loginId));
  const dev = localStorage.getItem(deviceClientIdKey(loginId));
  clearLoginLocalKeys(loginId);
  lastResync.delete(loginId);

  const pendingRelayPairs: Array<{ relay: string; deviceId: string }> = [];
  if (relay && dev) {
    queuePendingRelayDelete(relay, dev);
    pendingRelayPairs.push({ relay, deviceId: dev });
  }

  await forgetRelayRegistration(loginId);
  // Mark this leaving login as done with any remaining legacy v1 entries so
  // signing back in later never revives a pre-sign-out v1 registration.
  for (const key of matchingKeys((k) => k.startsWith(LEGACY_SUBSCRIPTION_ID_PREFIX) || k.startsWith(LEGACY_DEVICE_CLIENT_ID_PREFIX))) {
    const acct = key.startsWith(LEGACY_SUBSCRIPTION_ID_PREFIX)
      ? key.slice(LEGACY_SUBSCRIPTION_ID_PREFIX.length)
      : key.slice(LEGACY_DEVICE_CLIENT_ID_PREFIX.length);
    const tag = await legacyTagFor(acct);
    if (tag !== null) recordLegacyMoved(acct, tag, loginId);
  }
  const extra = await retireAllDoneLegacyLocal({ leavingLoginKey: loginId });
  pendingRelayPairs.push(...extra.relayPairs);

  if (
    !opts.skipBrowserUnsubscribe
    && (hadOwnSub || extra.retiredAny)
    && !anyOtherAccountHasSubscription(loginId)
    && typeof navigator !== 'undefined'
    && 'serviceWorker' in navigator
  ) {
    const registration = await appServiceWorker();
    const browserSub = await registration?.pushManager.getSubscription().catch(() => null);
    await browserSub?.unsubscribe().catch(() => undefined);
  }

  for (const { relay: r, deviceId: d } of pendingRelayPairs) {
    if (await dropRelayRecord(r, d)) {
      unqueuePendingRelayDelete(r, d);
    }
  }
}

/**
 * Nobody stays signed in here. Read all device/relay pairs, clear local keys
 * and cached registrations first so nothing with an address stays behind if
 * the network stalls, then unsubscribe the browser and drop the relay records.
 */
export async function dropAllWebPushRegistrations(): Promise<void> {
  if (typeof localStorage === 'undefined') return;
  bumpGlobalSignOut();
  const pushKeys = matchingKeys((k) => k.startsWith('bulwark.push.'));
  const pairs = new Map<string, { relay: string; deviceId: string }>();
  const recordPair = (device: string | null | undefined, relay: string | null | undefined) => {
    if (device && relay) pairs.set(`${relay}\0${device}`, { relay, deviceId: device });
  };

  for (const key of pushKeys) {
    if (key.startsWith(DEVICE_CLIENT_ID_PREFIX)) {
      const loginKey = key.slice(DEVICE_CLIENT_ID_PREFIX.length);
      recordPair(localStorage.getItem(key), localStorage.getItem(relayBaseKey(loginKey)));
    } else if (key.startsWith(LEGACY_DEVICE_CLIENT_ID_PREFIX)) {
      const accountId = key.slice(LEGACY_DEVICE_CLIENT_ID_PREFIX.length);
      recordPair(localStorage.getItem(key), localStorage.getItem(LEGACY_RELAY_BASE_PREFIX + accountId));
    }
  }
  let hasAnySub = pushKeys.some((k) => k.startsWith(SUBSCRIPTION_ID_PREFIX) || k.startsWith(LEGACY_SUBSCRIPTION_ID_PREFIX));
  for (const { relay, deviceId } of pairs.values()) {
    queuePendingRelayDelete(relay, deviceId);
  }
  if (pushKeys.length > 0) removeKeys((key) => key.startsWith('bulwark.push.'));
  lastResync.clear();

  const relayEntries = await readRelayRegistrations();
  if (Object.keys(relayEntries).length > 0) {
    hasAnySub = true;
    for (const entry of Object.values(relayEntries)) {
      recordPair(entry.subscriptionId, entry.relay);
      if (entry.subscriptionId && entry.relay) queuePendingRelayDelete(entry.relay, entry.subscriptionId);
    }
  }
  await clearRelayRegistrations();

  if (hasAnySub) {
    const registration = await appServiceWorker();
    const sub = await registration?.pushManager.getSubscription().catch(() => null);
    await sub?.unsubscribe().catch(() => undefined);
  }
  for (const { relay, deviceId } of pairs.values()) {
    if (await dropRelayRecord(relay, deviceId)) {
      unqueuePendingRelayDelete(relay, deviceId);
    }
  }
}

export interface PushDevice {
  // The JMAP PushSubscription id - what you destroy to revoke it.
  id: string;
  // Client-chosen id the relay keys its endpoint mapping on.
  deviceClientId: string;
  expires: string | null;
  // True when this registration belongs to the browser you're looking at.
  isThisDevice: boolean;
  relayStatus: PushRelayStatus;
}

/**
 * Every push registration the JMAP server holds for this account, annotated
 * with whether it is this browser and what the relay makes of it.
 *
 * Stalwart hides a subscription's url and verified state from clients, so
 * deviceClientId is the only handle we get. That's enough to spot our own
 * registration and to ask the relay about the rest - but registrations made
 * against a different relay, or by a non-Bulwark client, come back `unknown`
 * rather than dead, and the UI must present them as revocable-but-unclassified.
 */
export async function listPushDevices(params: {
  client: IJMAPClient;
  loginId?: string;
  relayBaseUrl?: string;
}): Promise<PushDevice[]> {
  const relayBaseUrl = relayBase(params.relayBaseUrl);
  const jmapAccountId = params.client.getAccountId();
  const loginKey = pushLoginKey(params.client, params.loginId);
  const thisDeviceClientIds = new Set<string>();
  if (typeof localStorage !== 'undefined') {
    const v2Id = localStorage.getItem(deviceClientIdKey(loginKey));
    if (v2Id) thisDeviceClientIds.add(v2Id);
    if (await hasUnmovedLegacyFor(jmapAccountId, loginKey)) {
      const v1Id = localStorage.getItem(LEGACY_DEVICE_CLIENT_ID_PREFIX + jmapAccountId);
      if (v1Id) thisDeviceClientIds.add(v1Id);
    }
  }

  const subs = await params.client.listPushSubscriptions();
  return Promise.all(
    subs.map(async (s) => ({
      id: s.id,
      deviceClientId: s.deviceClientId,
      expires: s.expires ?? null,
      isThisDevice: thisDeviceClientIds.has(s.deviceClientId),
      relayStatus: await relayStatusFor(relayBaseUrl, s.deviceClientId),
    })),
  );
}

/**
 * Revoke one registration. Destroying the JMAP subscription stops the server
 * fanning StateChanges to it; dropping the relay mapping stops the relay
 * forwarding anything already in flight and frees the deviceClientId. Revoking
 * this device runs the full local teardown so the UI doesn't keep claiming push
 * is on.
 */
export async function revokePushDevice(params: {
  client: IJMAPClient;
  loginId?: string;
  device: Pick<PushDevice, 'id' | 'deviceClientId' | 'isThisDevice'>;
  relayBaseUrl?: string;
}): Promise<void> {
  const relayBaseUrl = relayBase(params.relayBaseUrl);

  if (params.device.isThisDevice) {
    await disableWebPush({ client: params.client, loginId: params.loginId, relayBaseUrl });
    return;
  }

  await params.client.destroyPushSubscription(params.device.id);
  if (params.device.deviceClientId) {
    if (!(await dropRelayRecord(relayBaseUrl, params.device.deviceClientId))) {
      queuePendingRelayDelete(relayBaseUrl, params.device.deviceClientId);
    }
  }
}

export async function isWebPushEnabled(loginId: string, jmapAccountId?: string | null): Promise<boolean> {
  if (!isWebPushSupported()) return false;
  if (Notification.permission !== 'granted') return false;
  const registration = await navigator.serviceWorker.getRegistration(SW_SCOPE);
  if (!registration) return false;
  const sub = await registration.pushManager.getSubscription().catch(() => null);
  if (sub === null) return false;
  if (localStorage.getItem(subscriptionIdKey(loginId)) !== null) return true;
  const acct = jmapAccountId ?? loginId;
  if (!acct || localStorage.getItem(LEGACY_SUBSCRIPTION_ID_PREFIX + acct) === null) return false;
  if (!(await hasUnmovedLegacyFor(acct, loginId))) return false;
  if (legacyOwnershipState(acct) === 'certain') return true;
  const entry = (await readRelayRegistrations())[acct];
  const accounts = useAccountStore.getState?.()?.accounts ?? [];
  const acc = accounts.find((a) => a.id === loginId);
  const label = entry?.accountLabel?.toLowerCase();
  if (!label || !acc || label !== acc.username.toLowerCase()) return false;
  return accounts.filter((a) => a.username.toLowerCase() === label).length <= 1;
}

// When each login was last re-synced during this page load, and whether
// that attempt worked. Once a day is enough for the drift between sessions
// (a client update that changed what we subscribe to, a recreated Junk
// mailbox), but not only once: Stalwart clamps `expires` to 7 days, so a tab
// or installed app left open for a week would otherwise let the subscription
// lapse and push stop silently.
const RESYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;
// After a failed attempt: soon again, but not on every return to the tab.
const RESYNC_RETRY_MS = 15 * 60 * 1000;
interface ResyncAttempt {
  at: number;
  ok: boolean;
}
const lastResync = new Map<string, ResyncAttempt>();
// Re-syncs still running, per login. One at a time per login: they share
// the browser's single PushSubscription, and a parallel re-create would race
// on it.
const inFlightResync = new Map<string, Promise<boolean>>();

export interface ResyncWebPushParams {
  client: IJMAPClient;
  loginId?: string;
  relayBaseUrl?: string;
  accountLabel?: string;
  // The login's own - see EnableWebPushParams.
  inboxOnly: boolean;
  mutes?: NotificationMutes;
  keepServerFilter?: boolean;
  // Skip the once-a-day limit: the filter itself changed (a folder was
  // muted) and has to reach the server now.
  force?: boolean;
}

/**
 * Bring an already-enabled push registration up to date without any user
 * action: refresh its expiry and install/repair the delivery filter. Nothing
 * here can prompt - it requires a saved opt-in and granted permission -
 * and every failure is swallowed because the app must not care whether the
 * background touch-up worked. A failed re-sync leaves the registration and
 * its key as they were. Returns true when a re-sync actually ran.
 */
export function resyncWebPush(params: ResyncWebPushParams): Promise<boolean> {
  // The copy on this device stands in at the start and has no server to ask. The
  // real client comes right after, and must not find a failed try to wait out.
  if (params.client.isOfflineOnly?.()) return Promise.resolve(false);
  let jmapAccountId: string;
  try {
    jmapAccountId = params.client.getAccountId();
  } catch {
    return Promise.resolve(false);
  }
  if (!jmapAccountId) return Promise.resolve(false);
  const loginKey = pushLoginKey(params.client, params.loginId);
  const pending = inFlightResync.get(loginKey);
  if (pending) {
    if (!params.force) return pending;
    // The filter changed while a re-sync runs: send it once that one is done.
    return pending.then(() => resyncWebPush(params));
  }
  // Registered before the first await, so a waiter that asks in the same
  // tick already sees this run.
  const run: Promise<boolean> = runResync(loginKey, jmapAccountId, params).finally(() => {
    if (inFlightResync.get(loginKey) === run) inFlightResync.delete(loginKey);
  });
  inFlightResync.set(loginKey, run);
  return run;
}

async function runResync(loginKey: string, jmapAccountId: string, params: ResyncWebPushParams): Promise<boolean> {
  const startGlobalGen = globalSignOutGen;
  const startLoginGen = loginSignOutGen.get(loginKey) ?? 0;
  const signedOutSinceStart = () =>
    globalSignOutGen !== startGlobalGen || (loginSignOutGen.get(loginKey) ?? 0) !== startLoginGen;
  try {
    if (!isWebPushSupported() || Notification.permission !== 'granted') return false;
    if (localStorage.getItem(PENDING_RELAY_DELETES_KEY)) {
      void flushPendingRelayDeletes().catch(() => undefined);
    }
    const hasV2 = localStorage.getItem(subscriptionIdKey(loginKey)) !== null;
    const unmovedLegacy = await hasUnmovedLegacyFor(jmapAccountId, loginKey);
    if (signedOutSinceStart()) return false;
    const anyLegacyLeft = hasLegacyPushRegistrations();
    // The browser may have lost its endpoint while our saved opt-in and
    // server registration survived. Recreate it through the normal enable
    // flow instead of skipping the login in that state, which is what
    // isWebPushEnabled (it requires a live browser subscription) would do.
    if (!hasV2 && !unmovedLegacy) {
      if (anyLegacyLeft) {
        const last = lastResync.get(loginKey);
        if (params.force || !last || last.ok || Date.now() - last.at >= RESYNC_RETRY_MS) {
          const { failedAny } = await oneTabAtATime(() => retireAllDoneLegacy({ knownAccounts: new Map([[loginKey, jmapAccountId]]) }));
          if (signedOutSinceStart()) return false;
          if (failedAny) lastResync.set(loginKey, { at: Date.now(), ok: false });
          else if (last && !last.ok) lastResync.set(loginKey, { at: Date.now(), ok: true });
        }
      }
      return false;
    }
    // Registered with the built-in relay before third-party traffic was
    // turned off, and no relay of the organisation's own to move to: drop the
    // server's PushSubscription so the mail server stops pinging that relay
    // (#903). disableWebPush skips the relay itself.
    if (!params.relayBaseUrl && noThirdPartyTraffic()) {
      // The public subset sent before sign-in and a failed-fetch fallback both
      // omit the organisation's relays; never tear down a live registration
      // until a full server or cached policy confirms none is configured (#2128).
      const { partial, source } = usePolicyStore.getState();
      if (partial || source === 'fallback') return false;
      await disableWebPush({ client: params.client, loginId: loginKey });
      return false;
    }
    // The registration points at another relay than the one to use now (the
    // admin changed the list, or the built-in relay went away with no
    // third-party traffic): make a new server record that points here. A
    // registration from before the relay was remembered counts as the
    // built-in one in that mode.
    const current = relayBase(params.relayBaseUrl);
    const registeredWith = localStorage.getItem(relayBaseKey(loginKey));
    const moved = hasV2 && !!current && (
      (registeredWith !== null && registeredWith !== current)
      || (noThirdPartyTraffic() && (registeredWith === null || isBuiltInHost(registeredWith)) && !isBuiltInHost(current))
    );
    // A failed attempt always waits out the retry pause (even when moving off
    // v1 or switching relays) unless the caller forced an immediate update.
    const last = lastResync.get(loginKey);
    if (!params.force && last && !last.ok && Date.now() - last.at < RESYNC_RETRY_MS) return false;
    if (!moved && !unmovedLegacy && !params.force && !(await resyncDue(loginKey))) {
      if (signedOutSinceStart()) return false;
      if (anyLegacyLeft) {
        const { failedAny } = await oneTabAtATime(() => retireAllDoneLegacy({ knownAccounts: new Map([[loginKey, jmapAccountId]]) }));
        if (signedOutSinceStart()) return false;
        if (failedAny) lastResync.set(loginKey, { at: Date.now(), ok: false });
      }
      return false;
    }
    const result = await enableWebPushInternal({
      client: params.client,
      loginId: loginKey,
      onlyIfStillOn: true,
      forceRecreate: moved,
      relayBaseUrl: params.relayBaseUrl,
      accountLabel: params.accountLabel,
      inboxOnly: params.inboxOnly,
      mutes: params.mutes,
      keepServerFilter: params.keepServerFilter,
    });
    if (result.abortedBySignOut || signedOutSinceStart()) return false;
    if (!result.subscriptionId) {
      if (result.legacyCleanupIncomplete) lastResync.set(loginKey, { at: Date.now(), ok: false });
      return false;
    }
    const ok = !result.legacyCleanupIncomplete;
    lastResync.set(loginKey, { at: Date.now(), ok });
    return ok;
  } catch {
    if (signedOutSinceStart()) return false;
    // A failed attempt must not wait a day for the next one, nor rerun the
    // whole enable on every tab focus.
    lastResync.set(loginKey, { at: Date.now(), ok: false });
    return false;
  }
}

async function resyncDue(loginKey: string): Promise<boolean> {
  const last = lastResync.get(loginKey);
  if (!last) return true;
  const elapsed = Date.now() - last.at;
  if (!last.ok) return elapsed >= RESYNC_RETRY_MS;
  if (elapsed >= RESYNC_INTERVAL_MS) return true;
  // Inside the daily limit, but the browser may have dropped the subscription
  // since (Safari does when site data is cleared, Firefox when the push
  // service expires it). A tab that stays open would otherwise go without
  // push until it is reloaded. The check is local, so it can run on every
  // return to the tab.
  return browserSubscriptionLost();
}

// Whether the browser no longer holds a push subscription for our service
// worker. A missing registration counts as lost too: enableWebPush puts it
// back.
async function browserSubscriptionLost(): Promise<boolean> {
  const registration = await appServiceWorker();
  if (!registration) return true;
  const sub = await registration.pushManager.getSubscription().catch(() => null);
  return sub === null;
}

// Test hook: forget which logins were re-synced during this page load.
export function resetWebPushResyncState(): void {
  lastResync.clear();
  inFlightResync.clear();
}

export interface BulkWebPushTarget {
  accountId: string;
  client: IJMAPClient;
  accountLabel?: string;
}

export interface BulkWebPushResult {
  enabled: string[];
  /** Accounts left untouched, with the reason the first failure gave. */
  failed: Array<{ accountId: string; error: unknown }>;
}

/**
 * Enable push for several accounts against one browser subscription.
 *
 * The browser only ever holds a single PushSubscription: `enableWebPush` reuses
 * it and registers one server-side subscription per login, which is why every
 * login has to be walked separately. Sequential on purpose - the first call
 * is the one that may prompt for permission, and parallel prompts race.
 *
 * A browser-level refusal (unsupported, permission denied or dismissed) applies
 * to every account, so it stops the walk instead of failing them one by one.
 */
export async function enableWebPushForAccounts(
  targets: BulkWebPushTarget[],
  // The filter of the targets' login, as for a single account.
  options: { relayBaseUrl?: string; forceRecreate?: boolean; inboxOnly: boolean; mutes?: NotificationMutes; keepServerFilter?: boolean },
): Promise<BulkWebPushResult> {
  const result: BulkWebPushResult = { enabled: [], failed: [] };
  let browserRefusal: unknown;
  for (const target of targets) {
    if (browserRefusal !== undefined) {
      result.failed.push({ accountId: target.accountId, error: browserRefusal });
      continue;
    }
    try {
      await enableWebPush({
        client: target.client,
        loginId: target.accountId,
        relayBaseUrl: options.relayBaseUrl,
        accountLabel: target.accountLabel,
        forceRecreate: options.forceRecreate,
        inboxOnly: options.inboxOnly,
        mutes: options.mutes,
        keepServerFilter: options.keepServerFilter,
      });
      result.enabled.push(target.accountId);
    } catch (error) {
      if (error instanceof WebPushUnsupportedError || !isWebPushSupported()
        || Notification.permission !== 'granted') browserRefusal = error;
      result.failed.push({ accountId: target.accountId, error });
    }
  }
  return result;
}

import { JMAPClient } from '@/lib/jmap/client';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { generateAccountId } from '@/lib/account-utils';
import { sortIdentities } from '@/lib/identity-order';
import { clearSlotCredentials } from './slot-credentials';
import { requireAccountSignIn } from './account-eviction';
import type { AuthGet } from './types';
import { mainWindowStorage } from '@/lib/popout/window-role';

/** Where the account store keeps its list (stores/account-store.ts). */
const ACCOUNT_LIST_KEY = 'account-registry';
/** The last sign-in of each cookie slot, for the accounts still signed in (lib/sign-out-cleanup.ts clears it). */
export const SLOT_SIGN_INS_KEY = 'account-sign-ins';

/** Whose session a connected client is: the checks against signing in to the wrong account. */

/** The account ids a session can have here: one from its username, one from its primary address. */
export function buildServerIdentifiers(
  sessionUsername: string | undefined,
  primaryEmail: string | undefined,
  serverUrl: string,
): string[] {
  const ids = new Set<string>();
  if (sessionUsername) ids.add(generateAccountId(sessionUsername, serverUrl));
  if (primaryEmail) ids.add(generateAccountId(primaryEmail, serverUrl));
  return [...ids];
}

const candidateCache = new WeakMap<JMAPClient, { serverUrl: string; promise: Promise<string[]> }>();

/**
 * `fresh` asks the server again instead of reusing an earlier answer for this
 * client: a switch to a login that has sat connected in the background must
 * find out now whether the server still accepts it (#1539).
 */
export function connectedAccountCandidates(client: JMAPClient, serverUrl: string, { fresh = false }: { fresh?: boolean } = {}): Promise<string[]> {
  // accountId is generated differently per auth mode: OAuth/SSO registers from
  // the primary-identity EMAIL, basic auth from the typed login username. A
  // single derivation can't match both, so collect every server-confirmed
  // identifier the connected session exposes — the JMAP Session.username
  // (authenticated login) and the primary sending-identity email — and let the
  // caller accept the session if the target accountId matches ANY of them.
  // Deliberately excludes client.getUsername(), which echoes the constructor
  // username (always the target) and would defeat the desync check. An empty
  // result means nothing could be confirmed → the caller should NOT force a
  // re-auth.
  const cached = fresh ? undefined : candidateCache.get(client);
  if (cached && cached.serverUrl === serverUrl) return cached.promise;
  let identFailed = false;
  let promise!: Promise<string[]>;
  promise = (async () => {
    let sessionUser: string | undefined;
    try {
      sessionUser = client.getSessionUsername();
    } catch { /* session unavailable */ }
    let primaryEmail: string | undefined;
    try {
      // Pure resolution (no setIdentities side effect): this guard runs while the
      // previous account may still be on screen during a seamless switch, so it
      // must not mutate the live identity store.
      const sorted = sortIdentities(await client.getIdentities(), client.getUsername());
      primaryEmail = sorted[0]?.email;
    } catch { identFailed = true; /* identities unavailable */ }
    const ids = buildServerIdentifiers(sessionUser, primaryEmail, serverUrl);
    if (identFailed || ids.length === 0) {
      if (candidateCache.get(client)?.promise === promise) candidateCache.delete(client);
    }
    return ids;
  })();
  const entry = { serverUrl, promise };
  candidateCache.set(client, entry);
  return promise;
}

/**
 * Decide whether a freshly connected session may be bound to `accountId`.
 *
 * `connectedCandidates` are the server-confirmed identifiers of the session we
 * just connected ({@link connectedAccountCandidates}). We accept when they
 * overlap either the stored `accountId` (full-email / OAuth logins, where the
 * id already IS the canonical address) or `storedIdentifiers` — the identifiers
 * captured when THIS account last logged in, which cover a short login username
 * the server canonicalizes to a full address.
 *
 *  - 'accept' — bind the session (matched, or nothing confirmable to check).
 *  - 'trust'  — legacy account with no baseline yet: accept and backfill (TOFU),
 *               so short-username accounts created before this check self-heal
 *               instead of bouncing forever.
 *  - 'reject' — server identity contradicts a known baseline: a real desync;
 *               force a clean re-auth.
 */
export function classifySessionMatch(
  connectedCandidates: string[],
  accountId: string,
  storedIdentifiers: string[] | undefined,
): 'accept' | 'trust' | 'reject' {
  if (connectedCandidates.length === 0) return 'accept';
  const accepted = new Set<string>([accountId, ...(storedIdentifiers ?? [])]);
  if (connectedCandidates.some((c) => accepted.has(c))) return 'accept';
  if (storedIdentifiers === undefined) return 'trust';
  return 'reject';
}

export const signInGenerations = new Map<string, number>();

export const targetGenerations = new WeakMap<AccountEntry, number>();

let trackingSignInTargets = false;

export function trackSignInTarget(account: AccountEntry): void {
  if (!trackingSignInTargets) {
    useAccountStore.subscribe((state, previous) => {
      for (const entry of previous.accounts) {
        if (!state.accounts.some((current) => current.id === entry.id)) {
          signInGenerations.set(entry.id, (signInGenerations.get(entry.id) ?? 0) + 1);
        }
      }
    });
    trackingSignInTargets = true;
  }
  targetGenerations.set(account, signInGenerations.get(account.id) ?? 0);
}

export function signInTarget(serverUrl: string, accountId?: string | null): AccountEntry | undefined {
  if (!accountId) return undefined;
  const account = useAccountStore.getState().getAccountById(accountId);
  if (!account?.awaitingSignIn || account.serverUrl !== serverUrl) throw new Error('Invalid username or password');
  trackSignInTarget(account);
  return account;
}

type SlotHolder = Pick<AccountEntry, 'id' | 'cookieSlot' | 'awaitingSignIn'> & Partial<Pick<AccountEntry, 'authMode' | 'rememberMe' | 'providerSession' | 'signedInAt' | 'signInId'>>;

/**
 * The account list as stored, which every tab writes and no tab reads back
 * while it runs: what another tab did since this page loaded shows only
 * here. Null when there is none or it can't be read; the caller then goes
 * by the list in memory.
 */
function storedAccounts(): SlotHolder[] | null {
  try {
    const raw = mainWindowStorage().getItem(ACCOUNT_LIST_KEY);
    if (!raw) return null;
    return slotHolders((JSON.parse(raw) as { state?: { accounts?: unknown } } | null)?.state?.accounts);
  } catch {
    return null;
  }
}

function slotHolders(entries: unknown): SlotHolder[] | null {
  if (!Array.isArray(entries)) return null;
  return entries.filter((entry): entry is SlotHolder => !!entry && typeof entry === 'object'
    && typeof (entry as SlotHolder).id === 'string' && typeof (entry as SlotHolder).cookieSlot === 'number');
}

/**
 * Who signed in to each slot last. Only a sign-in and a sign-out write it, so
 * unlike the list it never holds an old tab's view. Empty for sign-ins from
 * before it was kept: the stored list decides then.
 */
function slotSignIns(): SlotHolder[] {
  try {
    return slotHolders(JSON.parse(mainWindowStorage().getItem(SLOT_SIGN_INS_KEY) ?? '[]')) ?? [];
  } catch {
    return [];
  }
}

function writeSlotSignIns(entries: SlotHolder[]): void {
  try {
    if (entries.length > 0) mainWindowStorage().setItem(SLOT_SIGN_INS_KEY, JSON.stringify(entries));
    else mainWindowStorage().removeItem(SLOT_SIGN_INS_KEY);
  } catch {
    /* no storage: the account list isn't shared between tabs either */
  }
}

/**
 * The account has just signed in, to the slot its entry names, or changed its
 * password there. The entry has the new `signInId` already.
 */
export function noteSlotSignIn(accountId: string): void {
  const account = useAccountStore.getState().getAccountById(accountId);
  if (!account) return;
  const { id, cookieSlot, authMode, rememberMe, providerSession, signedInAt, signInId } = account;
  writeSlotSignIns([
    ...slotSignIns().filter((entry) => entry.id !== id && entry.cookieSlot !== cookieSlot),
    { id, cookieSlot, authMode, rememberMe, providerSession, signedInAt, signInId },
  ]);
}

/**
 * Call before asking for the credentials in the account's slot, and the
 * result once they came: this page runs on the slot's last sign-in then, also
 * when another tab made it.
 */
export function adoptSignInOf({ id, cookieSlot }: AccountEntry): () => void {
  const signInId = slotSignIns().find((entry) => entry.id === id && entry.cookieSlot === cookieSlot)?.signInId;
  return () => {
    if (signInId) useAccountStore.getState().updateAccount(id, { signInId });
  };
}

/** The slot the account signed in to last, in any tab. */
export function lastSignInSlot(accountId: string): number | undefined {
  return slotSignIns().find((entry) => entry.id === accountId)?.cookieSlot;
}

/**
 * This page signs `account` out: the slot whose credentials go with it, read
 * before the account list changes. Null when there is none to clear: another
 * tab gave the slot to another account, or (`evicted`, a sign-out nobody
 * asked for) signed the account in again, which stays.
 */
export function releaseSlot(account: AccountEntry, { evicted = false }: { evicted?: boolean } = {}): number | null {
  const recordedId = slotSignIns().find((entry) => entry.id === account.id)?.signInId;
  const signedInSince = !!recordedId && !!account.signInId && recordedId !== account.signInId;
  if (evicted && (signedInSince || signInElsewhere(account))) return null;
  const slot = lastSignInSlot(account.id) ?? account.cookieSlot;
  if (storedSlotOwner(slot, account.id) === 'other') return null;
  const entries = slotSignIns();
  if (entries.some((entry) => entry.id === account.id)) writeSlotSignIns(entries.filter((entry) => entry.id !== account.id));
  return slot;
}

/** The slots of sign-ins from other tabs that this page's list doesn't have. */
export function unlistedSignInSlots(): number[] {
  const { accounts } = useAccountStore.getState();
  return slotSignIns().filter((entry) => !accounts.some((account) => account.id === entry.id)).map((entry) => entry.cookieSlot);
}

/**
 * A sign-in of the account in another tab that this tab doesn't know of: with
 * a password or a pasted token, or to another slot. The slot this tab
 * knows has no credentials any more then, which says nothing against that
 * sign-in. Null when there is none. The entry gets the new sign-in's id only
 * once this page runs on it (adoptSignInOf).
 */
export function signInElsewhere(account: AccountEntry): Partial<AccountEntry> | null {
  const recorded = slotSignIns().find((entry) => entry.id === account.id);
  const stored = recorded ?? storedAccounts()?.find((entry) => entry.id === account.id);
  if (!stored?.authMode) return null;
  const moved = stored.cookieSlot !== account.cookieSlot
    && (!!recorded || (!stored.awaitingSignIn && !otherSlotOwner(stored.cookieSlot, account.id)));
  if (!moved && (stored.authMode === 'oauth' || stored.authMode === account.authMode)) return null;
  const { authMode, cookieSlot, rememberMe = account.rememberMe, providerSession, signedInAt } = stored;
  return { authMode, cookieSlot: moved ? cookieSlot : account.cookieSlot, rememberMe, providerSession, signedInAt };
}

/** Who has `slot` other than `targetId`, in this tab's list or in the stored one. */
function otherSlotOwner(slot: number, targetId: string | undefined): SlotHolder | undefined {
  const inMemory = useAccountStore.getState().accounts.find((account) => account.cookieSlot === slot);
  if (inMemory && inMemory.id !== targetId) return inMemory;
  const stored = storedAccounts()?.find((account) => account.cookieSlot === slot);
  return stored && stored.id !== targetId ? stored : undefined;
}

/** Whose `slot` is by its last sign-in, or else by the stored list: `accountId`'s, another account's, or neither (null). */
export function storedSlotOwner(slot: number, accountId: string): 'own' | 'other' | null {
  const last = slotSignIns().find((entry) => entry.cookieSlot === slot);
  if (last) return last.id === accountId ? 'own' : 'other';
  const holders = storedAccounts()?.filter((account) => account.cookieSlot === slot) ?? [];
  if (holders.some((account) => account.id === accountId)) return 'own';
  return holders.length > 0 ? 'other' : null;
}

/** Who has `slot`, in this tab's list or in the stored one. */
export function slotHolder(slot: number): SlotHolder | undefined {
  return otherSlotOwner(slot, undefined);
}

/** The stored list no longer has the target waiting for this sign-in on its slot. */
function targetGoneFromStoredList(target: AccountEntry): boolean {
  const stored = storedAccounts();
  return !!stored && !stored.some((account) => account.id === target.id && account.cookieSlot === target.cookieSlot && account.awaitingSignIn);
}

/**
 * A "sign in again" writes its tokens to its account's slot. Another tab may
 * have removed the account and given that slot to another one meanwhile:
 * then nothing of this sign-in may go there. Run right before each request
 * that writes the slot's cookies.
 */
export function slotTakenFrom(target: AccountEntry | undefined, slot: number): boolean {
  if (!target) return false;
  return !!otherSlotOwner(slot, target.id) || targetGoneFromStoredList(target);
}

/** A targeted sign-in must not revive a removed entry or reveal another login's mail. */
export async function verifySignInTarget(get: AuthGet, client: JMAPClient, target: AccountEntry | undefined): Promise<void> {
  if (!target) return;
  const candidates = await connectedAccountCandidates(client, target.serverUrl);
  const accepted = new Set([target.id, ...(target.serverIdentifiers ?? []), generateAccountId(target.email, target.serverUrl)]);
  const current = useAccountStore.getState().getAccountById(target.id);
  if (!current?.awaitingSignIn || current.cookieSlot !== target.cookieSlot || current.serverUrl !== target.serverUrl
    || targetGenerations.get(target) !== (signInGenerations.get(target.id) ?? 0)
    || targetGoneFromStoredList(target)
    || !candidates.some((id) => accepted.has(id))) {
    client.disconnect();
    const other = otherSlotOwner(target.cookieSlot, target.id);
    if (other) {
      await releaseTakenSlot(get, other);
    } else {
      const owner = useAccountStore.getState().accounts.find((account) => account.cookieSlot === target.cookieSlot);
      if (!owner || owner.awaitingSignIn) await clearSlotCredentials(target.cookieSlot);
    }
    throw new Error('Invalid username or password');
  }
}

/**
 * The slot went to another account while this sign-in wrote to it: its
 * refresh token and Stalwart context may now be the target's. They all go,
 * and the slot's owner signs in again rather than run on them.
 */
async function releaseTakenSlot(get: AuthGet, owner: SlotHolder): Promise<void> {
  await clearSlotCredentials(owner.cookieSlot);
  // An owner only the stored list knows is another tab's to sign in again.
  if (owner.id === get().activeAccountId) {
    await get().logout({ endProviderSession: false, keepLocalData: true });
  } else {
    await requireAccountSignIn(owner.id, get().client);
  }
}

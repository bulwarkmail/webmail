import { JMAPClient } from '@/lib/jmap/client';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { generateAccountId } from '@/lib/account-utils';
import { sortIdentities } from '@/lib/identity-order';
import { clearSlotCredentials } from './slot-credentials';
import { requireAccountSignIn } from './account-eviction';
import type { AuthGet } from './types';

/** Whose session a connected client is: the checks against signing in to the wrong account. */

/**
 * Derive the accountId a *connected* client actually belongs to, using the
 * same canonicalisation as login (primary-identity email for OAuth, else the
 * JMAP session username). Lets a caller detect a slot->token mapping that
 * resolves to the wrong account before it surfaces as the wrong mailbox.
 * Returns null when it can't determine the identity (treated as "don't block").
 */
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

export async function connectedAccountCandidates(client: JMAPClient, serverUrl: string): Promise<string[]> {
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
  } catch { /* identities unavailable */ }
  return buildServerIdentifiers(sessionUser, primaryEmail, serverUrl);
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

/**
 * A "sign in again" writes its tokens to its account's slot. Another tab may
 * have removed the account and given that slot to another one meanwhile:
 * then nothing of this sign-in may go there. Run right before each request
 * that writes the slot's cookies.
 */
export function slotTakenFrom(target: AccountEntry | undefined, slot: number): boolean {
  if (!target) return false;
  const owner = useAccountStore.getState().accounts.find((account) => account.cookieSlot === slot);
  return !!owner && owner.id !== target.id;
}

/** A targeted sign-in must not revive a removed entry or reveal another login's mail. */
export async function verifySignInTarget(get: AuthGet, client: JMAPClient, target: AccountEntry | undefined): Promise<void> {
  if (!target) return;
  const candidates = await connectedAccountCandidates(client, target.serverUrl);
  const accepted = new Set([target.id, ...(target.serverIdentifiers ?? []), generateAccountId(target.email, target.serverUrl)]);
  const current = useAccountStore.getState().getAccountById(target.id);
  if (!current?.awaitingSignIn || current.cookieSlot !== target.cookieSlot || current.serverUrl !== target.serverUrl
    || targetGenerations.get(target) !== (signInGenerations.get(target.id) ?? 0)
    || !candidates.some((id) => accepted.has(id))) {
    client.disconnect();
    const owner = useAccountStore.getState().accounts.find((account) => account.cookieSlot === target.cookieSlot);
    if (!owner || (owner.id === target.id && owner.awaitingSignIn)) {
      await clearSlotCredentials(target.cookieSlot, true);
    } else if (owner.id !== target.id) {
      await releaseTakenSlot(get, owner);
    }
    throw new Error('Invalid username or password');
  }
}

/**
 * The slot went to another account while this sign-in wrote to it: its
 * refresh token and Stalwart context may now be the target's. They all go,
 * and the slot's owner signs in again rather than run on them.
 */
async function releaseTakenSlot(get: AuthGet, owner: AccountEntry): Promise<void> {
  await clearSlotCredentials(owner.cookieSlot, true);
  if (owner.id === get().activeAccountId) {
    await get().logout({ endProviderSession: false, keepLocalData: true });
  } else {
    await requireAccountSignIn(owner.id, get().client);
  }
}

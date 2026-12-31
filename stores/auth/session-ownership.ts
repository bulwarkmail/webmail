import { JMAPClient } from '@/lib/jmap/client';
import { PRINCIPALS_OWNER_CAPABILITY, WEB_PUSH_VAPID_CAPABILITY, type JmapSession } from '@/lib/jmap/core/protocol';
import { NAME_IN_USE, useAccountStore, type AccountEntry } from '@/stores/account-store';
import { toAsciiEmail } from '@/lib/idn';
import { accountIdFor, accountNamed, generateAccountId } from '@/lib/account-utils';
import { sortIdentities } from '@/lib/identity-order';
import { clearSlotCredentials } from './slot-credentials';
import { requireAccountSignIn } from './account-eviction';
import type { AuthGet } from './types';
import { IS_LITE } from '@/lib/lite';
import { forgetSlotSignIn, slotHolders, slotSignIns, writeSlotSignIn, type SlotHolder } from '@/lib/auth/slot-sign-ins';
import { mainWindowStorage } from '@/lib/popout/window-role';
import { mailServerKey } from '@/lib/offline/state';
import { tellSignedIn } from '@/lib/auth/login-news';
import { settleSignIn } from '@/lib/auth/unfinished-sign-out';

/** Where the account store keeps its list (stores/account-store.ts). */
const ACCOUNT_LIST_KEY = 'account-registry';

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

/** The sign-in was taken, and isn't the account's it was for. */
export const OTHER_ACCOUNT = 'OTHER_ACCOUNT';

/** The account a "sign in again" is for was signed in, or removed, in another tab. */
export const NOT_WAITING = 'NOT_WAITING';

/**
 * What the list calls an account, in the form its id has. Not the id itself:
 * that of an account renamed on the server is made from its old name, which
 * can be somebody else's by now.
 */
export const ownName = (account: AccountEntry) => generateAccountId(account.username, account.serverUrl);

/** The new name for an entry whose account was renamed on the server, wherever the old one shows. */
export function renamedTo(account: AccountEntry, username: string): Partial<AccountEntry> {
  if (username === account.username) return {};
  const shown = (['email', 'label', 'displayName'] as const).filter((key) => account[key] === account.username);
  return { username, ...Object.fromEntries(shown.map((key) => [key, username])) };
}

const lowered = (ids: string[]) => ids.map((id) => id.toLowerCase());

/** The names the list has for an account, to compare without regard to case. */
const listedNames = (account: AccountEntry) => new Set(lowered([ownName(account), ...(account.serverIdentifiers ?? [])]));

/**
 * Who the server says owns the session's own mailbox (RFC 9670), an id that
 * stays through a rename. Undefined where the server names no owner: its
 * account ids alone may be the same for every login. Undefined as well for a
 * shared mailbox a login without one falls back to, which several can have.
 */
export function mailboxOwner(client: JMAPClient): string | undefined {
  const session = client.getSessionSnapshot?.() as JmapSession | null | undefined;
  const id = session?.primaryAccounts?.['urn:ietf:params:jmap:mail'];
  const mailbox = id ? session?.accounts?.[id] : undefined;
  const owner = mailbox?.accountCapabilities?.[PRINCIPALS_OWNER_CAPABILITY] as { accountIdForPrincipal?: unknown; principalId?: unknown } | undefined;
  return mailbox?.isPersonal && owner?.accountIdForPrincipal === id && typeof owner?.principalId === 'string' ? owner.principalId : undefined;
}

/** What the entry keeps of a session that is the account's, to know it by the next time. */
export function sessionMarks(client: JMAPClient): Pick<AccountEntry, 'mailboxOwner' | 'serverPushKey' | 'sessionName'> {
  const pushKey = serverPushKey(client);
  const sessionName = client.getSessionUsername();
  return { mailboxOwner: mailboxOwner(client), ...(pushKey ? { serverPushKey: pushKey } : {}), ...(sessionName ? { sessionName } : {}) };
}

function serverPushKey(client: JMAPClient): string | undefined {
  const session = client.getSessionSnapshot?.() as JmapSession | null | undefined;
  const vapid = session?.capabilities?.[WEB_PUSH_VAPID_CAPABILITY] as { applicationServerKey?: unknown } | undefined;
  return typeof vapid?.applicationServerKey === 'string' ? vapid.applicationServerKey : undefined;
}

/**
 * Whether a session none of whose names are the account's can be its own,
 * renamed on the server: its mailbox has the same owner there. Ids say nothing
 * across servers, and nothing when the session is another listed account's by
 * name or by the same id. Enough for a sign-in that was kept and goes on; a
 * new one also needs {@link confirmsName}.
 */
export function isRenamedAccount(client: JMAPClient, account: AccountEntry, connectedCandidates: string[]): boolean {
  const owner = mailboxOwner(client);
  if (!owner || owner !== account.mailboxOwner) return false;
  const server = mailServerKey(account.serverUrl);
  if (mailServerKey(client.getServerUrl()) !== server) return false;
  const connected = lowered(connectedCandidates);
  return !useAccountStore.getState().accounts.some((other) => other.id !== account.id
    && ((other.mailboxOwner === owner && mailServerKey(other.serverUrl) === server)
      || connected.some((id) => listedNames(other).has(id))));
}

/**
 * Whether the server still has the account's name for the one that signed in,
 * as an address beside its new one. What was typed says nothing. Stalwart
 * makes an identity only for an address the admin gave the account. Those of
 * its groups are among them, and it can add sub-addresses of its own itself:
 * neither names one account alone.
 */
async function confirmsName(client: JMAPClient, account: AccountEntry): Promise<boolean> {
  const session = client.getSessionSnapshot?.() as JmapSession | null | undefined;
  const own = session?.primaryAccounts?.['urn:ietf:params:jmap:mail'];
  const others = lowered(Object.entries(session?.accounts ?? {}).flatMap(([id, { name }]) => (id !== own && name ? [toAsciiEmail(name)] : [])));
  const addresses = (await client.getIdentities().catch(() => [])).map(({ email }) => toAsciiEmail(email))
    .filter((address) => !address.includes('+') && !others.includes(address.toLowerCase()));
  const names = signedInNames(account);
  return addresses.some((address) => names.includes(generateAccountId(address, account.serverUrl).toLowerCase()));
}

/** What the account signed in as, and what the server called it then. An address it sends from isn't among them. */
const signedInNames = (account: AccountEntry) => lowered([ownName(account), ...buildServerIdentifiers(account.sessionName, undefined, account.serverUrl)]);

const isNamedAs = (client: JMAPClient, account: AccountEntry) =>
  lowered(buildServerIdentifiers(client.getSessionUsername(), undefined, account.serverUrl)).some((id) => signedInNames(account).includes(id));

/** The account's own mailbox under a new name, for a new sign-in: by its owner, and by a name the server confirms. */
const isRenamedSignIn = async (client: JMAPClient, account: AccountEntry, connectedCandidates: string[]) =>
  !isOthersSignIn(client, account) && isRenamedAccount(client, account, connectedCandidates) && await confirmsName(client, account);

const differs = (now: string | undefined, before: string | undefined) => !!now && !!before && now !== before;

/**
 * The session's mailbox has another owner than the account's. What isn't
 * known, on either side, says nothing. No session gets past this at the start
 * or at a switch.
 */
export function hasOtherOwner(client: JMAPClient, account: AccountEntry): boolean {
  return differs(mailboxOwner(client), account.mailboxOwner);
}

/**
 * The same for a new sign-in, where an owner id of a server with another key
 * is another owner too. A sign-in that was kept goes on with a replaced key.
 */
export function isOthersSignIn(client: JMAPClient, account: AccountEntry): boolean {
  return hasOtherOwner(client, account) || differs(serverPushKey(client), account.serverPushKey);
}

/**
 * Whether a session signed in to under another name than the account's is the
 * account's all the same: the server calls it what it called the account, or
 * it is the account's mailbox under a new name. An address among its
 * identities alone is no proof, several accounts can send from one.
 */
async function isAccountsSession(client: JMAPClient, account: AccountEntry): Promise<boolean> {
  // A name it had can be somebody else's by now.
  if (isOthersSignIn(client, account)) return false;
  if (isNamedAs(client, account)) return true;
  return isRenamedSignIn(client, account, await connectedAccountCandidates(client, account.serverUrl));
}

/**
 * The id a sign-in as `username` goes to when it asked for no account. An
 * account renamed on the server still has the id made from its old name: only
 * its own mailbox gets in there under that name. Under its new name, somebody
 * the server names another owner for becomes an account of their own beside
 * it. `written`: the slot the sign-in's tokens are in already, which they
 * leave when it is refused.
 */
export async function accountIdForSignIn(client: JMAPClient, username: string, serverUrl: string, written?: number): Promise<string> {
  const { accounts, getAccountById } = useAccountStore.getState();
  const id = accountIdFor(accounts, username, serverUrl);
  const holder = getAccountById(id);
  const typedId = generateAccountId(username, serverUrl);
  const othersName = !!holder && id !== typedId && isOthersSignIn(client, holder);
  if (othersName && !getAccountById(typedId)) return typedId;
  if (othersName || (holder && holder.username !== username && !(await isAccountsSession(client, holder)))) {
    client.disconnect();
    if (written !== undefined && !slotHolder(written)) void clearSlotCredentials(written);
    throw new Error(NAME_IN_USE);
  }
  return id;
}

/** What the server calls the session, in the form an account's id has. */
const sessionIdOf = (client: JMAPClient, serverUrl: string): string | undefined => lowered(buildServerIdentifiers(client.getSessionUsername(), undefined, serverUrl))[0];

/** The login names on record for an account. A row from before `sessionName` was kept has it first among its identifiers. */
const loginNames = (account: AccountEntry) => lowered([
  ...buildServerIdentifiers(account.sessionName, undefined, account.serverUrl),
  ...(account.sessionName ? [] : account.serverIdentifiers?.slice(0, 1) ?? []),
]);

/** Nothing was ever recorded to know the account by, and the server says who owns the session: then an address has to do. */
const hasOnlyAddress = (client: JMAPClient, account: AccountEntry) =>
  !!mailboxOwner(client) && !(account.sessionName || account.serverIdentifiers?.length || account.mailboxOwner);

/** Whether an account listed under the session's first address is the session's own. */
function isHoldersSession(client: JMAPClient, holder: AccountEntry): boolean {
  const session = sessionIdOf(client, holder.serverUrl);
  if (session === ownName(holder).toLowerCase()) return true;
  if (isOthersSignIn(client, holder)) return false;
  const owner = mailboxOwner(client);
  if (owner && owner === holder.mailboxOwner) return true;
  return (!!session && loginNames(holder).includes(session)) || hasOnlyAddress(client, holder);
}

/**
 * The name of an account signed in to on a provider's page: its first address, as people know it.
 * Several can send from one. Where it is another account's here, or the session has an account of
 * its own already, it goes by what the server calls the session.
 */
export function providerUsername(client: JMAPClient, firstAddress: string | undefined, serverUrl: string): string {
  // Without an address the mailbox's name, which several logins can share as well.
  const address = firstAddress || client.getUsername();
  const sessionName = client.getSessionUsername();
  if (!sessionName || address.toLowerCase() === sessionName.toLowerCase()) return address;
  const { accounts, getAccountById } = useAccountStore.getState();
  const holder = accountNamed(accounts, address, serverUrl) ?? getAccountById(generateAccountId(address, serverUrl));
  if (holder && isHoldersSession(client, holder)) return address;
  const own = accountNamed(accounts, sessionName, serverUrl);
  return holder || (own && !isOthersSignIn(client, own)) ? sessionName : address;
}

/** The name a target signed in to without typing one goes on with: `named`, what the session calls it, once it was renamed. */
export async function targetUsername(client: JMAPClient, target: AccountEntry, named: string): Promise<string> {
  const candidates = await connectedAccountCandidates(client, target.serverUrl);
  const known = listedNames(target);
  return named && !lowered(candidates).some((id) => known.has(id)) && isRenamedAccount(client, target, candidates) ? named : target.username;
}

/**
 * Whether a client connected with what a slot holds is another account's. The
 * session's username settles it without a request for nearly every sign-in;
 * only when it isn't known for the account are the identities asked for. An
 * account whose names at the server were never recorded is believed, unless
 * the session is one of the other accounts listed here. What the session says
 * of an account that is the right one is recorded for the next time.
 */
export async function isOtherAccountsSession(client: JMAPClient, entry: AccountEntry): Promise<boolean> {
  const { accounts, getAccountById, updateAccount } = useAccountStore.getState();
  const account = getAccountById(entry.id) ?? entry;
  const { serverUrl } = account;
  if (hasOtherOwner(client, account)) return true;
  const own = listedNames(account);
  own.add(generateAccountId(account.email, serverUrl).toLowerCase());
  // A support session signs in as `target%master`, and the server names the target.
  own.add(generateAccountId(account.username.split('%', 1)[0], serverUrl).toLowerCase());

  const sessionName = client.getSessionUsername();
  if (sessionName && own.has(generateAccountId(sessionName, serverUrl).toLowerCase())) {
    updateAccount(account.id, sessionMarks(client));
    return false;
  }

  const connected = await connectedAccountCandidates(client, serverUrl);
  if (connected.length === 0) return false;
  const known = lowered(connected);
  if (!known.some((id) => own.has(id)) && !isRenamedAccount(client, account, connected)) {
    if (account.serverIdentifiers?.length) return true;
    if (accounts.some((other) => other.id !== account.id && known.some((id) => listedNames(other).has(id)))) return true;
  }
  updateAccount(account.id, { serverIdentifiers: connected, ...sessionMarks(client) });
  return false;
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
  if (!account?.awaitingSignIn || account.serverUrl !== serverUrl) throw new Error(NOT_WAITING);
  trackSignInTarget(account);
  return account;
}

/**
 * The account list as stored. Every tab writes what it changes there and none
 * reads it back while it runs: what another tab did since this page loaded
 * shows only here. Null when there is none or it can't be read; the caller then goes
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

/** Whether the stored list keeps the account for a new sign-in, as after a session that ran out. */
export function storedAsAwaitingSignIn(accountId: string): boolean {
  return storedAccounts()?.some((account) => account.id === accountId && !!account.awaitingSignIn) ?? false;
}

/**
 * The account has just signed in, to the slot its entry names, or changed its
 * password there. The entry has the new `signInId` already. The other tabs
 * hear of it once `kept`, the write that keeps the sign-in, is done: they
 * read it from there. `earlierGone`, for a new sign-in: see settleSignIn.
 */
export function noteSlotSignIn(accountId: string, { kept, earlierGone }: { kept?: Promise<unknown> | null; earlierGone?: boolean | Promise<boolean> } = {}): void {
  const account = useAccountStore.getState().getAccountById(accountId);
  if (!account) return;
  const { id, username, serverUrl, cookieSlot, authMode, rememberMe, providerSession, signedInAt, signInId } = account;
  if (earlierGone !== undefined) void settleSignIn(cookieSlot, earlierGone);
  writeSlotSignIn({ id, username, serverUrl, cookieSlot, authMode, rememberMe, providerSession, signedInAt, signInId });
  void Promise.resolve(kept).then(() => tellSignedIn(accountId));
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

/**
 * The server the account signed in at last, in any tab, when that is another
 * one than `serverUrl`. The account's id only names the host, which can run a
 * second server under another path or port with the same user name: what the
 * slot holds must not go to the first one then. In Lite a sign-in can be one
 * tab's own, and the record says nothing about this one's.
 */
export function signedInAtOtherServer(accountId: string, serverUrl: string): string | null {
  if (IS_LITE) return null;
  const last = slotSignIns().find((entry) => entry.id === accountId)?.serverUrl;
  return last && mailServerKey(last) !== mailServerKey(serverUrl) ? last : null;
}

/** What its last sign-in, in any tab, changed about who the account is: the server, or the name it has there. Nothing in Lite, see signedInAtOtherServer. */
export function movedBySignIn(account: AccountEntry): Partial<AccountEntry> {
  if (IS_LITE) return {};
  const serverUrl = signedInAtOtherServer(account.id, account.serverUrl);
  const username = slotSignIns().find((entry) => entry.id === account.id)?.username ?? account.username;
  return { ...(serverUrl ? { serverUrl } : {}), ...renamedTo(account, username) };
}

/** The slot the account signed in to last, in any tab. */
export function lastSignInSlot(accountId: string): number | undefined {
  return slotSignIns().find((entry) => entry.id === accountId)?.cookieSlot;
}

/**
 * This page signs `account` out: the slots whose credentials go with it, read
 * before the account list changes. Not one another tab gave to another
 * account, nor (`evicted`, a sign-out nobody asked for) that of a sign-in
 * another tab made since. In Lite, what a sign-in without "Remember me" left
 * in this tab's own slot goes as well: no other tab can reach it.
 */
export function releaseSlots(account: AccountEntry, { evicted = false }: { evicted?: boolean } = {}): number[] {
  const recorded = slotSignIns().find((entry) => entry.id === account.id);
  // An entry without an id is from before sign-ins had one: a recorded one came later.
  const signedInSince = !!recorded?.signInId && recorded.signInId !== account.signInId;
  const newer = evicted ? signInElsewhere(account) ?? (signedInSince ? recorded : null) : null;
  const slots = new Set<number>();
  if (!newer) slots.add(recorded?.cookieSlot ?? account.cookieSlot);
  if (IS_LITE && (!newer || newer.cookieSlot !== account.cookieSlot || newer.rememberMe === false)) slots.add(account.cookieSlot);
  const released = [...slots].filter((slot) => storedSlotOwner(slot, account.id) !== 'other');
  if (!newer) forgetSlotSignIn(account.id);
  return released;
}

/** Every slot an account signed in to, in any tab. */
export function recordedSlots(): number[] {
  return slotSignIns().map((entry) => entry.cookieSlot);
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
  const { authMode, cookieSlot, rememberMe = account.rememberMe, providerSession, signedInAt, username = account.username } = stored;
  return { ...renamedTo(account, username), authMode, cookieSlot: moved ? cookieSlot : account.cookieSlot, rememberMe, providerSession, signedInAt };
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

/** The last sign-in to `slot`, in any tab, as {@link slotSignedInSince} compares it. */
export function lastSignInTo(slot: number): string | undefined {
  const last = slotSignIns().find((entry) => entry.cookieSlot === slot);
  return last && `${last.id} ${last.signInId ?? ''}`;
}

/**
 * Whether `slot` is an account's that is signed in, here or by another tab since this page noted
 * `before` (lastSignInTo): this tab can still list an account there that waits. The record of an
 * earlier sign-in stays while its account waits, so only another one counts.
 */
export function slotSignedInSince(slot: number, before: string | undefined): boolean {
  const last = lastSignInTo(slot);
  if (last && last !== before) return true;
  return [...useAccountStore.getState().accounts, ...(storedAccounts() ?? [])]
    .some((account) => account.cookieSlot === slot && !account.awaitingSignIn);
}

/** The stored list no longer has the target waiting for this sign-in on its slot. */
function targetGoneFromStoredList(target: AccountEntry): boolean {
  const stored = storedAccounts();
  return !!stored && !stored.some((account) => account.id === target.id && account.cookieSlot === target.cookieSlot && account.awaitingSignIn);
}

/** The target as another tab left it that signed it in at its server meanwhile; undefined when it still waits, or is gone. */
export function signedInMeanwhile(target: AccountEntry): AccountEntry | undefined {
  const stored = storedAccounts()?.find((account) => account.id === target.id);
  if (!stored || stored.awaitingSignIn || storedSlotOwner(stored.cookieSlot, target.id) !== 'own') return undefined;
  if (signedInAtOtherServer(target.id, target.serverUrl)) return undefined;
  return { ...target, ...movedBySignIn(target), cookieSlot: stored.cookieSlot };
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

/** `otherName`: signed in to under another name than the target's. */
async function isTargetsSession(client: JMAPClient, target: AccountEntry, otherName = false): Promise<boolean> {
  if (otherName || target.id !== ownName(target)) return isAccountsSession(client, target);
  const candidates = await connectedAccountCandidates(client, target.serverUrl);
  const accepted = new Set([target.id, ...(target.serverIdentifiers ?? []), generateAccountId(target.email, target.serverUrl)]);
  // Before the owner is asked: the row's id is made from its own name, so there
  // can't be a second row for whoever has that name now. What is kept here of
  // another owner is set aside (lib/offline/state.ts checkStoreOwner). Any other
  // name, the session's last one too, can be somebody else's by now.
  if (sessionIdOf(client, target.serverUrl) === ownName(target).toLowerCase()) return true;
  if (isOthersSignIn(client, target)) return false;
  if (isNamedAs(client, target)) return true;
  const session = sessionIdOf(client, target.serverUrl);
  if (session && loginNames(target).includes(session)) return true;
  // Several accounts can send from one address, so alone it isn't enough.
  // A password was typed under the target's own name, and the server took it.
  const owner = mailboxOwner(client) ?? target.mailboxOwner;
  const typed = client.getTypedUsername?.();
  const underItsName = !!typed && generateAccountId(typed, target.serverUrl) === ownName(target) && (!session || !owner);
  const addressCounts = underItsName || hasOnlyAddress(client, target);
  return (addressCounts && candidates.some((id) => accepted.has(id))) || isRenamedSignIn(client, target, candidates);
}

/**
 * A targeted sign-in must not revive a removed entry or reveal another login's
 * mail. `ownSlot`: it writes to a slot of its own instead of the target's, and
 * the caller clears that one.
 */
export async function verifySignInTarget(get: AuthGet, client: JMAPClient, target: AccountEntry | undefined, { ownSlot = false } = {}): Promise<void> {
  if (!target) return;
  const itsOwn = await isTargetsSession(client, target, ownSlot);
  const current = useAccountStore.getState().getAccountById(target.id);
  const gone = !current?.awaitingSignIn || current.cookieSlot !== target.cookieSlot || current.serverUrl !== target.serverUrl
    || targetGenerations.get(target) !== (signInGenerations.get(target.id) ?? 0)
    // Signed in by another tab a moment earlier, this is one more sign-in to it.
    || (targetGoneFromStoredList(target) && signedInMeanwhile(target)?.cookieSlot !== target.cookieSlot);
  if (gone || !itsOwn) {
    client.disconnect();
    const failure = new Error(gone ? NOT_WAITING : OTHER_ACCOUNT);
    if (ownSlot) throw failure;
    const other = otherSlotOwner(target.cookieSlot, target.id);
    if (other) {
      await releaseTakenSlot(get, other);
    } else {
      const owner = useAccountStore.getState().accounts.find((account) => account.cookieSlot === target.cookieSlot);
      if (!owner || owner.awaitingSignIn) await clearSlotCredentials(target.cookieSlot);
    }
    throw failure;
  }
}

/**
 * A sign-in that goes on as one more to an account another tab signed in
 * meanwhile (signedInMeanwhile): the account still has to be there on that
 * slot, and the mailbox has to be its own. `written`: tokens are in the slot
 * already.
 */
export async function verifyJoinedSignIn(get: AuthGet, client: JMAPClient, joined: AccountEntry, written: boolean): Promise<void> {
  const itsOwn = !isOthersSignIn(client, joined) && await isTargetsSession(client, joined);
  const gone = signedInMeanwhile(joined)?.cookieSlot !== joined.cookieSlot;
  if (!gone && itsOwn) return;
  client.disconnect();
  if (written) {
    const other = otherSlotOwner(joined.cookieSlot, joined.id);
    if (other) await releaseTakenSlot(get, other);
    else await clearSlotCredentials(joined.cookieSlot);
  }
  throw new Error(gone ? NOT_WAITING : OTHER_ACCOUNT);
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

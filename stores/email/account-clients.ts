import { errorMessage } from "@/lib/error-message";
import type { Email, Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useSettingsStore } from "@/stores/settings-store";
import { hiddenSharedMailIds } from "@/lib/shared-mail-visibility";
import { dedupeUnifiedAccounts, unifiedServerKey, type UnifiedAccountClient } from "@/lib/unified-mailbox";
import { usePolicyStore } from "@/stores/policy-store";
import { useAuthStore } from "@/stores/auth-store";
import { useAccountStore } from "@/stores/account-store";
import { loginClient, mailboxesInView, resolveActionClient, sourceMailboxesKey } from "@/stores/email/routing";
import { listedRowsAccount } from "@/stores/email/rows-account";
import { emailState, setEmailState } from "@/stores/email/store-handle";
import type { StoreGet } from "@/stores/email/types";
import { mapFor } from '@/lib/map-for';

/**
 * Folder lists of the logins in the unified scope, shared between builds.
 *
 * The scope is rebuilt on every connection while a browser restores its
 * logins, on every background push and on every unified browse, load-more and
 * search - and each build used to ask every login for its folders again, one
 * login after the other. With ten logins that was ten full `Mailbox/get`s per
 * build and over a hundred in the first seconds. A list is now fetched once,
 * shared by every build that wants it while in flight, and reused until that
 * login reports a change (see {@link invalidateUnifiedMailboxes}, called from
 * the push handlers). The time limit is a backstop for a change whose push was
 * lost, not the freshness mechanism.
 */
const UNIFIED_MAILBOX_TTL_MS = 60_000;

let unifiedMailboxGeneration = 0;

/** The fetched folders, with the ones shown now for the accounts that couldn't answer, each account where it was. */
export function withUnansweredAccounts(fetched: { mailboxes: Mailbox[]; failedAccountIds?: string[] }, shown: Mailbox[]): Mailbox[] {
  const failed = new Set(fetched.failedAccountIds);
  const kept = shown.filter((mb) => mb.accountId !== undefined && failed.has(mb.accountId));
  if (kept.length === 0) return fetched.mailboxes;
  const order = [...new Set([...shown, ...fetched.mailboxes].map((mb) => mb.accountId))];
  return [...fetched.mailboxes, ...kept].sort((a, b) => order.indexOf(a.accountId) - order.indexOf(b.accountId));
}

const unifiedMailboxCache = new WeakMap<object, Map<boolean, { at: number; generation: number; state?: string; promise: Promise<Mailbox[]> }>>();

/**
 * `fresh` is true only for the build that started the fetch. Only that build
 * publishes the list into `accountMailboxes`: a reused one may be older than
 * what the store holds now - optimistic updates land there directly - and
 * writing it back would snap a just-changed counter back to its old value.
 */
async function unifiedMailboxesFor(
  client: IJMAPClient,
  includeGroup: boolean,
): Promise<{ mailboxes: Mailbox[]; fresh: boolean; failedAccountIds?: string[] }> {
  const perClient = mapFor(unifiedMailboxCache, client);
  const hit = perClient.get(includeGroup);
  if (hit && hit.generation === unifiedMailboxGeneration && Date.now() - hit.at < UNIFIED_MAILBOX_TTL_MS) {
    return { mailboxes: await hit.promise, fresh: false };
  }
  let failedAccountIds: string[] | undefined;
  const entry: { at: number; generation: number; state?: string; promise: Promise<Mailbox[]> } = {
    at: Date.now(),
    generation: unifiedMailboxGeneration,
    state: client.getKnownState?.('Mailbox'),
    promise: (includeGroup ? client.getAllMailboxes({ onFailedAccounts: (ids) => { failedAccountIds = ids; } }) : client.getMailboxes()).then((list) => {
      entry.state = client.getKnownState?.('Mailbox') ?? entry.state;
      return list;
    }),
  };
  perClient.set(includeGroup, entry);
  const drop = () => { if (perClient.get(includeGroup) === entry) perClient.delete(includeGroup); };
  entry.promise.catch(drop);
  const mailboxes = await entry.promise;
  // A list that lacks an account is not kept: the next one asks again.
  if (failedAccountIds?.length) drop();
  return { mailboxes, fresh: true, failedAccountIds };
}

/**
 * Puts one login's folder list into `accountMailboxes` through the same cache
 * the unified scope uses, so the two never fetch the same list twice and a
 * list already there is not fetched again until that login reports a change.
 */
export async function loadAccountMailboxes(
  client: IJMAPClient,
  accountId: string,
  opts: { withShared?: boolean } = {},
): Promise<boolean> {
  const withShared = opts.withShared ?? false;
  try {
    const { mailboxes, fresh, failedAccountIds } = await unifiedMailboxesFor(client, withShared);
    // Signed out meanwhile: the list is that session's, not the next one's.
    if (loginClient(accountId) !== client) return true;
    const state = emailState();
    if (!fresh && state.accountMailboxes[accountId] && (!withShared || state.accountSharedMailboxes[accountId])) return true;
    // With the shared ones the list is getAllMailboxes: own folders go where
    // they always went, the shared ones beside them.
    const own = withShared ? mailboxes.filter((m) => !m.isShared) : mailboxes.slice();
    setEmailState((state) => ({
      accountMailboxes: { ...state.accountMailboxes, [accountId]: own },
      ...(withShared
        ? { accountSharedMailboxes: {
            ...state.accountSharedMailboxes,
            [accountId]: withUnansweredAccounts({ mailboxes: mailboxes.filter((m) => m.isShared), failedAccountIds }, state.accountSharedMailboxes[accountId] ?? []),
          } }
        : {}),
    }));
    return true;
  } catch (error) {
    console.error(`Failed to fetch mailboxes for account ${accountId}:`, error);
    return false;
  }
}

/** Seeds the per-client unified mailbox cache from a full Mailbox/get fetch. */
export function seedUnifiedMailboxes(client: IJMAPClient, mailboxes: Mailbox[]): void {
  if (mailboxes.length === 0) return;
  const now = Date.now();
  const state = client.getKnownState?.('Mailbox');
  const entry = { at: now, generation: unifiedMailboxGeneration, state };
  unifiedMailboxCache.set(client, new Map([
    [true, { ...entry, promise: Promise.resolve(mailboxes) }],
    [false, { ...entry, promise: Promise.resolve(mailboxes.filter((m) => !m.isShared)) }],
  ]));
}

/** Whether the unified mailbox cache for `client` still matches the given live `Mailbox` state token. */
export function unifiedMailboxMatchesState(client: object, includeGroup: boolean, state: string): boolean {
  const hit = unifiedMailboxCache.get(client)?.get(includeGroup);
  return !!hit && hit.generation === unifiedMailboxGeneration && Date.now() - hit.at < UNIFIED_MAILBOX_TTL_MS && hit.state === state;
}

/**
 * Forgets the folder lists cached for the unified scope: one login's, when it
 * reports a change, or every login's when called without an argument.
 */
export function invalidateUnifiedMailboxes(client?: object): void {
  if (client) unifiedMailboxCache.delete(client);
  else unifiedMailboxGeneration++;
}

/**
 * The options every unified browse, load-more, search and refresh builds its
 * account list with. Without the cross-account option (the user's opt-in plus
 * the admin feature) the scope is the active login, so another login's mail
 * never lands in this one's Unified Inbox (#1964).
 */
export function unifiedScopeOptions(): { includeGroup: boolean; scopeToClientAccountId?: string | null } {
  const settings = useSettingsStore.getState();
  const crossAccount = settings.unifiedCrossAccount
    && usePolicyStore.getState().isFeatureEnabled('unifiedCrossAccountEnabled');
  return {
    includeGroup: settings.includeGroupInUnified,
    scopeToClientAccountId: crossAccount
      ? undefined
      : (useAccountStore.getState().activeAccountId ?? null),
  };
}

/**
 * Resolves the store-side mailbox ids that make up a personal account's
 * contribution to the unified cross views (All mail / Unread / Starred), honoring
 * that account's `allMailFolderIds` folder selection. Returns `undefined` when the
 * account has no explicit selection, so the cross views fall back to their
 * role-exclusion default (inbox + custom folders). An explicit `[]` selection
 * yields an empty list (no own folders). `ownMailboxes` must already exclude
 * shared folders - the picker only ever scopes the user's own folders.
 */
function resolveCrossIncludedMailboxIds(accountId: string, ownMailboxes: Mailbox[]): string[] | undefined {
  const configured = useSettingsStore.getState().allMailFolderIds[accountId];
  if (configured === undefined) return undefined;
  const selected = new Set(configured);
  return ownMailboxes.filter((mb) => selected.has(mb.id)).map((mb) => mb.id);
}

/**
 * Builds the `UnifiedAccountClient[]` list used by every unified fan-out
 * action (browse, load-more, search). Each entry has a JMAP client plus a
 * fresh mailbox list so the helpers can resolve the role mailbox per account.
 * An account whose mailbox fetch fails has no folders and a `loadError`, which
 * the unified result carries in its per-account error map.
 *
 * When `includeGroup` is true, also emits one synthetic entry per shared
 * owner account reachable through each logged-in client. The shared entries
 * are flagged with `isShared: true` so `lib/unified-mailbox.ts` routes JMAP
 * requests via `originalId` + owner accountId.
 *
 * When `scopeToClientAccountId` is set, only the matching logged-in account
 * (and the shared owners reachable through its client) is built - this keeps
 * the unified mailbox within a single account boundary. Omitting it spans every
 * logged-in account (the cross-account sub-option).
 *
 * Personal entries carry `crossIncludedMailboxIds` derived from the account's
 * `allMailFolderIds` folder selection, restricting the All mail / Unread /
 * Starred cross views to the chosen own folders (shared entries are left
 * unrestricted so all their folders are included).
 *
 * A folder reachable through several logins (owner + grantee, or two grantees)
 * is kept only once - see `dedupeUnifiedAccounts`.
 */
export async function buildUnifiedAccountClients(
  opts: { includeGroup?: boolean; scopeToClientAccountId?: string | null } = {},
): Promise<UnifiedAccountClient[]> {
  const { includeGroup = false, scopeToClientAccountId } = opts;
  // undefined explicitly spans all logins. During sign-out the selected
  // login can be null while other clients are still connected.
  if (scopeToClientAccountId === null) return [];
  const authAccounts = useAccountStore.getState().accounts.filter(
    (a) => a.isConnected && (scopeToClientAccountId === undefined || a.id === scopeToClientAccountId),
  );
  const allClients = useAuthStore.getState().getAllConnectedClients();
  const built: UnifiedAccountClient[] = [];
  // Per-account mailbox lists gathered here are cached into `accountMailboxes`
  // after the fan-out so single-email actions can resolve role-based
  // destinations (trash/archive) in the email's own account (issue #281).
  const fetchedMailboxes: Record<string, Mailbox[]> = {};
  const ownLoginJmapIds = new Set<string>();
  for (const a of authAccounts) {
    const c = allClients.get(a.id);
    if (c) ownLoginJmapIds.add(`${unifiedServerKey(c)} ${c.getAccountId()}`);
  }
  // Every login at once rather than one after the other: the slowest login,
  // not the sum of all of them, bounds how long the scope takes.
  const fetched = await Promise.allSettled(authAccounts.map(async (a) => {
    const c = allClients.get(a.id);
    if (!c) return null;
    try {
      return { a, c, ...(await unifiedMailboxesFor(c, includeGroup)) };
    } catch (error) {
      return { a, c, mailboxes: [], fresh: false, loadError: errorMessage(error) };
    }
  }));
  for (const result of fetched) {
    if (result.status !== 'fulfilled' || !result.value) continue;
    const { a, c, mailboxes, fresh } = result.value;
    if ('loadError' in result.value) {
      built.push({ accountId: a.id, accountLabel: a.label || a.email, client: c, mailboxes: [], clientAccountId: a.id, jmapAccountId: c.getAccountId(), isShared: false, loadError: result.value.loadError });
      continue;
    }
    // A reused list never overwrites a live one, but fills a key nothing has published yet.
    const publish = (key: string, list: Mailbox[]) => {
      if (fresh || !emailState().accountMailboxes[key]) fetchedMailboxes[key] = list;
    };
    const ownMailboxes = includeGroup
      ? mailboxes.filter((m) => !m.isShared)
      : mailboxes.slice();
    // Primary JMAP account id of this login. Stamped onto personal emails as
    // `sourceAccountId`; equals the client's primary so passing it to JMAP is a
    // no-op (no namespacing) — keeps personal behavior identical while making
    // resolution branch-free against shared sources.
    const primaryJmapId = c.getAccountId();
    built.push({ accountId: a.id, accountLabel: a.label || a.email, client: c, mailboxes: ownMailboxes, clientAccountId: a.id, jmapAccountId: primaryJmapId, isShared: false, crossIncludedMailboxIds: resolveCrossIncludedMailboxIds(a.id, ownMailboxes),
      customFolders: useSettingsStore.getState().enableUnifiedMailbox && usePolicyStore.getState().isFeatureEnabled('crossAllViewEnabled')
        ? useSettingsStore.getState().customUnifiedFolders?.[a.id] : undefined });
    publish(a.id, ownMailboxes);
    // Also cache under the JMAP id so `accountMailboxes[email.sourceAccountId]`
    // resolves uniformly for personal and shared sources alike, and under
    // login plus JMAP id, which stays apart when another login's server uses
    // the same account id (sourceMailboxes).
    publish(primaryJmapId, ownMailboxes);
    publish(sourceMailboxesKey(a.id, primaryJmapId), ownMailboxes);

    if (includeGroup) {
      const sharedByOwner = new Map<string, Mailbox[]>();
      for (const m of mailboxes) {
        if (!m.isShared || !m.accountId) continue;
        const list = sharedByOwner.get(m.accountId) ?? [];
        list.push(m);
        sharedByOwner.set(m.accountId, list);
      }
      const excluded = hiddenSharedMailIds(useSettingsStore.getState().unifiedExcludedSharedAccounts, a.id);
      for (const [ownerId, ownerMailboxes] of sharedByOwner) {
        const label = ownerMailboxes.find((m) => m.accountName)?.accountName || ownerId;
        // Left out of the unified mailbox one by one (#962). Its folders
        // are still listed for actions below, only the merged views skip it.
        if (!excluded.includes(ownerId)) built.push({
          accountId: ownerId,
          accountLabel: label,
          client: c,
          mailboxes: ownerMailboxes,
          clientAccountId: a.id,
          jmapAccountId: ownerId,
          isShared: true,
        });
        // Cache the owner's mailbox list keyed by its JMAP id so single-email
        // and batch actions can resolve role-based destinations (trash/archive)
        // in the owner account instead of falling back to the active account.
        // When the owner is logged in too, its own (un-namespaced) list wins:
        // dedupeUnifiedAccounts routes that folder through the owner's login.
        if (!ownLoginJmapIds.has(`${unifiedServerKey(c)} ${ownerId}`)) publish(ownerId, ownerMailboxes);
        publish(sourceMailboxesKey(a.id, ownerId), ownerMailboxes);
      }
    }
  }
  if (Object.keys(fetchedMailboxes).length > 0) {
    setEmailState((state) => ({
      accountMailboxes: { ...state.accountMailboxes, ...fetchedMailboxes },
    }));
  }
  return dedupeUnifiedAccounts(built);
}

/**
 * The accounts a tag view spans: the active/viewing login's own account plus
 * every group/shared owner whose folders that login can see (#1038).
 *
 * A tag keyword is set on messages in all of them, so the sidebar tag entry
 * fans out over the whole set instead of only the account of the folder that
 * happened to be selected. Built synchronously from the mailbox list the
 * sidebar already holds (own + delegated folders), so no extra round trip.
 * Every entry reaches the server through the same login client; shared
 * entries are flagged so JMAP requests target the owner's accountId.
 */
export function buildTagViewAccountClients(get: StoreGet, passedClient: IJMAPClient): UnifiedAccountClient[] {
  const client = resolveActionClient(get, passedClient);
  const mailboxes = mailboxesInView(get());
  const state = get();
  const auth = useAuthStore.getState();
  // AccountEntry.id of the login this client belongs to (`getClientForAccount`
  // key), stamped as `sourceClientAccountId` so actions resolve the client.
  let clientAccountId: string | undefined;
  for (const [id, c] of auth.getAllConnectedClients()) {
    if (c === client) { clientAccountId = id; break; }
  }
  clientAccountId ??= state.viewingAccountId ?? auth.activeAccountId ?? client.getAccountId();
  const primaryJmapId = client.getAccountId();
  const account = useAccountStore.getState().getAccountById(clientAccountId);

  const own = mailboxes.filter((m) => !m.isShared);
  const built: UnifiedAccountClient[] = [{
    accountId: clientAccountId,
    accountLabel: account?.label || account?.email || primaryJmapId,
    client,
    mailboxes: own,
    clientAccountId,
    jmapAccountId: primaryJmapId,
    isShared: false,
  }];

  const sharedByOwner = new Map<string, Mailbox[]>();
  for (const m of mailboxes) {
    if (!m.isShared || !m.accountId || m.accountId === primaryJmapId) continue;
    const list = sharedByOwner.get(m.accountId) ?? [];
    list.push(m);
    sharedByOwner.set(m.accountId, list);
  }
  for (const [ownerId, ownerMailboxes] of sharedByOwner) {
    built.push({
      accountId: ownerId,
      accountLabel: ownerMailboxes.find((m) => m.accountName)?.accountName || ownerId,
      client,
      mailboxes: ownerMailboxes,
      clientAccountId,
      jmapAccountId: ownerId,
      isShared: true,
    });
  }
  return built;
}

/**
 * The hits of a search in one account, as the list holds them. A row without
 * source stamps is taken for a message of the open folder's account
 * (resolveViewAccountId), and message ids repeat between accounts. So the hits
 * of a search limited to a folder of another account say where they are from,
 * as those of a search over all folders do: the account that was asked, never
 * the open folder's. `accountId`: the shared account asked, undefined for the
 * login's own.
 */
export function withHitSource(get: StoreGet, passedClient: IJMAPClient, accountId: string | undefined, emails: Email[]): Email[] {
  if (emails.length === 0 || accountId === listedRowsAccount({
    mailboxes: mailboxesInView(get()), selectedMailbox: get().selectedMailbox, searchActive: false, searchMailboxId: '',
  })) return emails;
  const [own, ...shared] = buildTagViewAccountClients(get, passedClient);
  const source = accountId ? shared.find((a) => a.accountId === accountId) : own;
  return emails.map((email) => ({
    ...email,
    accountId: source?.accountId ?? accountId,
    accountLabel: source?.accountLabel ?? accountId,
    sourceClientAccountId: own.clientAccountId,
    sourceAccountId: accountId ?? own.jmapAccountId,
  }));
}

/**
 * The accounts a tag view lists: all of them, or only the group account
 * whose shared tag was picked in the sidebar (selectedKeywordAccountId).
 */
export function tagViewAccounts(get: StoreGet, passedClient: IJMAPClient): UnifiedAccountClient[] {
  const built = buildTagViewAccountClients(get, passedClient);
  const scoped = get().selectedKeywordAccountId;
  return scoped ? built.filter((account) => account.jmapAccountId === scoped) : built;
}

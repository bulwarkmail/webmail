import { trashIds } from '@/lib/folder-trash';
import { currentStoreEpoch } from "@/lib/store-epoch";
import { scopedId, splitScopedId } from "@/lib/jmap/scoped-ids";
import { jmapIdOf } from "@/lib/unified-mailbox";
import type { Email, Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { isFilterEmpty } from "@/lib/jmap/search-utils";
import { isAllFoldersSearchScope } from "@/lib/search-scope-folders";
import { useAuthStore } from "@/stores/auth-store";
import { useAccountStore } from "@/stores/account-store";
import { actionKeyFor, markOrigin, originOf, serverOf, splitActionKey, type MailOrigin } from "@/lib/mail-origin";
import { listedOrOpen, singleEmailMatcher } from "@/stores/email/row-patches";
import type { DraftSource } from "@/lib/draft-source";
import { resolveSharedMailboxEmail } from "@/lib/reply-identity";
import { isUnscopedSearchActive } from "@/stores/email/search-helpers";
import type { BatchActionTarget, EmailActionSource, EmailBlobContext, EmailStore, EmailWriteSource, FolderChange, HeldMessage, MoveFolders, MoveUnavailableReason, StoreGet } from "@/stores/email/types";

/**
 * The client of `login`: its own, never another login's. The active login's
 * is the auth store's client.
 */
export function loginClient(login: string): IJMAPClient | undefined {
  const auth = useAuthStore.getState();
  return auth.getClientForAccount(login) ?? (login === auth.activeAccountId ? auth.client ?? undefined : undefined);
}

// No login has it. Not an empty name: that reads as none given, which is the active login.
const LOGIN_GONE = 'signed-out';

/**
 * The login and account a message was read from (lib/mail-origin.ts); undefined when it
 * doesn't say. The same mailbox can be signed in twice: `browsed` first, then the active
 * login. A login that is gone has no name and no client, so what is asked of it is refused.
 */
export function originSource(email: object | null | undefined, browsed?: string | null): { login: string; account: string; own: boolean } | undefined {
  const origin = originOf(email);
  if (!origin) return undefined;
  const auth = useAuthStore.getState();
  const isIts = (client: IJMAPClient | null | undefined) => !!client && client.getAccountId() === origin.own && serverOf(client.getServerUrl()) === origin.server;
  const login = [browsed, auth.activeAccountId].find((id) => !!id && isIts(loginClient(id)))
    ?? [...auth.getAllConnectedClients()].find(([, client]) => isIts(client))?.[0] ?? LOGIN_GONE;
  return { login, account: origin.account, own: origin.account === origin.own };
}

/** originSource as a DraftSource names it; undefined for a message with stamps, or one that doesn't say. */
export function readSource(email: SourceStamps, browsed?: string | null): DraftSource | undefined {
  const from = email.sourceAccountId ? undefined : originSource(email, browsed);
  return from && { localAccountId: from.login, accountId: from.own ? undefined : from.account };
}

/**
 * Where an unstamped message is, when that is not the open folder's login and account: the
 * folder says where a row is from only as long as the row is from it.
 */
export function sourceElsewhere(state: EmailStore, email: SourceStamps | null | undefined): { login: string; account: string; own: boolean } | undefined {
  if (!email || (email.sourceClientAccountId && email.sourceAccountId)) return undefined;
  const from = originSource(email, state.viewingAccountId);
  if (!from) return undefined;
  const view = viewSource(state);
  return from.login === view.login && from.account === view.account ? undefined : from;
}

/** `row` with its login and account on it, as in a list that mixes accounts, when it isn't of the open folder. */
export function withOwnSource<T extends SourceStamps>(state: EmailStore, row: T): T {
  const from = sourceElsewhere(state, row);
  return from ? { ...row, sourceClientAccountId: from.login, sourceAccountId: from.account } : row;
}

/** The login whose folders a change is for, taken once for all of its writes; null is the active one. */
export const loginOfChange = (get: StoreGet, change?: FolderChange): string | null =>
  (change?.ofActiveLogin ? null : get().viewingAccountId);

/**
 * The client for the view on screen: the login browsed in the Pro sidebar
 * (viewingAccountId), else the caller's. Undefined when the browsed login has
 * no client: its message and folder ids name other things in any other login.
 */
export function viewedClient(get: StoreGet, passedClient: IJMAPClient, viewingId = get().viewingAccountId): IJMAPClient | undefined {
  if (!viewingId) return passedClient;
  return loginClient(viewingId);
}

/** viewedClient, refused ("Not connected") when the browsed login has none. */
export function resolveActionClient(get: StoreGet, passedClient: IJMAPClient, viewingId?: string | null): IJMAPClient {
  const client = viewedClient(get, passedClient, viewingId);
  if (!client) throw new Error('Not connected');
  return client;
}

/**
 * The client of the login a row is stamped with. Never another login's once
 * that one is gone: its ids name other messages there.
 */
export function stampedClient(clientAccountId: string): IJMAPClient {
  const client = useAuthStore.getState().getClientForAccount(clientAccountId);
  if (!client) throw new Error('Not connected');
  return client;
}

/**
 * JMAP accountId for opening an email that carries no source stamps.
 *
 * Normally the selected folder decides: a shared/group folder's owner, else
 * the account's own (undefined). During an unscoped ("All folders") search
 * the hits come from the primary account even while a shared folder is
 * selected, so deriving the owner from that folder asks the wrong account and
 * `getEmail` returns nothing. In that case the caller's own account is used.
 * (#923) Since #1082 the unscoped search stamps its hits with their source
 * account (own or shared), so this only decides for the rare unstamped row,
 * e.g. one a plugin added to the results.
 */
export function resolveUnstampedEmailAccountId(opts: {
  mailboxes: Mailbox[];
  selectedMailbox: string | null | undefined;
  searchActive: boolean;
  searchMailboxId: string;
}): string | undefined {
  if (opts.searchActive && isAllFoldersSearchScope(opts.searchMailboxId)) return undefined;
  const mailbox = opts.mailboxes.find(mb => mb.id === opts.selectedMailbox);
  return mailbox?.isShared ? mailbox.accountId : undefined;
}

/**
 * The folders of the login on screen: the browsed login's list, else the
 * active login's. Folder ids repeat across logins, so while another login's
 * list isn't loaded there are none, never the active login's.
 */
export function mailboxesInView(state: Pick<EmailStore, 'viewingAccountId' | 'accountMailboxes' | 'mailboxes'>): Mailbox[] {
  if (state.viewingAccountId) {
    const own = state.viewingAccountId === useAuthStore.getState().activeAccountId;
    return state.accountMailboxes[state.viewingAccountId] ?? (own ? state.mailboxes : []);
  }
  return state.mailboxes;
}

/** mailboxesInView and, for a browsed login, the shared folders it reaches, which are kept apart: where a folder is looked up by its id. */
export function foldersInView(state: Pick<EmailStore, 'viewingAccountId' | 'accountMailboxes' | 'accountSharedMailboxes' | 'mailboxes'>): Mailbox[] {
  const shared = state.viewingAccountId ? state.accountSharedMailboxes[state.viewingAccountId] : undefined;
  return shared ? [...mailboxesInView(state), ...shared] : mailboxesInView(state);
}

/** The ids of the Trash folders of the login on screen (mailboxesInView). */
export function trashIdsInView(state: Pick<EmailStore, 'viewingAccountId' | 'accountMailboxes' | 'mailboxes'>): Set<string> {
  return trashIds(mailboxesInView(state));
}

/**
 * The folders a "Move to" picker offers for `emails` (an open message, a
 * row, a selection): the folder list of the login they are in, as the
 * sidebar lists it (for the active login its own and team folders). A
 * message's login is its stamp, else the login browsed, else the active one.
 * Folder ids repeat across logins, so another login's list never stands in:
 * messages of several logins, or of a login whose list isn't loaded or that
 * has no client, get no folders and the reason.
 */
export function moveFoldersFor(
  get: StoreGet, emails: ReadonlyArray<Pick<Email, 'sourceClientAccountId'>>,
  state: Pick<EmailStore, 'viewingAccountId' | 'accountMailboxes' | 'mailboxes'> = get(),
): MoveFolders {
  const auth = useAuthStore.getState();
  const loginOf = (email: Pick<Email, 'sourceClientAccountId'> | null) =>
    email?.sourceClientAccountId ?? originSource(email, state.viewingAccountId)?.login ?? state.viewingAccountId ?? auth.activeAccountId ?? null;
  const logins = new Set(emails.length > 0 ? emails.map(loginOf) : [loginOf(null)]);
  if (logins.size > 1) return { login: null, mailboxes: [], unavailable: 'several_logins' };
  const [login] = [...logins];
  if (login === LOGIN_GONE) return { login: null, mailboxes: [], unavailable: 'not_connected' };
  // No login named anywhere: the only folders there are.
  if (!login) return { login: null, mailboxes: state.mailboxes };
  const isActive = login === auth.activeAccountId;
  const client = auth.getClientForAccount(login) ?? (isActive ? auth.client : null);
  const list = isActive ? state.mailboxes : state.accountMailboxes[login];
  if (!client || !list) return { login: null, mailboxes: [], unavailable: 'not_connected' };
  if (isActive) return { login, mailboxes: list };
  // Another login's folders: named by its address, as its sidebar group is.
  const entry = useAccountStore.getState().getAccountById(login);
  return { login, mailboxes: list, owner: entry?.email || entry?.label || login };
}

/** A move to a folder that is not among the folders of the message's login, or with that login gone. */
export class MoveFolderUnavailableError extends Error {
  constructor(readonly reason: MoveUnavailableReason) {
    super(reason === 'several_logins' ? 'The messages are in several accounts' : 'The folder is not in this message\'s account');
    this.name = 'MoveFolderUnavailableError';
  }
}

export function resolveEmailBlobContext(
  get: StoreGet | null, email: Pick<Email, 'sourceClientAccountId' | 'sourceAccountId'> | null,
  passedClient: IJMAPClient | null,
): EmailBlobContext {
  // The reader's parts are also shown where no mail view has created the
  // store. There is then no browsed login, folder or search to go by.
  const state = get?.();
  const auth = useAuthStore.getState();
  const elsewhere = state ? sourceElsewhere(state, email) : undefined;
  if (elsewhere) {
    return { client: loginClient(elsewhere.login) ?? null, accountId: elsewhere.own ? undefined : elsewhere.account, clientAccountId: elsewhere.login };
  }
  const clientAccountId = email?.sourceClientAccountId ?? state?.viewingAccountId ?? undefined;
  // A stamped login must never fall back to another account: blob ids can collide.
  const client = clientAccountId
    ? auth.getClientForAccount(clientAccountId) ?? null
    : passedClient;
  const accountId = email?.sourceAccountId ?? resolveUnstampedEmailAccountId({
    mailboxes: state ? mailboxesInView(state) : [],
    selectedMailbox: state?.selectedMailbox,
    searchActive: !!state && (!!state.searchQuery || !isFilterEmpty(state.searchFilters)),
    searchMailboxId: state?.searchMailboxId ?? '',
  });
  return {
    client,
    accountId,
    clientAccountId: clientAccountId ?? (client === auth.client ? auth.activeAccountId ?? undefined : undefined),
  };
}

/**
 * Names the message an action is about, for the store: its key and, when it is neither
 * listed nor open there any more, where it is and the message as the caller holds it. The
 * action then goes to its own login and account, whatever the list shows.
 */
export function messageRef(get: StoreGet, email: Email): [emailKey: string, source?: HeldMessage] {
  const state = get();
  const key = actionKeyFor(email);
  const row = listedOrOpen(state, singleEmailMatcher(email.id, key));
  // A row that doesn't say where it is from is the open folder's.
  if (row && (originOf(row) || row.sourceAccountId || !sourceElsewhere(state, email))) return [key];
  const stamped = email.sourceClientAccountId && email.sourceAccountId;
  const from = stamped ? undefined : originSource(email, state.viewingAccountId);
  if (stamped) return [key, { clientAccountId: email.sourceClientAccountId!, accountId: email.sourceAccountId, email }];
  return from ? [key, { clientAccountId: from.login, accountId: from.own ? undefined : from.account, email }] : [key];
}

/** Where a single-message action with an EmailActionSource goes. */
export interface SourceActionContext {
  /** That login's client, never another's. */
  client: IJMAPClient;
  /** The JMAP account for the request; undefined for the login's own. */
  accountId: string | undefined;
  /** The folders of that account as this login lists them; empty when they are not loaded. */
  mailboxes: Mailbox[];
  /** Matches the list rows that are this message, in the list as it was when the action started. */
  isTarget: (email: Email) => boolean;
  /**
   * The same for a later state of the list: by the time the request comes
   * back another folder may be listed, where a row with the id is another
   * message. Patches apply to the list as it is then.
   */
  matcherFor: (state: EmailStore) => (email: Email) => boolean;
  /** The listed row that is this message, if one is listed. */
  row: Email | undefined;
}

/**
 * The login and JMAP account of a list row. A stamped row says where it is
 * from. An unstamped row is in the account of the folder it is listed in,
 * reached through the login browsed.
 */
export function listRowSource(state: EmailStore): (email: SourceStamps) => { login: string | undefined; account: string | undefined } {
  const view = viewSource(state);
  const seen = new Map<MailOrigin | undefined, { login: string | undefined; account: string | undefined }>();
  return (email) => {
    if (email.sourceClientAccountId && email.sourceAccountId) return { login: email.sourceClientAccountId, account: email.sourceAccountId };
    const origin = originOf(email);
    let source = seen.get(origin);
    if (!source) seen.set(origin, source = originSource(email, state.viewingAccountId) ?? view);
    return source;
  };
}

/** Whether a message is of the login and account of the open folder, by its stamps or where it was read. */
export function isOfOpenFolder(state: EmailStore, email: SourceStamps): boolean {
  const { login, account } = listRowSource(state)(email);
  const view = viewSource(state);
  return login === view.login && (!account || !view.account || account === view.account);
}

/** Whether `folder`, one of the login on screen, is of the message's login and account. */
export function isInAccountOf(state: EmailStore, email: SourceStamps, folder: Mailbox): boolean {
  const { login, account } = listRowSource(state)(email);
  return login === viewSource(state).login && (!account || !folder.accountId || account === folder.accountId);
}

/** The login and account of the open folder. */
function viewSource(state: EmailStore): { login: string | undefined; account: string | undefined } {
  const auth = useAuthStore.getState();
  const viewLogin = state.viewingAccountId ?? auth.activeAccountId ?? undefined;
  const viewAccount = resolveUnstampedEmailAccountId({
    mailboxes: mailboxesInView(state),
    selectedMailbox: state.selectedMailbox,
    searchActive: !!state.searchQuery || !isFilterEmpty(state.searchFilters),
    searchMailboxId: state.searchMailboxId,
  }) ?? (viewLogin ? loginClient(viewLogin)?.getAccountId?.() : undefined);
  return { login: viewLogin, account: viewAccount };
}

/** Matches the list rows that are message `emailId` of `login` and JMAP account `accountId` (listRowSource). */
export function sourceRowMatcher(state: EmailStore, emailId: string, login: string, accountId: string | undefined): (email: Email) => boolean {
  const sourceOf = listRowSource(state);
  return (email) => {
    if (!accountId || email.id !== emailId) return false;
    const source = sourceOf(email);
    return source.login === login && source.account === accountId;
  };
}

/**
 * The folders of JMAP account `accountId` as `login` lists them. A folder
 * without an account id is one of the login's own account.
 */
export function accountFolders(
  state: Pick<EmailStore, 'accountMailboxes' | 'mailboxes'> & Partial<Pick<EmailStore, 'accountSharedMailboxes'>>,
  login: string, accountId: string, ownAccountId: string | undefined,
): Mailbox[] {
  const cached = state.accountMailboxes[sourceMailboxesKey(login, accountId)];
  if (cached) return cached;
  const list = login === useAuthStore.getState().activeAccountId
    ? state.mailboxes
    : [...(state.accountMailboxes[login] ?? []), ...(state.accountSharedMailboxes?.[login] ?? [])];
  return list.filter((mailbox) => (mailbox.accountId
    ? mailbox.accountId === accountId
    : !mailbox.isShared && accountId === ownAccountId));
}

/** Drops stale unified per-account snapshots (`login|account`) when `login`'s folders refresh or change. */
export function dropSourceMailboxSnapshots(
  accountMailboxes: Record<string, Mailbox[]>,
  login: string | null | undefined,
  accountId?: string,
): Record<string, Mailbox[]> {
  if (!login) return accountMailboxes;
  if (accountId) {
    const key = sourceMailboxesKey(login, accountId);
    if (!(key in accountMailboxes)) return accountMailboxes;
    const next = { ...accountMailboxes };
    delete next[key];
    return next;
  }
  const prefix = `${login}|`;
  if (!Object.keys(accountMailboxes).some((key) => key.startsWith(prefix))) return accountMailboxes;
  return Object.fromEntries(Object.entries(accountMailboxes).filter(([key]) => !key.startsWith(prefix)));
}

/** Throws "Not connected" when the source's login has no client. */
export function resolveSourceActionContext(get: StoreGet, source: EmailActionSource, emailId: string): SourceActionContext {
  const state = get();
  const client = loginClient(source.clientAccountId);
  if (!client) throw new Error('Not connected');
  const own = client.getAccountId();
  const account = source.accountId ?? own;
  const matcherFor = (current: EmailStore) => sourceRowMatcher(current, emailId, source.clientAccountId, account);
  const isTarget = matcherFor(state);
  return {
    client,
    accountId: account === own ? undefined : account,
    mailboxes: accountFolders(state, source.clientAccountId, account, own),
    isTarget,
    matcherFor,
    row: state.emails.find(isTarget),
  };
}

/** The source account's folders, asked from its server when this login's list isn't loaded. */
export async function sourceActionFolders(context: SourceActionContext): Promise<Mailbox[]> {
  if (context.mailboxes.length > 0) return context.mailboxes;
  return (await context.client.getMailboxes(context.accountId)).map(m => m.isShared ? namespacedFolder(m) : m);
}

/** Whether a message is in `mailbox`, a folder of the message's own account. */
export function inAccountFolder(email: Pick<Email, 'mailboxIds'> | undefined, mailbox: Mailbox): boolean {
  const ids = email?.mailboxIds;
  if (!ids) return false;
  return !!ids[mailbox.id] || (!!mailbox.originalId && !!ids[mailbox.originalId]);
}

/** The login and account of a row in the view on screen now (resolveEmailBlobContext). */
export function emailWriteSource(get: StoreGet | null, email: Pick<Email, 'sourceClientAccountId' | 'sourceAccountId'>, passedClient: IJMAPClient | null): EmailWriteSource {
  const { clientAccountId, accountId } = resolveEmailBlobContext(get, email, passedClient);
  return { clientAccountId, accountId };
}

/**
 * What a link to a row in the view on screen names besides its id, as ids
 * repeat across accounts and logins (#1351): the login it is read through,
 * the active one's too, and the JMAP account when it is not the login's own.
 * The Pro shell opens no message from an address that names no login.
 */
export function emailLinkSource(get: StoreGet | null, email: Pick<Email, 'sourceClientAccountId' | 'sourceAccountId'>): { ownerAccountId: string | null; loginId: string | null } {
  const auth = useAuthStore.getState();
  const { client, accountId, clientAccountId } = resolveEmailBlobContext(get, email, auth.client);
  return {
    ownerAccountId: accountId && accountId !== client?.getAccountId() ? accountId : null,
    loginId: clientAccountId ?? auth.activeAccountId ?? null,
  };
}

/**
 * The owner JMAP accountId of the shared/group folder currently being viewed
 * directly (the "Shared" sidebar section, non-unified), or `undefined` for a
 * normal own-account view. Emails in this view are undecorated (no
 * `sourceAccountId`) and are reached through the ACTIVE client, but their
 * mutations must carry this accountId — otherwise JMAP `Email/set` is sent to
 * the user's own account, where it silently no-ops (Stalwart returns the ids as
 * `updated: null` with an unchanged state, not `notUpdated`) and the change is
 * lost on the next reload. Mirrors `fetchEmails` and the single-email path.
 */
export function resolveViewAccountId(get: StoreGet): string | undefined {
  const state = get();
  const mb = mailboxesInView(get()).find(m => m.id === state.selectedMailbox);
  return mb?.isShared ? mb.accountId : undefined;
}

/**
 * Resolve a store-side mailbox id to the JMAP mutation target.
 *
 * Shared/group mailboxes use namespaced ids in the store (`accountId:id`) so
 * ids from different accounts cannot collide. JMAP `Mailbox/set`, however,
 * needs the owner's bare mailbox id plus the owner's accountId. The shared
 * account is still reached through the active/viewing login client; it does
 * not have a separately connected client of its own.
 *
 * If the owner also has a directly connected login on the same server, use that
 * client's primary account. Otherwise (the usual delegated/group case), keep
 * the active/viewing client and pass the owner's accountId explicitly.
 *
 * Throws when that login's list doesn't have the folder: in another login the
 * same id is another folder.
 */
export function resolveMailboxMutationContext(
  get: StoreGet, passedClient: IJMAPClient,
  storeMailboxId: string,
  viewingId = get().viewingAccountId,
): {
  client: IJMAPClient;
  mailboxId: string;
  accountId: string | undefined;
  ownerAccountId: string | undefined;
} {
  const mailbox = mailboxesInView({ ...get(), viewingAccountId: viewingId }).find((mb) => mb.id === storeMailboxId);

  // No live mailbox object (a concurrent refresh dropped the shared account
  // while a rename/create prompt was open, or a caller passed a stale id):
  // recover the owner and the bare id from the namespaced store id itself.
  // Without this the raw `accountId:id` would be sent as a mailbox id AND the
  // owner would be lost, so the mutation - including the role-clearing sweep
  // in setMailboxRole - would be applied to the active personal account.
  const split = mailbox ? null : splitScopedId(storeMailboxId);
  // A scoped id names a folder only with an id after the account.
  const parsed = split?.id ? split : undefined;
  if (!mailbox && !parsed) throw new Error('Folder not found');

  const ownerAccountId = mailbox?.accountId ?? parsed?.accountId;
  const accountTarget = resolveMailboxAccountTarget(get, passedClient, ownerAccountId, viewingId);

  return {
    ...accountTarget,
    mailboxId: mailbox?.originalId || parsed?.id || storeMailboxId,
    ownerAccountId,
  };
}

export function resolveOwnerAccountTarget(
  client: IJMAPClient,
  ownerAccountId?: string,
): { client: IJMAPClient; accountId: string | undefined } {
  if (!ownerAccountId || client.getAccountId() === ownerAccountId) {
    return { client, accountId: undefined };
  }

  // A directly connected owner login can act on its own primary account. Match
  // it on server URL as well as account id: JMAP account ids are opaque
  // per-server values, so two logins on different servers can share one id and
  // matching on the id alone would route the mutation to a foreign server -
  // where that bare mailbox id may well exist and belong to someone else.
  const serverUrl = client.getServerUrl();
  for (const candidate of useAuthStore.getState().getAllConnectedClients().values()) {
    if (candidate.getAccountId() === ownerAccountId && candidate.getServerUrl() === serverUrl) {
      return { client: candidate, accountId: undefined };
    }
  }

  // The usual delegated/group case: reach the owner through the active client.
  return { client, accountId: ownerAccountId };
}

export function resolveMailboxAccountTarget(
  get: StoreGet, passedClient: IJMAPClient,
  ownerAccountId?: string,
  viewingId?: string | null,
): { client: IJMAPClient; accountId: string | undefined } {
  return resolveOwnerAccountTarget(resolveActionClient(get, passedClient, viewingId), ownerAccountId);
}

/**
 * Resolves the JMAP client, mailbox list, and JMAP accountId to use for a
 * single-email action.
 *
 * In aggregate views each email is decorated with its source reference:
 * `sourceClientAccountId` (the logged-in client it is reachable through) and
 * `sourceAccountId` (the owning JMAP account). The mutation must be routed to
 * that client/account, or it is sent to the active account whose server doesn't
 * know the id, so JMAP `Email/set` silently returns `notUpdated` and the change
 * is lost on the next reload (issue #281). We always pass `sourceAccountId` as
 * the JMAP accountId: for personal sources it equals the client's primary (a
 * no-op, no namespacing), for shared/group sources it targets the owner. The
 * owner's mailbox list (cached by `buildUnifiedAccountClients` under the login
 * and that JMAP id, see sourceMailboxes) resolves role-based destinations like
 * trash/archive.
 *
 * For the normal single-account / viewing-account flow this preserves the
 * existing behavior exactly: the active/viewing client, its mailbox list, and
 * the shared-mailbox accountId derived from the currently selected mailbox.
 */
export function resolveEmailActionContext(
  get: StoreGet, email: { sourceClientAccountId?: string; sourceAccountId?: string },
  passedClient: IJMAPClient,
): { client: IJMAPClient; mailboxes: Mailbox[]; accountId: string | undefined } {
  const state = get();
  // The stamps are honored whenever present, not only while `isUnifiedView`
  // is set: a stamped email (e.g. the open selection) can outlive the flag, and
  // bare ids collide across accounts, so the active client is never a safe
  // substitute for the stamped one, also not once that login is gone. (#847)
  if (email.sourceClientAccountId && email.sourceAccountId) {
    return {
      client: stampedClient(email.sourceClientAccountId),
      mailboxes: sourceMailboxes(state, email.sourceClientAccountId, email.sourceAccountId),
      accountId: email.sourceAccountId,
    };
  }
  const elsewhere = sourceElsewhere(state, email);
  if (elsewhere) {
    return {
      client: stampedClient(elsewhere.login),
      mailboxes: accountFolders(state, elsewhere.login, elsewhere.account, elsewhere.own ? elsewhere.account : ""),
      accountId: elsewhere.own ? undefined : elsewhere.account,
    };
  }
  const mailboxes = mailboxesInView(get());
  const currentMailbox = mailboxes.find((mb) => mb.id === state.selectedMailbox);
  return {
    client: resolveActionClient(get, passedClient),
    mailboxes,
    accountId: currentMailbox?.isShared ? currentMailbox.accountId : undefined,
  };
}

/** Whether a listed row is one of the messages a targeted call names: their ids only count in the target's account. */
export function isNamedBy(get: StoreGet, target: BatchActionTarget, email: Email): boolean {
  if (!target.emailIds.includes(email.id)) return false;
  const where = resolveEmailBlobContext(get, email, useAuthStore.getState().client);
  const own = target.client.getAccountId();
  return where.client === target.client && (where.accountId ?? own) === (target.accountId ?? own);
}

/**
 * Resolution for a keyword write, by email id.
 *
 * Same routing as `resolveEmailActionContext`, but only when the email is
 * actually known to the store. A keyword write can be triggered for a message
 * that is NOT the current selection - a Pro tab fetches its own email and does
 * not go through `selectedEmail` - and for those the selected mailbox says
 * nothing about the message's owner. Guessing from it would send an own-account
 * write to a shared account whenever a shared folder happened to be open, so an
 * unknown email keeps the previous behaviour instead: no explicit accountId,
 * i.e. the reaching client's own account.
 */
export function resolveKeywordActionContext(
  get: StoreGet, emailId: string,
  passedClient: IJMAPClient,
  emailKey?: string,
): { client: IJMAPClient; accountId: string | undefined } {
  const state = get();
  // By the row's key when given: in a merged view the bare id also matches
  // another account's namesake, whose account would receive the write.
  const isTarget = singleEmailMatcher(emailId, emailKey);
  const email = state.emails.find(isTarget)
    ?? (state.selectedEmail && isTarget(state.selectedEmail) ? state.selectedEmail : undefined);
  if (!email) {
    // Not listed any more: its key still says where it is.
    const origin = emailKey ? splitActionKey(emailKey).origin : undefined;
    if (origin) return resolveEmailActionContext(get, markOrigin({}, origin), passedClient);
    // It names a login and account of its own: never the ones on screen instead.
    if (emailKey && emailKey !== emailId) throw new Error('Message not found in the list');
    return { client: passedClient, accountId: undefined };
  }
  const { client, accountId } = resolveEmailActionContext(get, email, passedClient);
  return { client, accountId };
}

/**
 * The login ("user@host") a move into `mailbox` goes through: `listedBy`, the
 * login whose folder list it was picked from. A delegated/shared folder has
 * no separately-connected client, it's reached through that login. The
 * owner's own login is taken instead only when it is on the same server: JMAP
 * account ids are opaque per-server values, so a login on another server can
 * have the folder's account id as its own (as resolveMailboxAccountTarget).
 */
export function resolveDestLocalAccountId(mailbox: Mailbox, listedBy: string | null): string | null {
  if (!listedBy) return null;
  const jmapId = mailbox.accountId;
  const listing = loginClient(listedBy);
  if (jmapId && listing && listing.getAccountId() !== jmapId) {
    const serverUrl = listing.getServerUrl();
    for (const [localId, client] of useAuthStore.getState().getAllConnectedClients()) {
      if (client.getAccountId() === jmapId && client.getServerUrl() === serverUrl) return localId;
    }
  }
  return listedBy;
}

/**
 * Whether actions must route by each email's source stamps rather than by the
 * selected folder: the unified / cross-account views, a tag view (#1038) and
 * an "All folders" search (#1082) mix messages of several accounts, and the
 * hits of a search limited to a folder of another account than the open one's
 * are all of that account (withHitSource). Rows with stamps say so themselves,
 * whatever the list is called by then: once a search is cleared, its hits can
 * stand below rows of the open folder, which have none. `rows`: the ones asked
 * about, the whole list by default.
 */
export function isAggregateListView(get: StoreGet, rows: SourceStamps[] = get().emails): boolean {
  return isMergedList(get()) || rows.some((e) => !!e.sourceClientAccountId && !!e.sourceAccountId);
}

export type SourceStamps = Pick<Email, 'sourceClientAccountId' | 'sourceAccountId'>;

/** Whether the list is one that mixes accounts by what it shows: a unified or tag view, or an "All folders" search. */
export function isMergedList(s: EmailStore): boolean {
  return s.isUnifiedView || !!s.selectedKeyword || isUnscopedSearchActive(s);
}

/**
 * Key of the folder list of one source of an aggregate list in
 * `accountMailboxes`: the login plus the JMAP account. The list is cached
 * under the bare JMAP id as well, but with two logins that share account ids
 * that entry holds whichever login's list was fetched last.
 */
export function sourceMailboxesKey(clientAccountId: string, jmapAccountId: string): string {
  return `${clientAccountId}|${jmapAccountId}`;
}

/**
 * The folders a source's role-based destinations (Archive, Junk, Inbox,
 * Deleted Items) come from: the list cached for its login and account, else
 * that login's folder list narrowed to the account: a tag view and an "All
 * folders" search stamp their rows too, but only the unified views fill that
 * cache. Never the list cached under the bare account id, which holds
 * whichever login's list was fetched last when two logins share account ids.
 */
export function sourceMailboxes(
  state: Pick<EmailStore, 'accountMailboxes' | 'mailboxes'> & Partial<Pick<EmailStore, 'accountSharedMailboxes'>>,
  clientAccountId: string,
  jmapAccountId: string,
): Mailbox[] {
  return accountFolders(state, clientAccountId, jmapAccountId, loginClient(clientAccountId)?.getAccountId?.());
}

/**
 * The address of the shared or group mailbox holding `email`
 * (resolveSharedMailboxEmail), by the folders of the login it is read
 * through: its stamp, else `read`, else the login on screen. The merged views
 * list messages of every login, and folder and account ids repeat across
 * logins, so no other login's folders are asked.
 */
export function sharedMailboxEmailOf(
  state: Pick<EmailStore, 'mailboxes' | 'accountMailboxes' | 'accountSharedMailboxes' | 'viewingAccountId' | 'selectedMailbox'>,
  email: Pick<Email, 'sourceClientAccountId' | 'sourceAccountId' | 'mailboxIds'>,
  read?: EmailWriteSource | null,
): string | undefined {
  const active = useAuthStore.getState().activeAccountId;
  const onScreen = state.viewingAccountId ?? active;
  const login = email.sourceClientAccountId ?? read?.clientAccountId ?? onScreen;
  const ownerAccountId = email.sourceAccountId ?? read?.accountId;
  // The login's own folders and its shared ones are cached apart, and those
  // of a merged view by login and account.
  const folders = [
    ...(!login || login === active ? state.mailboxes : state.accountMailboxes[login] ?? []),
    ...(login ? state.accountSharedMailboxes[login] ?? [] : []),
    ...(login && ownerAccountId ? sourceMailboxes(state, login, ownerAccountId) : []),
  ];
  return resolveSharedMailboxEmail(folders, {
    ownerAccountId, email, selectedMailbox: login === onScreen ? state.selectedMailbox : undefined,
  });
}

/** A shared folder under its store id (`accountId:id`), the server's own as originalId and its parent namespaced alike. */
export function namespacedFolder(m: Mailbox): Mailbox {
  return {
    ...m, id: scopedId(m.accountId!, jmapIdOf(m)),
    originalId: jmapIdOf(m),
    parentId: m.parentId && !m.parentId.startsWith(`${m.accountId}:`) ? scopedId(m.accountId!, m.parentId) : m.parentId,
  };
}

/** The store epoch (lib/store-epoch) each client was last on screen in. */
const onScreenEpochs = new WeakMap<IJMAPClient, number>();

let startingClient: IJMAPClient | null = null;

/** The login of `client` becomes the active one in this same task: what its first load asks for now is for the screen. */
export function noteStartingClient(client: IJMAPClient): void {
  startingClient = client;
  queueMicrotask(() => { if (startingClient === client) startingClient = null; });
}

let windowClient: IJMAPClient | null = null;

/** A message window shows mail of `client`'s login, whichever login is active. Returns what to call when it no longer does. */
export function noteWindowClient(client: IJMAPClient): () => void {
  windowClient = client;
  return () => { if (windowClient === client) windowClient = null; };
}

/**
 * Whether a fetch through `client` belongs on screen. A fetch belongs to the
 * login whose client it uses: the active login's client or the browsed
 * login's is on screen. A client that was on screen before and isn't now
 * belongs to a login switched or browsed away from, and a fetch an action of
 * that login starts after the switch (a folder list re-read once a folder
 * was created, the list reloaded after "Not spam") would load its folders
 * and mail into the login on screen, where the same ids name other things.
 * So does the client of a login signed in beside it that was never on screen.
 * `viewing` null: whether it is the active login's, whose folders `mailboxes` is.
 */
export function isClientOnScreen(get: StoreGet, client: IJMAPClient, viewing = get().viewingAccountId): boolean {
  const auth = useAuthStore.getState();
  if (client === auth.client || client === startingClient || client === windowClient
    || [viewing, auth.activeAccountId].some((login) => !!login && loginClient(login) === client)) {
    onScreenEpochs.set(client, currentStoreEpoch());
    return true;
  }
  return !onScreenEpochs.has(client) && ![...auth.getAllConnectedClients().values()].some((signedIn) => signedIn === client);
}

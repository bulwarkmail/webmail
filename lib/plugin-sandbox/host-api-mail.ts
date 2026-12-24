// Host side of reading mail for plugins: api.email.get / list,
// api.mailboxes.list, and the bytes of an attachment or a whole message
// (api.email.getAttachment / getRaw). Reads go to the server through the
// JMAP client and never change what the user has open.
//
// Message ids repeat across accounts. A plugin may name the account
// (EmailSummary.accountId); without one, api.email.get reads a message listed
// in the open view from the account it belongs to, the bytes come from the
// open message or the signed-in account. Always through the signed-in login.

import type { EmailReadView, EmailSummary, MailboxView } from '../plugin-types';
import type { Email, Mailbox } from '../jmap/types';
import type { IJMAPClient } from '../jmap/client-interface';
import type { ApiMethods } from './api-method';
import { isAggregateListView, resolveEmailBlobContext } from '@/stores/email/routing';
import { useAuthStore } from '@/stores/auth-store';
import { emailSummary, emailToReadView } from '../plugin-projection';
import { MAX_PLUGIN_FETCH_BYTES, readBoolean, readId, readInteger, readObject, readString, sessionClient, withinRate } from './host-api-input';
import { frontMailView } from '@/stores/email/front-view';

/** Most messages one api.email.list call returns. */
export const MAX_PLUGIN_EMAIL_PAGE = 100;

/**
 * The message from `accountId` (a shared or group account), else the
 * signed-in account's: the open message when it is this one and its body is
 * loaded, else the server's copy. `named`: the plugin named the signed-in
 * account, so the open message counts only when it is that account's.
 */
async function loadEmail(client: IJMAPClient, emailId: string, accountId?: string, named = false): Promise<Email | null> {
  if (accountId) return client.getEmail(emailId, accountId);
  const { selectedEmail } = frontMailView().getState();
  if (selectedEmail?.id === emailId && selectedEmail.bodyValues && !selectedEmail.accountId) {
    // A message of an open shared folder carries no stamp.
    const open = named ? resolveEmailBlobContext(frontMailView().getState, selectedEmail, client) : null;
    if (!open || (open.client === client && !open.accountId)) return selectedEmail;
  }
  return client.getEmail(emailId);
}

/**
 * The account to read `emailId` from: undefined for the signed-in account,
 * null when it is not this login's to read.
 */
export async function sourceAccount(client: IJMAPClient, emailId: string, method: string, accountArg: unknown): Promise<string | undefined | null> {
  const { emails } = frontMailView().getState();
  if (accountArg === undefined) {
    // A listed message of a shared account is asked of the account that owns
    // it; the signed-in account doesn't know its id.
    const listed = emails.find((e) => e.id === emailId);
    const owner = listed ? resolveEmailBlobContext(frontMailView().getState, listed, client) : null;
    // Only through the signed-in login. A row of another connected login is
    // not read here, nor asked of this login under an id that isn't its own.
    // The rows can come from a plugin (onEmailsFetched), so their stamps must
    // not pick which login is asked.
    if (owner && owner.client !== client) return null;
    return owner?.accountId;
  }
  const accountId = readId(accountArg, method, 'accountId');
  if (accountId === client.getAccountId()) return undefined;
  // An account this login shows: one of its folders, or a listed row of it.
  if ((await knownMailboxes(client)).some((m) => m.isShared && m.accountId === accountId)) return accountId;
  const listed = emails.some((e) => {
    if (e.id !== emailId) return false;
    const owner = resolveEmailBlobContext(frontMailView().getState, e, client);
    return owner.client === client && owner.accountId === accountId;
  });
  return listed ? accountId : null;
}

/**
 * The message a plugin named, read the way email.get reads it, with the
 * account it is in (undefined: the signed-in account). Null when there is
 * no such message this login may read.
 */
export async function readNamedEmail(
  client: IJMAPClient,
  emailId: string,
  method: string,
  accountArg?: unknown,
): Promise<{ email: Email; accountId: string | undefined } | null> {
  const accountId = await sourceAccount(client, emailId, method, accountArg);
  if (accountId === null) return null;
  const email = await loadEmail(client, emailId, accountId, accountArg !== undefined);
  return email ? { email, accountId } : null;
}

export async function doEmailGet(id: unknown, accountArg?: unknown): Promise<EmailReadView | null> {
  const method = 'email.get';
  const emailId = readId(id, method, 'emailId');
  const client = sessionClient(method);
  const accountId = await sourceAccount(client, emailId, method, accountArg);
  if (accountId === null) return null;
  const email = await loadEmail(client, emailId, accountId, accountArg !== undefined);
  return email ? emailToReadView(email, accountId ?? client.getAccountId()) : null;
}

function mailboxToView(mailbox: Mailbox): MailboxView {
  return {
    id: mailbox.id,
    name: mailbox.name,
    role: mailbox.role ?? null,
    parentId: mailbox.parentId ?? null,
    totalEmails: mailbox.totalEmails ?? 0,
    unreadEmails: mailbox.unreadEmails ?? 0,
  };
}

export async function knownMailboxes(client: IJMAPClient): Promise<Mailbox[]> {
  const { mailboxes } = frontMailView().getState();
  return mailboxes.length > 0 ? mailboxes : client.getMailboxes();
}

export async function doMailboxesList(): Promise<MailboxView[]> {
  return (await knownMailboxes(sessionClient('mailboxes.list'))).map(mailboxToView);
}

/**
 * The folder a plugin names by `mailboxId`, as the server knows it: its id
 * there and, for a shared folder, its account. Nothing without one.
 */
async function readFolder(client: IJMAPClient, method: string, value: unknown): Promise<{ jmapMailboxId?: string; accountId?: string }> {
  if (value === undefined) return {};
  const id = readId(value, method, 'mailboxId');
  const mailbox = (await knownMailboxes(client)).find((m) => m.id === id);
  if (!mailbox) throw new Error(`${method}: no mailbox with id "${id}"`);
  // Shared folders carry a namespaced id in the app; the server knows the original.
  return { jmapMailboxId: mailbox.originalId || mailbox.id, accountId: mailbox.isShared ? mailbox.accountId : undefined };
}

/**
 * One page of a folder, newest first in the user's list order, as message
 * summaries (no body). Without mailboxId it pages through all mail.
 */
export async function doEmailList(options: unknown): Promise<EmailSummary[]> {
  const method = 'email.list';
  const opts = readObject(options, method, 'options', ['mailboxId', 'limit', 'position'], true);
  const limit = opts.limit === undefined ? 50 : readInteger(opts.limit, method, 'limit', 1, MAX_PLUGIN_EMAIL_PAGE);
  const position = opts.position === undefined ? 0 : readInteger(opts.position, method, 'position', 0, 1_000_000);
  const client = sessionClient(method);
  const { jmapMailboxId, accountId } = await readFolder(client, method, opts.mailboxId);
  const { emails } = await client.getEmails(jmapMailboxId, accountId, limit, position);
  return emails.map((email) => emailSummary(email, accountId ?? client.getAccountId()));
}

/** Most messages one search returns. */
export const MAX_PLUGIN_SEARCH_RESULTS = 50;
const SEARCH_TEXT_FIELDS = ['text', 'from', 'to', 'subject'] as const;
const SEARCH_DATE_FIELDS = ['after', 'before'] as const;

/**
 * Messages matching a JMAP filter, newest first: `text` (sender, recipients,
 * subject and body, whole words), `from`, `to`, `subject`, `after` and
 * `before` (dates), `hasAttachment`, in one folder with `mailboxId`. At
 * least one condition; summaries without the body (api.email.get reads one).
 * `position` skips that many results, to page past the first `limit`.
 */
export async function doEmailSearch(options: unknown): Promise<EmailSummary[]> {
  const method = 'email.search';
  const opts = readObject(options, method, 'query', [...SEARCH_TEXT_FIELDS, ...SEARCH_DATE_FIELDS, 'hasAttachment', 'mailboxId', 'limit', 'position']);
  const limit = opts.limit === undefined ? 20 : readInteger(opts.limit, method, 'limit', 1, MAX_PLUGIN_SEARCH_RESULTS);
  const position = opts.position === undefined ? 0 : readInteger(opts.position, method, 'position', 0, 1_000_000);
  const filter: Record<string, unknown> = {};
  for (const key of SEARCH_TEXT_FIELDS) {
    if (opts[key] === undefined) continue;
    const value = readString(opts[key], method, key, 500).trim();
    if (value) filter[key] = value;
  }
  for (const key of SEARCH_DATE_FIELDS) {
    if (opts[key] === undefined) continue;
    const value = readString(opts[key], method, key, 40).trim();
    const date = new Date(value);
    if (!value || Number.isNaN(date.getTime())) throw new Error(`${method}: ${key} must be a date like 2026-05-01`);
    filter[key] = date.toISOString();
  }
  if (opts.hasAttachment !== undefined) filter.hasAttachment = readBoolean(opts.hasAttachment, method, 'hasAttachment');
  if (Object.keys(filter).length === 0) throw new Error(`${method}: give at least one of text, from, to, subject, after, before or hasAttachment`);
  const client = sessionClient(method);
  const { jmapMailboxId, accountId } = await readFolder(client, method, opts.mailboxId);
  const { emails } = await client.getEmails(jmapMailboxId, accountId, limit, position, undefined, false, filter);
  return emails.map((email) => emailSummary(email, accountId ?? client.getAccountId()));
}

// ─── Bytes ────────────────────────────────────────────────────

/** Every attachment part of a message, nested ones included. */
function attachmentParts(email: Email): NonNullable<Email['attachments']> {
  return email.attachments ?? [];
}

function tooBig(method: string): Error {
  return new Error(`${method}: it is larger than ${MAX_PLUGIN_FETCH_BYTES} bytes`);
}

export interface PluginAttachmentData {
  name: string;
  type: string;
  size: number;
  data: ArrayBuffer;
}

/**
 * The bytes of one attachment of one message. The blob has to be an
 * attachment of that message: a plugin can't use this to read arbitrary
 * blobs (that stays jmap.fetchBlob, privileged tier only).
 */
export async function doEmailGetAttachment(emailIdArg: unknown, blobIdArg: unknown, accountArg?: unknown): Promise<PluginAttachmentData> {
  const method = 'email.getAttachment';
  const emailId = readId(emailIdArg, method, 'emailId');
  const blobId = readId(blobIdArg, method, 'blobId');
  const client = sessionClient(method);
  // Without an account, as before: the open message or the signed-in account's.
  const accountId = accountArg === undefined ? undefined : await sourceAccount(client, emailId, method, accountArg);
  const email = accountId === null ? null : await loadEmail(client, emailId, accountId, accountArg !== undefined);
  if (!email) throw new Error(`${method}: no message with id "${emailId}"`);
  const part = attachmentParts(email).find((a) => a.blobId === blobId);
  if (!part) throw new Error(`${method}: that blob is not an attachment of this message`);
  if (part.size > MAX_PLUGIN_FETCH_BYTES) throw tooBig(method);
  const data = await client.fetchBlobArrayBuffer(blobId, part.name || undefined, part.type || undefined, ...(accountId ? [accountId] : []));
  if (data.byteLength > MAX_PLUGIN_FETCH_BYTES) throw tooBig(method);
  return {
    name: part.name || 'attachment',
    type: part.type || 'application/octet-stream',
    size: data.byteLength,
    data,
  };
}

/** Header fields one email.getHeaders call may ask for. */
export const MAX_HEADER_NAMES = 20;
const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,76}$/;

/**
 * Some header fields of a message, without fetching its body: for a rule on
 * List-Unsubscribe or a mailer's own header. Name (as asked) → its values in
 * order, as text; fields the message lacks are left out.
 */
export async function doEmailGetHeaders(emailIdArg: unknown, namesArg: unknown, accountArg?: unknown): Promise<Record<string, string[]>> {
  const method = 'email.getHeaders';
  const emailId = readId(emailIdArg, method, 'emailId');
  if (!Array.isArray(namesArg) || namesArg.length === 0 || namesArg.length > MAX_HEADER_NAMES) {
    throw new Error(`${method}: names must be a list of 1-${MAX_HEADER_NAMES} header names`);
  }
  const names = [...new Set(namesArg.map((name) => {
    if (typeof name !== 'string' || !HEADER_NAME_RE.test(name)) throw new Error(`${method}: "${String(name)}" is not a header name`);
    return name;
  }))];
  const client = sessionClient(method);
  const accountId = await sourceAccount(client, emailId, method, accountArg);
  if (accountId === null) throw new Error(`${method}: no message with id "${emailId}"`);
  const headers = await client.getEmailHeaders(emailId, names, accountId);
  if (!headers) throw new Error(`${method}: no message with id "${emailId}"`);
  return headers;
}

/** The message as the server stores it (RFC 5322), e.g. to save it as a .eml file. */
export async function doEmailGetRaw(emailIdArg: unknown, accountArg?: unknown): Promise<ArrayBuffer> {
  const method = 'email.getRaw';
  const emailId = readId(emailIdArg, method, 'emailId');
  const client = sessionClient(method);
  const accountId = accountArg === undefined ? undefined : await sourceAccount(client, emailId, method, accountArg);
  const email = accountId === null ? null : await loadEmail(client, emailId, accountId, accountArg !== undefined);
  if (!email) throw new Error(`${method}: no message with id "${emailId}"`);
  if (!email.blobId) throw new Error(`${method}: the server did not say where the message source is`);
  if (email.size > MAX_PLUGIN_FETCH_BYTES) throw tooBig(method);
  const data = await client.fetchBlobArrayBuffer(email.blobId, 'message.eml', 'message/rfc822', ...(accountId ? [accountId] : []));
  if (data.byteLength > MAX_PLUGIN_FETCH_BYTES) throw tooBig(method);
  return data;
}

// ─── Moving ───────────────────────────────────────────────────

/** Most messages one api.email.move / archive call moves. */
export const MAX_PLUGIN_MOVE = 100;
/** Moves a plugin may make per minute. */
export const MAX_PLUGIN_MOVES_PER_MINUTE = 20;

/**
 * The ids of a move and the account they are in. An entry is an id, or
 * `{ id, accountId }` as api.search.showMessages takes them; `accountArg`
 * names the account of the plain ids. One account per call. `accountId` is
 * undefined when nothing names one.
 */
function readMoveIds(value: unknown, accountArg: unknown, method: string): { emailIds: string[]; accountId: string | undefined } {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${method}: emailIds must be a non-empty array`);
  if (value.length > MAX_PLUGIN_MOVE) throw new Error(`${method}: at most ${MAX_PLUGIN_MOVE} messages at once`);
  const named = accountArg === undefined ? undefined : readId(accountArg, method, 'accountId');
  const accounts = new Set<string | undefined>();
  const emailIds = value.map((entry, i) => {
    if (typeof entry === 'string') {
      accounts.add(named);
      return readId(entry, method, `emailIds[${i}]`);
    }
    const data = readObject(entry, method, `emailIds[${i}]`, ['id', 'accountId']);
    accounts.add(data.accountId === undefined ? named : readId(data.accountId, method, `emailIds[${i}].accountId`));
    return readId(data.id, method, `emailIds[${i}].id`);
  });
  if (named !== undefined) accounts.add(named);
  if (accounts.size > 1) throw new Error(`${method}: the messages must all be in one account`);
  return { emailIds: [...new Set(emailIds)], accountId: [...accounts][0] };
}

/**
 * Whether the open list is one folder of `accountId` (undefined: the
 * signed-in account) of the signed-in login: the store's batch move moves
 * in that account.
 */
function openListIsAccount(accountId: string | undefined): boolean {
  const state = frontMailView().getState();
  const open = state.mailboxes.find((m) => m.id === state.selectedMailbox);
  const otherLogin = !!state.viewingAccountId && state.viewingAccountId !== useAuthStore.getState().activeAccountId;
  if (otherLogin || isAggregateListView(frontMailView().getState)) return false;
  return (open?.isShared ? open.accountId : undefined) === accountId;
}

/**
 * The store moves in the account of the list that is open. Bare ids name
 * messages of the signed-in account, and ids repeat across accounts, so
 * with a shared or group folder, another login or a unified, tag or
 * all-folders view open, the move filed that account's messages with the
 * same ids instead.
 */
function assertOwnFolderOpen(method: string): void {
  if (!openListIsAccount(undefined)) {
    throw new Error(`${method}: open a folder of this account first; the open list belongs to another account or several`);
  }
}

/**
 * The account a plugin named, with its folders: undefined for the signed-in
 * one, else a shared or team account this login shows and the user may
 * change.
 */
function namedAccount(client: IJMAPClient, accountId: string, method: string): { accountId: string | undefined; folders: Mailbox[] } {
  const { mailboxes } = frontMailView().getState();
  if (accountId === client.getAccountId()) return { accountId: undefined, folders: mailboxes.filter((m) => !m.isShared) };
  const folders = mailboxes.filter((m) => m.isShared && m.accountId === accountId);
  if (folders.length === 0) throw new Error(`${method}: no account "${accountId}" among the user's mailboxes`);
  if (client.getAccountInfo?.(accountId)?.isReadOnly === true) throw new Error(`${method}: the user may only read the account "${accountId}"`);
  return { accountId, folders };
}

/**
 * Move messages of one account into `destination`, one of its folders. With
 * a folder of that account open, through the store's batch move as without
 * an account; else message by message in that account, as the store moves a
 * message read outside the list. Either way the list follows and
 * onBeforeEmailMove / onEmailMove run.
 */
async function moveInAccount(method: string, client: IJMAPClient, emailIds: string[], accountId: string | undefined, destination: Mailbox): Promise<void> {
  if (destination.myRights?.mayAddItems === false) throw new Error(`${method}: the user may not add messages to "${destination.name}"`);
  if (openListIsAccount(accountId)) {
    await frontMailView().getState().moveEmailsToMailbox(client, emailIds, destination.id);
    return;
  }
  const login = useAuthStore.getState().activeAccountId;
  if (!login) throw new Error(`${method}: no active session`);
  for (const emailId of emailIds) {
    await frontMailView().getState().moveToMailbox(client, emailId, destination.id, undefined, { clientAccountId: login, accountId });
  }
}

function assertMoveRate(method: string, pluginId: string): void {
  if (!withinRate('email.move', pluginId, MAX_PLUGIN_MOVES_PER_MINUTE)) throw new Error(`${method}: too many moves, try again in a minute`);
}

/**
 * Move messages into a folder through the store, so the list updates and
 * onBeforeEmailMove / onEmailMove (and the archive hooks for the archive
 * folder) run like for a move the user made. Without an account: messages
 * of the signed-in account into one of its folders, with a folder of it
 * open. `accountId`, or entries `{ id, accountId }`, name the account of
 * the messages (a shared or team one); the folder is then one of that
 * account's, by its id in api.mailboxes.list or on the server.
 */
export async function doEmailMove(pluginId: string, emailIdsArg: unknown, mailboxIdArg: unknown, accountArg?: unknown): Promise<void> {
  const method = 'email.move';
  const { emailIds, accountId } = readMoveIds(emailIdsArg, accountArg, method);
  const mailboxId = readId(mailboxIdArg, method, 'mailboxId');
  const client = sessionClient(method);
  if (accountId !== undefined) {
    const account = namedAccount(client, accountId, method);
    const destination = account.folders.find((m) => m.id === mailboxId) ?? account.folders.find((m) => m.originalId === mailboxId);
    if (!destination) throw new Error(`${method}: no folder with id "${mailboxId}" in the account "${accountId}"`);
    assertMoveRate(method, pluginId);
    await moveInAccount(method, client, emailIds, account.accountId, destination);
    return;
  }
  const store = frontMailView().getState();
  if (!store.mailboxes.some((m) => m.id === mailboxId && !m.isShared)) {
    throw new Error(`${method}: no folder with id "${mailboxId}" in this account`);
  }
  assertOwnFolderOpen(method);
  assertMoveRate(method, pluginId);
  await store.moveEmailsToMailbox(client, emailIds, mailboxId);
}

/** Move messages into the Archive folder of their account (see doEmailMove). */
export async function doEmailArchive(pluginId: string, emailIdsArg: unknown, accountArg?: unknown): Promise<void> {
  const method = 'email.archive';
  const { emailIds, accountId } = readMoveIds(emailIdsArg, accountArg, method);
  const client = sessionClient(method);
  if (accountId !== undefined) {
    const account = namedAccount(client, accountId, method);
    const archive = account.folders.find((m) => m.role === 'archive');
    if (!archive) throw new Error(`${method}: the account "${accountId}" has no Archive folder`);
    assertMoveRate(method, pluginId);
    await moveInAccount(method, client, emailIds, account.accountId, archive);
    return;
  }
  const archive = frontMailView().getState().mailboxes.find((m) => m.role === 'archive' && !m.isShared);
  if (!archive) throw new Error(`${method}: this account has no Archive folder`);
  assertOwnFolderOpen(method);
  assertMoveRate(method, pluginId);
  await frontMailView().getState().moveEmailsToMailbox(client, emailIds, archive.id);
}

export const MAIL_METHODS: ApiMethods = {
  // Reading mail: one message with its text, a page of a folder, the folders.
  'email.get': { permission: 'email:read', run: (_plugin, args) => doEmailGet(args[0], args[1]) },
  'email.list': { permission: 'email:read', run: (_plugin, args) => doEmailList(args[0]) },
  'email.search': { permission: 'email:read', run: (_plugin, args) => doEmailSearch(args[0]) },
  'mailboxes.list': { permission: 'email:read', run: () => doMailboxesList() },
  // The bytes of one attachment of a given message, or of the message
  // itself. Unlike jmap.fetchBlob these only reach blobs of a message the
  // plugin names, so the untrusted tier may call them.
  'email.getAttachment': { permission: 'email:blob-read', run: (_plugin, args) => doEmailGetAttachment(args[0], args[1], args[2]) },
  'email.getRaw': { permission: 'email:blob-read', run: (_plugin, args) => doEmailGetRaw(args[0], args[1]) },
  'email.getHeaders': { permission: 'email:read', run: (_plugin, args) => doEmailGetHeaders(args[0], args[1], args[2]) },
  // Moving messages between the account's folders, archive included.
  'email.move': { permission: 'email:write', run: (plugin, args) => doEmailMove(plugin.id, args[0], args[1], args[2]) },
  'email.archive': { permission: 'email:write', run: (plugin, args) => doEmailArchive(plugin.id, args[0], args[1]) },
};

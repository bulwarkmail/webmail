import type { Email, Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { originOf } from "@/lib/mail-origin";
import { emailKeyFor } from "@/lib/thread-utils";
import { useAuthStore } from "@/stores/auth-store";
import { listRowSource, mailboxesInView, sourceElsewhere, sourceMailboxes, viewedClient } from "@/stores/email/routing";
import { messagesMatcher } from "@/stores/email/row-patches";
import { emailStoreOf } from "@/stores/email/store-handle";
import type { EmailStore, StoreGet } from "@/stores/email/types";

/**
 * The emails behind a key-based selection, each once. Looks in the list and in
 * the loaded members of expanded threads: a thread member ticked in a folder
 * view may live in another folder and so never be a list row.
 */
export function resolveSelectedEmails(state: {
  emails: Email[];
  threadEmailsCache: Map<string, Email[]>;
  selectedEmailKeys: Set<string>;
}): Email[] {
  const { selectedEmailKeys } = state;
  if (selectedEmailKeys.size === 0) return [];
  const found = new Map<string, Email>();
  const visit = (email: Email) => {
    const key = emailKeyFor(email);
    if (selectedEmailKeys.has(key) && !found.has(key)) found.set(key, email);
  };
  state.emails.forEach(visit);
  for (const members of state.threadEmailsCache.values()) members.forEach(visit);
  return [...found.values()];
}

/**
 * For a question about `messages`: call the result once the user said yes. It gives them as they
 * are by then, with the folders and flags Undo puts back. One that has left the list meanwhile
 * is not among them; null when none is left.
 */
export function askedMessages(get: StoreGet, messages: Email[]): () => Email[] | null {
  const keys = new Set(messages.map(emailKeyFor));
  const isAsked = messagesMatcher(messages);
  const held = () => {
    const state = get();
    const open = state.selectedEmail ? [state.selectedEmail] : [];
    const found = [...open, ...resolveSelectedEmails({ ...state, selectedEmailKeys: keys })].filter(isAsked);
    return new Map(found.map((email) => [emailKeyFor(email), email]));
  };
  const before = held();
  return () => {
    const now = held();
    if (before.size > 0 && now.size === 0) return null;
    return messages.flatMap((message) => now.get(emailKeyFor(message)) ?? (before.has(emailKeyFor(message)) ? [] : [message]));
  };
}

/**
 * askedMessages for the ticks `keys` names: the messages asked about that are still there and
 * their keys, whatever is ticked by the time of the yes. Null when none is left. One that has
 * left the list takes its tick along.
 */
export function askedSelection(get: StoreGet, keys: Set<string>): () => { messages: Email[]; keys: Set<string> } | null {
  const before = resolveSelectedEmails({ ...get(), selectedEmailKeys: keys });
  const asked = askedMessages(get, before);
  return () => {
    const messages = asked();
    const here = new Set(messages?.map(emailKeyFor));
    const gone = new Set(before.map(emailKeyFor).filter((key) => !here.has(key)));
    const ticks = get().selectedEmailKeys;
    const ticked = [...ticks].filter((key) => !gone.has(key));
    if (ticked.length < ticks.size) emailStoreOf(get)?.setState({ selectedEmailKeys: new Set(ticked) });
    return messages && { messages, keys: new Set([...keys].filter((key) => !gone.has(key))) };
  };
}

/** A batch write's share for one source of an aggregate list (see groupBySource). */
export interface SourceBatch<T extends SourceStamped = SourceStamped> {
  /** Login that reaches the messages (`sourceClientAccountId`). */
  clientAccountId?: string;
  /** JMAP account that owns them; undefined for undecorated messages. */
  accountId?: string;
  ids: string[];
  messages: T[];
}

export type SourceStamped = { id: string; sourceClientAccountId?: string; sourceAccountId?: string };

/** The login and account a message was stamped with; '' for an undecorated one. */
function sourceKey(message: { sourceClientAccountId?: string; sourceAccountId?: string }): string {
  return message.sourceAccountId ? `${message.sourceClientAccountId ?? ''}|${message.sourceAccountId}` : '';
}

/**
 * One row of an aggregate list: its source and its id. The id alone can name
 * rows of several accounts, since ids repeat across accounts and servers.
 */
export function sourceRowKey(message: SourceStamped): string {
  return `${sourceKey(message)}#${message.id}`;
}

/**
 * Whether the open message is one of the rows `rowKeys` names (sourceRowKey).
 * A copy without the list's source stamps goes by its id and the account it was read from.
 */
export function isOneOfRows(email: SourceStamped | null | undefined, rowKeys: Set<string>): boolean {
  if (!email) return false;
  if (email.sourceAccountId) return rowKeys.has(sourceRowKey(email));
  const readFrom = originOf(email)?.account;
  return rowKeys.has(sourceRowKey(email)) || [...rowKeys].some(key => key.endsWith(`${readFrom ? `|${readFrom}` : ''}#${email.id}`));
}

/**
 * Groups the messages of a batch write by the login that reaches each one and
 * the JMAP account that owns it. Account ids are only unique per server: two
 * logins on different servers often share them (Stalwart numbers accounts b,
 * c, d, ... on every install), and a group keyed on the account alone sent one
 * login's messages through the other's client - to a server where the same
 * message ids name other messages. Messages without source stamps (a plain
 * folder view) form one group without an account, for the caller's client -
 * unless `state` is given, the list they are in: they are the open folder's
 * then, in one group with those stamped with its login and account.
 */
export function groupBySource<T extends SourceStamped>(messages: T[], state?: EmailStore): SourceBatch<T>[] {
  const groups = new Map<string, SourceBatch<T>>();
  let sourceOf: ReturnType<typeof listRowSource> | undefined;
  for (const message of messages) {
    // Only for rows without stamps: the others say where they are from.
    const source = state && !message.sourceAccountId ? (sourceOf ??= listRowSource(state))(message) : undefined;
    const accountId = message.sourceAccountId || source?.account;
    const clientAccountId = message.sourceAccountId ? message.sourceClientAccountId : source?.login;
    const key = sourceKey({ sourceClientAccountId: clientAccountId, sourceAccountId: accountId });
    const group = groups.get(key) ?? { clientAccountId, accountId, ids: [], messages: [] };
    group.ids.push(message.id);
    group.messages.push(message);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/**
 * groupBySource for a write: rows without stamps stay in one group for the folder on
 * screen, unless one of them was read elsewhere and the group has to say where it is.
 */
export function groupForWrite<T extends SourceStamped>(get: StoreGet, messages: T[]): SourceBatch<T>[] {
  return groupBySource(messages, messages.some((message) => sourceElsewhere(get(), message)) ? get() : undefined);
}

/** Messages of a batch write that were left as they were, and why. */
export type BatchFailure = { ids: string[]; error: unknown };

/**
 * What a batch write reports when some of its groups failed: the reason when
 * one group failed, else how many messages were left as they were and the
 * first reason.
 */
export function batchFailureMessage(failures: BatchFailure[], action: string): string {
  const reason = (error: unknown) => (error instanceof Error && error.message ? error.message : `Failed to ${action}`);
  if (failures.length === 1) return reason(failures[0].error);
  const count = failures.reduce((sum, failure) => sum + failure.ids.length, 0);
  return `Failed to ${action} ${count} emails; first error: ${reason(failures[0].error)}`;
}

/** Why a selected row that resolveSelectionRows found nowhere was left alone. */
export const NOT_IN_LIST = 'Message not found in the list';

/** The failure for selected rows resolveSelectionRows found nowhere; none without any. */
export function notFoundFailures(ids: string[]): BatchFailure[] {
  return ids.length > 0 ? [{ ids, error: new Error(NOT_IN_LIST) }] : [];
}

/**
 * The client for a SourceBatch: the stamped login's, or the caller's for
 * undecorated messages. Undefined when the login is gone - never another
 * login's client, which would write to the wrong server.
 */
export function sourceBatchClient(get: StoreGet, batch: SourceBatch, passedClient: IJMAPClient): IJMAPClient | undefined {
  if (!batch.accountId) return viewedClient(get, passedClient);
  return batch.clientAccountId ? useAuthStore.getState().getClientForAccount(batch.clientAccountId) : undefined;
}

/** sourceMailboxes of a SourceBatch, or the viewed account's for undecorated messages. */
export function sourceBatchMailboxes(get: StoreGet, batch: SourceBatch): Mailbox[] {
  if (!batch.accountId) return mailboxesInView(get());
  if (!batch.clientAccountId) return [];
  return sourceMailboxes(get(), batch.clientAccountId, batch.accountId);
}

/**
 * The emails the key-based selection names (resolveSelectedEmails): listed
 * rows and loaded members of expanded threads, each keyed by its own login
 * and account. A selected key found in neither - a row that left the list
 * after it was ticked - is returned as `unknown` for the caller to report
 * and keep selected, never written in the account the list happens to be
 * reached through.
 */
export function resolveSelectionRows(get: StoreGet, keys?: Set<string>): { rows: Email[]; unknown: string[] } {
  const state = get();
  const selection = keys ?? state.selectedEmailKeys;
  const rows = resolveSelectedEmails({ ...state, selectedEmailKeys: selection });
  const found = new Set(rows.map(emailKeyFor));
  return { rows, unknown: [...selection].filter((key) => !found.has(key)) };
}

/** Items by the client that reaches them, then by the JMAP account they belong to (undefined: the client's own). */
export type OwnerGroups<T> = Map<IJMAPClient, Map<string | undefined, T[]>>;

/**
 * Groups items by their owner as `ownerOf` routes each (usually
 * resolveEmailActionContext): ids repeat across accounts (#847), and a write
 * without the owner's account id lands in the login's own account.
 */
export function groupByOwner<T>(items: Iterable<T>, ownerOf: (item: T) => { client: IJMAPClient; accountId: string | undefined }): OwnerGroups<T> {
  const groups: OwnerGroups<T> = new Map();
  for (const item of items) {
    const { client, accountId } = ownerOf(item);
    const byAccount = groups.get(client) ?? new Map<string | undefined, T[]>();
    groups.set(client, byAccount);
    byAccount.set(accountId, [...(byAccount.get(accountId) ?? []), item]);
  }
  return groups;
}

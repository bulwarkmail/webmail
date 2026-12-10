/**
 * Mail (RFC 8621): threads, and in time the mailboxes and messages.
 */
import { answerAt, expectResult, type ChangesResult, type ErrorPolicy, type GetResult, type SetResult } from './calls';
import { changesOf, getObjects, setObjects } from './methods';
import type { JmapEmailAddress } from './identities';
import { jmapError, jmapErrorFailedIds, type JmapError, type JmapErrorInfo } from './errors';
import { MAIL_CAPABILITY, usingCapabilities, type JmapMethodCall, type JmapResponse } from './protocol';
import { batched } from './request-limits';
import type { JmapTransport, RequestOptions } from './transport';

/** A conversation: its messages, oldest first (RFC 8621 section 3). */
export interface JmapThread {
  id: string;
  emailIds: string[];
}

/** What a read sent in several requests does with a request the server refused. */
export type BatchPolicy =
  | { onError: 'throw'; message: string }
  /** Leave that request's objects out and go on with the others. */
  | { onError: 'skip' };

const MAIL_USING = usingCapabilities(MAIL_CAPABILITY);

/** Thread/get of `ids`, in requests of at most maxObjectsInGet ids. */
export async function getThreads(t: JmapTransport, accountId: string, ids: string[], policy: BatchPolicy): Promise<JmapThread[]> {
  const threads: JmapThread[] = [];
  for (const batch of batched(ids, t.limits().maxObjectsInGet)) {
    const result = await getObjects<JmapThread, null>(t, 'Thread', { accountId, ids: batch }, [...MAIL_USING],
      policy.onError === 'skip' ? { onError: 'empty', empty: null } : policy);
    if (result) threads.push(...(result.list || []));
  }
  return threads;
}

/** A mailbox's rights for the user (RFC 8621 section 2; `mayShare` from mail:share). */
export interface JmapMailboxRights {
  mayReadItems: boolean;
  mayAddItems: boolean;
  mayRemoveItems: boolean;
  maySetSeen: boolean;
  maySetKeywords: boolean;
  mayCreateChild: boolean;
  mayRename: boolean;
  mayDelete: boolean;
  maySubmit: boolean;
  mayShare?: boolean;
  /** Stalwart 1.0: may change the mailbox's shared metadata (urn:ietf:params:jmap:metadata). */
  maySetMetadata?: boolean;
}

/** A Mailbox as the server sends it (RFC 8621 section 2). */
export interface JmapMailbox {
  id: string;
  name: string;
  parentId?: string | null;
  role?: string | null;
  totalEmails?: number;
  unreadEmails?: number;
  totalThreads?: number;
  unreadThreads?: number;
  sortOrder?: number;
  isSubscribed?: boolean;
  myRights?: JmapMailboxRights;
}

// The Mailbox properties the folder list reads (RFC 8621 §2), which is also
// the default list on 0.16 and 1.0. Stalwart 1.0 advertises JMAP Metadata
// but its handlers are still `todo!()`: a get that selects `metadata` or
// `privateMetadata` panics on the server. An explicit list keeps them out
// even if a later release adds them to the default.
export const MAILBOX_PROPERTIES = [
  "id",
  "name",
  "parentId",
  "role",
  "sortOrder",
  "totalEmails",
  "unreadEmails",
  "totalThreads",
  "unreadThreads",
  "myRights",
  "isSubscribed",
] as const;

// Every new message or flag change moves the Mailbox state (the counts), so a
// paged load is retried a few times before the listing gives up.
const MAILBOX_TREE_ATTEMPTS = 3;

export class MailboxListChangedError extends Error {
  constructor() {
    super("Mailbox list changed while it was being loaded");
  }
}

/**
 * Every mailbox of the account, paged with Mailbox/query and Mailbox/get by
 * maxObjectsInGet. Mailbox/get without ids can stop at that limit and leave
 * children without their parents. Retried when the list or its state changes
 * part-way; throws when a page doesn't add up.
 */
export async function getMailboxTree(t: JmapTransport, accountId: string, options?: RequestOptions): Promise<{ list: JmapMailbox[]; state: string | undefined }> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await getMailboxTreeOnce(t, accountId, options);
    } catch (error) {
      if (!(error instanceof MailboxListChangedError) || attempt >= MAILBOX_TREE_ATTEMPTS) throw error;
    }
  }
}

async function getMailboxTreeOnce(t: JmapTransport, accountId: string, options?: RequestOptions): Promise<{ list: JmapMailbox[]; state: string | undefined }> {
  const mailboxes: JmapMailbox[] = [];
  const seenIds = new Set<string>();
  let position = 0;
  let total: number | undefined;
  let queryState: string | undefined;
  let mailboxState: string | undefined;

  let hasMorePages = true;
  while (hasMorePages) {
    const queryCall: JmapMethodCall = ["Mailbox/query", {
      accountId,
      position,
      limit: t.limits().maxObjectsInGet,
      calculateTotal: position === 0,
    }, "query"];
    const combined = t.limits().maxCallsInRequest > 1;
    const response = await t.request(combined ? [queryCall,
      ["Mailbox/get", {
        accountId,
        properties: MAILBOX_PROPERTIES,
        "#ids": { resultOf: "query", name: "Mailbox/query", path: "/ids" },
      }, "get"],
    ] : [queryCall], [...MAIL_USING], options);

    const queryResponse = answerAt(response, 0);
    let getResponse = answerAt(response, 1);
    if (!combined) {
      const queriedIds = queryResponse?.[1]?.ids;
      if (queryResponse?.[0] !== "Mailbox/query" || !Array.isArray(queriedIds) ||
          !queriedIds.every((id: unknown) => typeof id === "string")) {
        throw new Error("Failed to load the complete mailbox list");
      }
      // Result references cannot cross requests. Respect single-call servers
      // by passing this page's IDs explicitly, still deferring cache writes.
      const fetched = await t.request([["Mailbox/get", {
        accountId, properties: MAILBOX_PROPERTIES, ids: queriedIds,
      }, "get"]], [...MAIL_USING], options);
      getResponse = answerAt(fetched);
    }
    const ids = queryResponse?.[1]?.ids;
    const pageQueryState = queryResponse?.[1]?.queryState;
    const page = getResponse?.[1]?.list;
    const pageMailboxState = getResponse?.[1]?.state;

    if (
      queryResponse?.[0] !== "Mailbox/query" ||
      !Array.isArray(ids) ||
      !ids.every((id: unknown) => typeof id === "string") ||
      typeof pageQueryState !== "string" ||
      getResponse?.[0] !== "Mailbox/get" ||
      !Array.isArray(page) ||
      getResponse[1].notFound?.length ||
      page.length !== ids.length
    ) {
      throw new Error("Failed to load the complete mailbox list");
    }

    if (queryState !== undefined && pageQueryState !== queryState) {
      throw new MailboxListChangedError();
    }
    if (mailboxState !== undefined && pageMailboxState !== undefined && pageMailboxState !== mailboxState) {
      throw new MailboxListChangedError();
    }
    queryState = pageQueryState;
    if (typeof pageMailboxState === "string") mailboxState = pageMailboxState;
    for (const id of ids) {
      if (seenIds.has(id)) throw new Error("Mailbox/query returned duplicate ids");
      seenIds.add(id);
    }
    mailboxes.push(...page);
    if (typeof queryResponse[1].total === "number") total = queryResponse[1].total;
    position += ids.length;
    hasMorePages = ids.length > 0 && (total === undefined || position < total);
  }

  if (total !== undefined && seenIds.size !== total) {
    throw new Error(`Mailbox/query returned ${seenIds.size} of ${total} mailboxes`);
  }

  return { list: mailboxes, state: mailboxState };
}

/** Mailbox/set of `args` (create, update, destroy, onDestroyRemoveEmails). */
export function setMailboxes<E = SetResult<JmapMailbox>>(
  t: JmapTransport,
  accountId: string,
  args: Record<string, unknown>,
  policy: ErrorPolicy<SetResult<JmapMailbox> | E>,
): Promise<SetResult<JmapMailbox> | E> {
  return setObjects<JmapMailbox, E>(t, "Mailbox", { accountId, ...args }, [...MAIL_USING], policy);
}

/** Mailbox/get of `ids` with the folder list's properties. */
export function getMailboxes<E = GetResult<JmapMailbox>>(
  t: JmapTransport,
  accountId: string,
  ids: string[],
  policy: ErrorPolicy<GetResult<JmapMailbox> | E>,
): Promise<GetResult<JmapMailbox> | E> {
  return getObjects<JmapMailbox, E>(t, "Mailbox", { accountId, ids, properties: MAILBOX_PROPERTIES }, [...MAIL_USING], policy);
}

/** `Email/changes` or `Mailbox/changes` since `sinceState` (RFC 8620 section 5.2). */
export function getChanges<E = ChangesResult>(
  t: JmapTransport,
  type: 'Email' | 'Mailbox',
  accountId: string,
  sinceState: string,
  maxChanges: number | undefined,
  policy: ErrorPolicy<ChangesResult | E>,
): Promise<ChangesResult | E> {
  return changesOf<E>(t, type, { accountId, sinceState, ...(maxChanges ? { maxChanges } : {}) }, [...MAIL_USING], policy);
}

/** One part of a message's body structure (RFC 8621 section 4.1.4). */
export interface JmapEmailBodyPart {
  partId: string;
  blobId: string;
  size: number;
  name?: string;
  type: string;
  charset?: string;
  disposition?: string;
  cid?: string;
  language?: string[];
  location?: string;
  subParts?: JmapEmailBodyPart[];
}

/** The decoded text of a body part (RFC 8621 section 4.1.4). */
export interface JmapEmailBodyValue {
  value: string;
  isEncodingProblem?: boolean;
  isTruncated?: boolean;
}

/** A message as the server sends it (RFC 8621 section 4), for the properties asked for. */
export interface JmapEmail {
  id: string;
  threadId: string;
  mailboxIds: Record<string, boolean>;
  keywords: Record<string, boolean>;
  size: number;
  receivedAt: string;
  from?: JmapEmailAddress[];
  to?: JmapEmailAddress[];
  cc?: JmapEmailAddress[];
  bcc?: JmapEmailAddress[];
  replyTo?: JmapEmailAddress[];
  subject?: string;
  sentAt?: string;
  preview?: string;
  textBody?: JmapEmailBodyPart[];
  htmlBody?: JmapEmailBodyPart[];
  bodyValues?: Record<string, JmapEmailBodyValue>;
  attachments?: JmapEmailBodyPart[];
  hasAttachment: boolean;
  inReplyTo?: string[];
  references?: string[];
  blobId?: string;
  bodyStructure?: JmapEmailBodyPart;
}

/** Email/get of `ids` with `args` (properties, bodyProperties, fetch*BodyValues, maxBodyValueBytes). */
export function getEmailObjects<T = JmapEmail, E = GetResult<T>>(
  t: JmapTransport,
  accountId: string,
  ids: string[],
  args: Record<string, unknown>,
  policy: ErrorPolicy<GetResult<T> | E>,
): Promise<GetResult<T> | E> {
  return getObjects<T, E>(t, "Email", { accountId, ids, ...args }, [...MAIL_USING], policy);
}

/** An Email/parse answer: each blob parsed as a message, or listed as not one. */
export interface ParseResult<T> {
  accountId: string;
  parsed?: Record<string, T> | null;
  notParsable?: string[] | null;
  notFound?: string[] | null;
}

/** Email/parse of `blobIds` with `args` (properties and the body value options). */
export async function parseEmailBlobs<T = JmapEmail>(
  t: JmapTransport,
  accountId: string,
  blobIds: string[],
  args: Record<string, unknown>,
  policy: ErrorPolicy<ParseResult<T>>,
): Promise<ParseResult<T>> {
  const response = await t.request([["Email/parse", { accountId, blobIds, ...args }, "0"]], [...MAIL_USING]);
  return expectResult(response, "Email/parse", policy);
}

/** One Email/set of `args`; the caller reads the outcome (assertEmailSetSucceeded) or the per-message maps. */
export function sendEmailSet(t: JmapTransport, args: Record<string, unknown>, options?: RequestOptions): Promise<JmapResponse> {
  const calls: JmapMethodCall[] = [["Email/set", args, "0"]];
  return options ? t.request(calls, undefined, options) : t.request(calls);
}

/**
 * Reject an Email/set response that reports a method-level error or per-id
 * `notUpdated`/`notDestroyed` failures. `request()` only throws on HTTP
 * errors, so without this the store removes rows the server refused. (#956)
 * The error names the ids left unchanged (jmapErrorFailedIds): the refused
 * ones, or every one of `ids` when the whole call was refused.
 */
export function assertEmailSetSucceeded(response: JmapResponse, action: string, ids?: string[]): void {
  const [name, result] = answerAt(response) ?? [];
  if (name === "error") {
    const error = jmapError(`Failed to ${action}: ${result?.description || result?.type || 'unknown error'}`, result);
    if (ids) error.jmapFailedIds = [...ids];
    throw error;
  }
  const failed: Record<string, JmapErrorInfo> = {
    ...(result?.notUpdated ?? {}),
    ...(result?.notDestroyed ?? {}),
  };
  const failedIds = Object.keys(failed);
  if (failedIds.length === 0) return;
  const first = failed[failedIds[0]];
  const reason = first?.description || first?.type || 'unknown error';
  const error = jmapError(
    failedIds.length === 1
      ? `Failed to ${action}: ${reason}`
      : `Failed to ${action} ${failedIds.length} email(s); first error: ${reason}`,
    first,
  );
  error.jmapFailedIds = failedIds;
  throw error;
}

/**
 * {@link assertEmailSetSucceeded} for a write sent in batches, one response
 * per entry of `batches`, checked once all of them were sent: one refused
 * message must not leave the rest of a selection unchanged. Throws for the
 * first refusal, naming what every batch left unchanged, so a caller can
 * show the rest as done.
 *
 * `requestError`: the request of the batch after the last response failed
 * outright (the connection dropped), and the write stopped there. That batch
 * and the ones after it count as unchanged, the ones before as written.
 */
export function assertEmailSetBatchesSucceeded(responses: JmapResponse[], batches: string[][], action: string, requestError?: unknown): void {
  let failure: JmapError | null = null;
  const failedIds: string[] = [];
  for (let i = 0; i < responses.length; i++) {
    try {
      assertEmailSetSucceeded(responses[i], action, batches[i]);
    } catch (error) {
      failure ??= error as JmapError;
      failedIds.push(...(jmapErrorFailedIds(error) ?? batches[i]));
    }
  }
  if (responses.length < batches.length) {
    failure ??= (requestError instanceof Error ? requestError : new Error(`Failed to ${action}`)) as JmapError;
    failedIds.push(...batches.slice(responses.length).flat());
  }
  if (failure) {
    failure.jmapFailedIds = failedIds;
    throw failure;
  }
}

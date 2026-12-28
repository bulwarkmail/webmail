/**
 * Reading message lists and messages: the properties a list row and an
 * opened message ask for, and what rides along with a list page (thread
 * sizes, the drafts' conversations).
 */
import { call, type Call } from "./core/batch";
import { KEYWORD_DRAFT } from './patch-pointer';
import { scopedKeys } from './scoped-ids';
import type { Email, Thread } from './types';
import { authenticationResultsOnReceipt, handedInBySignedInUser, isImportedMessage, parseAuthenticationResults, topAuthenticationResultsOnReceipt } from '@/lib/email-headers';
import { LIST_PRIORITY_PROPERTIES, applyListPriority } from '@/lib/message-priority';
import { isOnlyInMailboxes } from '@/lib/reply-drafts';

// Cap for the follow-up Email/get issued when a displayed body part comes
// back truncated at the normal 256000-byte limit (see refetchTruncatedBodyValues
// / #884). Bounded well above the default so it stays rare in practice while
// still guarding against unbounded memory use on a malicious/oversized body.
export const TRUNCATED_BODY_REFETCH_MAX_BYTES = 8_000_000;

// Opening one message needs its whole body, so its fetch takes more than the
// list-sized cap: a newsletter just over 256 kB came back truncated and was
// fetched a second time. Larger bodies still take the refetch above.
export const OPEN_EMAIL_MAX_BODY_BYTES = 1_000_000;

export interface JMAPEmailHeader {
  name: string;
  value: string;
}

export const KEYWORDS_CAPABILITY = 'https://bulwarkmail.com/ns/jmap/keywords';

export const EMAIL_LIST_PROPERTIES = [
  "id",
  "threadId",
  "mailboxIds",
  "keywords",
  "size",
  "receivedAt",
  // The "Date sent" list order sorts each page on it client-side too; without
  // it every row fell back to receivedAt and undid the server order (#1219).
  "sentAt",
  "from",
  "to",
  "cc",
  "subject",
  "preview",
  "hasAttachment",
  // No "attachments" here: Stalwart answers it (like bodyStructure/textBody)
  // by reading and parsing every message's full raw blob, so a 300-row page of
  // mail with large files took seconds instead of milliseconds (#1089). List
  // rows fetch their attachment chips lazily via getEmailAttachments.
  // Needed so list rows can serve drag-out to the file system as .eml.
  // Served from stored metadata, so it costs nothing.
  "blobId",
  // The sender check, so list avatars can drop the favicon of a forged From
  // (#1439). Stalwart answers header properties from the stored raw headers,
  // not the message blob.
  "header:Authentication-Results:all",
  // Whose those results are: only the receiving server's count (#1740).
  "header:Received:all",
  // X-Priority and Importance, for the high/low priority mark on rows (#1809).
  ...LIST_PRIORITY_PROPERTIES,
] as const;

function headerStrings(raw: unknown): string[] | undefined {
  return Array.isArray(raw) ? raw.filter((value): value is string => typeof value === "string") : undefined;
}

/**
 * Parse the Authentication-Results headers a list fetch asked for, as the
 * full message fetch does from `headers`, and drop the raw properties. Only
 * results the receiving server wrote are kept (authenticationResultsOnReceipt
 * when the row has its headers in order, else
 * topAuthenticationResultsOnReceipt); the rest, and all of a message from an
 * imported file, are left out and marked authenticationResultsIgnored. A row
 * without the Received lines (the offline store keeps only what it synced)
 * is judged by its results alone, as before. A row without results whose
 * Received lines show it was handed in here is marked so (`handedInHere`);
 * for the rest the full message's headers decide. The priority headers become
 * `priority` (applyListPriority).
 */
export function applyListAuthenticationResults(emails: Email[]): Email[] {
  for (const email of emails) {
    const record = email as unknown as Record<string, unknown>;
    applyListPriority(record);
    const headers = headerStrings(record["header:Authentication-Results:all"]);
    const received = headerStrings(record["header:Received:all"]);
    delete record["header:Authentication-Results:all"];
    delete record["header:Received:all"];
    if (!headers || headers.length === 0) {
      if (received && handedInBySignedInUser(received)) email.handedInHere = true;
      continue;
    }
    const ordered = Array.isArray(email.headers) ? email.headers as unknown as JMAPEmailHeader[] : undefined;
    const fromReceivingServer = !isImportedMessage(email) && (
      ordered ? authenticationResultsOnReceipt(ordered)
        : received ? topAuthenticationResultsOnReceipt(received, headers)
          : true
    );
    if (fromReceivingServer) email.authenticationResults = parseAuthenticationResults(headers);
    else email.authenticationResultsIgnored = true;
  }
  return emails;
}

// Body-part fields an attachment chip needs (see components/email/attachment-chips.tsx).
export const LIST_ATTACHMENT_BODY_PROPERTIES = [
  "partId", "blobId", "size", "name", "type", "charset", "cid", "disposition",
] as const;

/**
 * How many messages `discoverKeywords` walks before it gives up and reports an
 * incomplete scan. A keyword only has to sit on one message to be worth
 * recovering, so there is no cheaper place to stop than "all of them" - the cap
 * exists so a very large account cannot turn a settings page into an unbounded
 * page-by-page crawl, not because the tail is uninteresting.
 */
export const DEFAULT_KEYWORD_SCAN_LIMIT = 25000;

// How long an inconclusive keyword-sort polarity probe (#718) is trusted
// before the next folder fetch tries again.
export const KEYWORD_SORT_PROBE_RETRY_MS = 5 * 60 * 1000;

export function namespaceMailboxIds(emails: Email[], accountId: string): void {
  for (const email of emails) {
    if (!email.mailboxIds) continue;
    email.mailboxIds = scopedKeys(email.mailboxIds, accountId);
  }
}

/**
 * Message counts per thread id from the Thread/get chained onto a list
 * request; undefined when the server did not answer it (one that cannot
 * resolve a wildcard back-reference fails just that call).
 */
export function threadCountsFrom(methodResponse: unknown): Record<string, number> | undefined {
  if (!Array.isArray(methodResponse) || methodResponse[0] !== "Thread/get") return undefined;
  const list = (methodResponse[1] as { list?: Thread[] } | undefined)?.list;
  if (!Array.isArray(list)) return undefined;
  const counts: Record<string, number> = {};
  for (const thread of list) counts[thread.id] = thread.emailIds?.length ?? 0;
  return counts;
}

/**
 * How many of the account's drafts a list page reads the conversations of
 * (#1798). A draft beyond them leaves its row without the "Draft" marker.
 */
export const DRAFT_THREADS_LIMIT = 200;

/**
 * Draft id -> thread id from the Email/get chained onto a list request
 * (#1798); undefined when the server did not answer it.
 */
export function draftThreadsFrom(methodResponses: unknown[] | undefined): Record<string, string> | undefined {
  const answer = methodResponses?.find((r) => Array.isArray(r) && r[2] === "draftThreads") as [string, { list?: Email[] }] | undefined;
  if (!answer || answer[0] !== "Email/get" || !Array.isArray(answer[1]?.list)) return undefined;
  // A draft thrown away keeps $draft in Trash (#1950). A server that can't
  // name its Trash leaves them all in, as before.
  const trash = methodResponses?.find((r) => Array.isArray(r) && r[2] === "draftTrash") as [string, { ids?: unknown }] | undefined;
  const trashIds = new Set(trash?.[0] === "Mailbox/query" && Array.isArray(trash[1]?.ids) ? trash[1].ids as string[] : []);
  const threads: Record<string, string> = {};
  for (const draft of answer[1].list) {
    if (typeof draft.id !== "string" || typeof draft.threadId !== "string") continue;
    if (isOnlyInMailboxes(draft.mailboxIds, trashIds)) continue;
    threads[draft.id] = draft.threadId;
  }
  return threads;
}

/** The calls that read the account's drafts and their conversations (#1798). */
export function draftThreadCalls(accountId: string): Call[] {
  return [
    call("Email/query", {
      accountId,
      filter: { hasKeyword: KEYWORD_DRAFT },
      sort: [{ property: "receivedAt", isAscending: false }],
      limit: DRAFT_THREADS_LIMIT,
    }, "draftIds"),
    call("Email/get", {
      accountId,
      "#ids": { resultOf: "draftIds", name: "Email/query", path: "/ids" },
      properties: ["id", "threadId", "mailboxIds"],
    }, "draftThreads"),
    call("Mailbox/query", { accountId, filter: { role: "trash" } }, "draftTrash"),
  ];
}

export function computeHasMore(position: number, emailCount: number, total: number, limit: number): boolean {
  if (total > 0) return (position + emailCount) < total;
  return emailCount === limit;
}

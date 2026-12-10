/**
 * Mailboxes as the server lists them, and the folder patch of a message.
 */
import type { JmapResponse } from './core/protocol';

/**
 * Build the `mailboxIds` portion of an `Email/set` PatchObject as a full-property
 * replacement — `{ mailboxIds: { <id>: true, ... } }` — instead of per-id
 * `mailboxIds/<id>` JSON-Pointer patches.
 *
 * Two reasons:
 *  1. It states the actual intent of a post-send / undo-send move: the message
 *     should belong to *exactly* the given mailbox(es).
 *  2. It avoids per-id JSON-Pointer tokens entirely. Stalwart (observed on
 *     0.15.5) rejects an `Email/set` PatchObject whose pointer token is a
 *     purely-numeric string — e.g. `mailboxIds/0` for a mailbox whose JMAP id is
 *     "0" — with `invalidProperties: "Invalid patch value"` (it treats the digits
 *     as a JSON-Pointer array index even though `mailboxIds` is a JSON object;
 *     cf. RFC 6901 §4, and RFC 8620 §1.2's warning against interop-hostile ids).
 *     That silently stranded already-delivered mail in Drafts for accounts whose
 *     Drafts/Sent mailbox id happened to be all digits (a full member of `0`,
 *     `1`, … `9`, `10`, … was verified rejected; ids containing a letter work).
 *     Stalwart fixed the parsing in 0.16.5 (stalwartlabs/stalwart@175f34ea,
 *     jmap-tools 0.1.5), but earlier deployments remain in the wild — and not
 *     emitting interop-hostile pointer tokens is the safer shape regardless.
 *
 * This is a *replacement*: it drops any other mailbox membership the message
 * had, so callers must know the complete target set. Do NOT also place a
 * `mailboxIds/<id>` pointer key in the same PatchObject — a pointer whose prefix
 * is another key in the object is illegal (RFC 8620 §5.3).
 */
export function mailboxIdsReplacement(
  mailboxId: string,
  ...moreMailboxIds: string[]
): { mailboxIds: Record<string, true> } {
  const mailboxIds: Record<string, true> = { [mailboxId]: true };
  for (const id of moreMailboxIds) mailboxIds[id] = true;
  return { mailboxIds };
}

export interface JMAPMailbox {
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
  myRights?: Record<string, boolean>;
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

// A Mailbox/get without ids over maxObjectsInGet: Stalwart 0.16 cuts the list
// at the limit without saying so, 1.0 answers requestTooLarge (RFC 8620 §5.1).
export function mailboxListCapped(response: JmapResponse["methodResponses"][number] | undefined, maxObjects: number): boolean {
  if (response?.[0] === "Mailbox/get") return Array.isArray(response[1].list) && response[1].list.length >= maxObjects;
  return response?.[0] === "error" && response[1].type === "requestTooLarge";
}

// Every new message or flag change moves the Mailbox state (the counts), so a
// paged load is retried a few times before the refresh gives up.
export const MAILBOX_TREE_ATTEMPTS = 3;

export class MailboxListChangedError extends Error {
  constructor() {
    super("Mailbox list changed while it was being loaded");
  }
}

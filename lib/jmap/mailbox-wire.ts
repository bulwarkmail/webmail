/**
 * The folder patch of a message, and how to tell a mailbox list the server cut short.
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
 *  2. It avoids per-id JSON-Pointer tokens entirely: a server may take a
 *     purely-numeric token (`mailboxIds/0`) for an array index and refuse the
 *     patch (RFC 6901 §4; RFC 8620 §1.2 warns against such ids).
 *
 * This is a *replacement*: it drops any other mailbox membership the message
 * had, so callers must know the complete target set. Do NOT also place a
 * `mailboxIds/<id>` pointer key in the same PatchObject — a pointer whose prefix
 * is another key in the object is illegal (RFC 8620 §5.3).
 */
export function mailboxIdsReplacement(mailboxId: string): { mailboxIds: Record<string, true> } {
  return { mailboxIds: { [mailboxId]: true } };
}

// A Mailbox/get without ids over maxObjectsInGet: Stalwart answers
// requestTooLarge (RFC 8620 §5.1).
export function mailboxListCapped(response: JmapResponse["methodResponses"][number] | undefined): boolean {
  return response?.[0] === "error" && response[1].type === "requestTooLarge";
}

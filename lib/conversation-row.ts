import type { Email } from "@/lib/jmap/types";

/** What can be done to a conversation row as a whole. */
export type RowAction =
  | "delete" | "move" | "archive" | "spam" | "notSpam" | "read" | "star" | "tag" | "pin" | "removeFromFolder" | "copy";

/**
 * The rule for conversation rows.
 *
 * An action on a conversation row acts on the messages the row holds: the
 * conversation's messages the list has (in a folder, those in that folder;
 * in search results, the ones the search found, wherever they are), as
 * ticking the row and using the action does. That holds for every way a row
 * is acted on: its hover buttons, a swipe, its menu, drag to a folder, and
 * the keys on a Mountain View cursor row. It covers Delete, Move, Archive,
 * Spam, Not spam, Pin, mark read or unread, star, tags, Remove from this
 * folder and Copy to account. Except:
 *
 * - No row action touches a draft. An unsent reply is not deleted, archived,
 *   moved or marked by an action on its conversation's row; a draft is acted
 *   on from Drafts, or from its own row.
 * - Archive never takes a Sent copy out of Sent, and Spam never reports one:
 *   a reply the user sent is theirs to keep where it is, and reporting it
 *   would teach the filter their own mail. In Sent itself the row's
 *   messages are the Sent copies, and both act on them.
 * - Delete takes the user's Sent copies with the rest; when the row's folder
 *   doesn't show them (a search row), its question and toast say how many.
 *
 * An action in the reader on the open message acts on that message, unless
 * its name says "conversation" (Delete conversation, Move conversation to…).
 *
 * Reply, Reply all, Forward, Forward as attachment, Edit, Print, Save as,
 * View source, Find from sender and Rules are about one message, and take
 * the row's newest.
 *
 * `members`: the row's messages, newest first. A row of one message is that
 * message, whatever it is.
 */
export function rowMessages(
  members: Email[],
  action: RowAction,
  where: {
    /** The role of the folder the list shows (null for a view of several). */
    folderRole: string | null | undefined;
    inSent: (email: Email) => boolean;
    inDrafts: (email: Email) => boolean;
  },
): Email[] {
  if (members.length < 2) return members;
  return members.filter((email) => {
    const draft = email.keywords?.$draft === true || where.inDrafts(email);
    if (draft && where.folderRole !== "drafts") return false;
    if ((action === "archive" || action === "spam") && where.folderRole !== "sent" && where.inSent(email)) return false;
    return true;
  });
}

/** The row's Sent copies its folder doesn't show, which a Delete of the row takes too. */
export function sentCopiesOutsideFolder(members: Email[], where: { folderRole: string | null | undefined; inSent: (email: Email) => boolean }): number {
  return where.folderRole === "sent" ? 0 : members.filter(where.inSent).length;
}

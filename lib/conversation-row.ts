import type { Email } from "@/lib/jmap/types";
import { emailKeyFor, threadKeyFor } from "@/lib/thread-utils";
import { isAllFoldersSearchScope } from "@/lib/search-scope-folders";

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
 * folder and Copy to account. Ticked rows go the same way: each action of
 * the selection bar takes, of a conversation whose listed messages are all
 * ticked, what the row's own action would (rowSelection). Except:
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
 * - In a search across folders the row has no folder of its own (listFolderRole):
 *   a draft stays out even while Drafts is open, a Sent copy even in Sent.
 * - A drag takes the row's messages for Move; dropped on Archive, those for
 *   Archive, on Junk those for Spam (dropRowAction).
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

/** Where a row is listed, as rowMessages takes it. */
export type RowWhere = Parameters<typeof rowMessages>[2];

/**
 * The folder role rowMessages takes for the list on screen: the open
 * folder's, or during a search the role of the one folder it is scoped to.
 * A search across folders lists rows from anywhere, so none (null).
 */
export function listFolderRole(o: {
  viewedRole: string | null | undefined;
  searching: boolean;
  searchMailboxId: string;
  roleOf: (mailboxId: string) => string | null | undefined;
}): string | null {
  if (!o.searching) return o.viewedRole ?? null;
  if (isAllFoldersSearchScope(o.searchMailboxId)) return null;
  return o.roleOf(o.searchMailboxId) ?? null;
}

/**
 * The keys a selection-bar action takes: each conversation whose listed
 * messages are all ticked (a ticked row) goes by rowMessages for `action`;
 * a message ticked alone, or a row of one, is taken as it is. `listed`: the
 * list's messages, of which conversations are made as the list makes rows.
 */
export function rowSelection(selected: ReadonlySet<string>, listed: readonly Email[], action: RowAction, where: RowWhere): Set<string> {
  const byThread = new Map<string, Email[]>();
  for (const email of listed) {
    const key = threadKeyFor(email);
    const members = byThread.get(key);
    if (members) members.push(email); else byThread.set(key, [email]);
  }
  const out = new Set(selected);
  for (const members of byThread.values()) {
    if (members.length < 2 || !members.every((email) => selected.has(emailKeyFor(email)))) continue;
    const taken = new Set(rowMessages(members, action, where).map(emailKeyFor));
    for (const email of members) if (!taken.has(emailKeyFor(email))) out.delete(emailKeyFor(email));
  }
  return out;
}

/** The row action a drop on a folder of `role` is: Archive on Archive, Spam on Junk, else Move. */
export function dropRowAction(role: string | null | undefined): RowAction {
  return role === "archive" ? "archive" : role === "junk" ? "spam" : "move";
}

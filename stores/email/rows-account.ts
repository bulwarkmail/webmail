import { splitScopedId } from "@/lib/jmap/scoped-ids";
import type { Email } from "@/lib/jmap/types";
import { isAllFoldersSearchScope } from "@/lib/search-scope-folders";
import { resolveUnstampedEmailAccountId } from "@/stores/email/routing";

/**
 * The account of the list's unstamped rows (resolveUnstampedEmailAccountId), also while the
 * login's folder list isn't in yet: the id of a shared folder names its account.
 */
export function listedRowsAccount(view: Parameters<typeof resolveUnstampedEmailAccountId>[0]): string | undefined {
  if (view.mailboxes.some((mailbox) => mailbox.id === view.selectedMailbox)) return resolveUnstampedEmailAccountId(view);
  if (view.searchActive && isAllFoldersSearchScope(view.searchMailboxId)) return undefined;
  return splitScopedId(view.selectedMailbox ?? "")?.accountId;
}

/**
 * Whether `after` is `before` with other flags, not the message of the same id in another
 * account: a change to a row keeps the parts it doesn't touch, a row read from the server
 * has its own.
 */
export function isSameRow(before: Email | undefined, after: Email | undefined): boolean {
  if (!before || !after) return false;
  return before === after || (before.id === after.id && !!before.from && before.from === after.from);
}

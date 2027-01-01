import type { Email, Mailbox } from "./jmap/types";

// Whether an email belongs to a given mailbox.
// Own-account emails carry bare ids (equal to both `id` and `originalId`).
// As of #281 V3, EVERY client fetch path (getEmails/getEmail/getThreadEmails/
// searchEmails/advancedSearchEmails) namespaces shared/delegated emails'
// `mailboxIds` to the store id (`${ownerId}:${origId}`), so the `ids[mailbox.id]`
// fast path below matches own and shared mailboxes alike - one id space.
// The `originalId` branches remain as a defensive fallback for any email that
// still carries a bare owner id (scoped to the owning account via
// `sourceAccountId === mailbox.accountId` so a bare owner id can't collide with
// another account's folder). (#281)
export function emailInMailbox(
  email: { mailboxIds?: Record<string, boolean>; sourceAccountId?: string },
  mailbox: Mailbox,
): boolean {
  const ids = email.mailboxIds;
  if (!ids) return false;
  if (ids[mailbox.id]) return true;
  if (!mailbox.isShared && mailbox.originalId) return !!ids[mailbox.originalId];
  if (
    mailbox.isShared &&
    mailbox.originalId &&
    email.sourceAccountId &&
    email.sourceAccountId === mailbox.accountId
  ) {
    return !!ids[mailbox.originalId];
  }
  return false;
}

/**
 * JMAP accountId of the account a message lives in, for scoping its Move menu.
 *
 * Stamped messages (unified and search views) name their account. Otherwise
 * the folders the message is in decide: a shared account's mailboxIds are
 * namespaced exactly like its folders in the merged list. The open folder is
 * the last resort, for a message whose folders are not loaded.
 */
export function resolveMoveOwnerAccountId(
  email: Pick<Email, "sourceAccountId" | "mailboxIds"> | null | undefined,
  mailboxes: Mailbox[],
  selectedMailboxId: string | null | undefined,
): string | undefined {
  if (email?.sourceAccountId) return email.sourceAccountId;
  const inIds = email?.mailboxIds ?? {};
  const container = mailboxes.find((m) => inIds[m.id]);
  if (container?.accountId) return container.accountId;
  return mailboxes.find((m) => m.id === selectedMailboxId)?.accountId;
}

/**
 * Folder-level write rights for one message, shared by the list's context menu
 * and a conversation message's menu: Move needs `mayRemoveItems`, Tag needs
 * `maySetKeywords`, and a read-only account allows neither.
 */
export function messageFolderRights(
  email: Pick<Email, "mailboxIds" | "sourceAccountId">,
  mailboxes: Mailbox[],
  ownerAccountId: string | undefined,
  client: { getAccountId?: () => string | undefined; getAccountInfo?: (accountId: string) => { isReadOnly?: boolean } | null } | null | undefined,
  selectedMailbox?: string,
): { canMoveFrom: boolean; canTag: boolean; currentMailboxId: string | null } {
  const ownAccountId = client?.getAccountId?.();
  const accountId = ownerAccountId ?? ownAccountId;
  const readOnly = !!accountId && client?.getAccountInfo?.(accountId)?.isReadOnly === true;
  const inFolders = mailboxes.filter((m) => {
    if (accountId && (m.accountId ? m.accountId !== accountId : m.isShared || accountId !== ownAccountId)) return false;
    return emailInMailbox(email, m)
      || (!!ownerAccountId && m.accountId === ownerAccountId && !!m.originalId && !!email.mailboxIds?.[m.originalId]);
  });
  const current = selectedMailbox ? mailboxes.find((m) => m.id === selectedMailbox) : undefined;
  return {
    canMoveFrom: !readOnly && inFolders.every((m) => m.myRights?.mayRemoveItems !== false),
    canTag: !readOnly && (inFolders.length === 0 || inFolders.some((m) => m.myRights?.maySetKeywords !== false)),
    currentMailboxId: current && inFolders.includes(current) ? selectedMailbox! : null,
  };
}

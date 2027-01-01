"use client";

import { createContext, memo, useContext, useMemo, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { useShallow } from "zustand/react/shallow";
import { useEmailTagScope } from "@/hooks/use-account-tags";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { useSettingsStore } from "@/stores/settings-store";
import { removalFolder } from "@/stores/email/moves";
import { inAccountFolder, isOfOpenFolder, listRowSource, mailboxesInView, sourceMailboxes } from "@/stores/email/routing";
import type { EmailStore } from "@/stores/email/types";
import { localizeMailboxName } from "@/lib/mailbox-label";
import { getMailboxPath } from "@/lib/mailbox-tree";
import { getEmailTagIds } from "@/lib/thread-utils";
import { jmapIdOf } from "@/lib/unified-mailbox";
import { cn } from "@/lib/cn";
import type { Email, Mailbox } from "@/lib/jmap/types";
import { FolderChip } from "./folder-chip";
import { TAG_GROUP_CLASS, TagBadge } from "./tag-badge";

type FolderEmail = Pick<Email, "mailboxIds" | "sourceClientAccountId" | "sourceAccountId">;

/** Whether the conversation on screen spans different folders (null outside a provider). */
export const ConversationFolderContext = createContext<boolean | null>(null);
const EMPTY: string[] = [];

function foldersFor(state: EmailStore, email: FolderEmail): Mailbox[] {
  const { login, account } = listRowSource(state)(email);
  if (login && account) return sourceMailboxes(state, login, account);
  return mailboxesInView(state).filter((m) => (account ? m.accountId === account : !m.isShared));
}

function folderIdsOf(state: EmailStore, email: FolderEmail): string[] {
  const matched = foldersFor(state, email).filter((f) => inAccountFolder(email, f)).map((f) => f.id);
  return matched.length > 0
    ? matched
    : Object.entries(email.mailboxIds ?? {}).filter(([, on]) => on).map(([id]) => id);
}

function sameFolderSet(state: EmailStore, a: FolderEmail, b: FolderEmail): boolean {
  const sa = listRowSource(state)(a);
  const sb = listRowSource(state)(b);
  if (sa.login !== sb.login || sa.account !== sb.account) return false;
  const ia = folderIdsOf(state, a);
  const ib = folderIdsOf(state, b);
  return ia.length === ib.length && ia.every((id) => ib.includes(id));
}

/** Whether a conversation's messages live in different folders, worked out once for all of them. */
export function useMixedFolders(emails: readonly FolderEmail[] | undefined): boolean | null {
  useAuthStore(useShallow((s) => [s.activeAccountId, s.connectedAccountsRevision]));
  const mixed = useEmailStore((state) => {
    if (!emails || emails.length < 2 || removalFolder(state)) return false;
    return emails.some((email, i) => i > 0 && !sameFolderSet(state, emails[0], email));
  });
  return emails ? mixed : null;
}

export function ConversationFolderProvider({ emails, children }: { emails: readonly FolderEmail[]; children: ReactNode }) {
  return <ConversationFolderContext.Provider value={useMixedFolders(emails)}>{children}</ConversationFolderContext.Provider>;
}

const MessageTagChips = memo(function MessageTagChips({ email, tagIds }: { email: FolderEmail; tagIds: string[] }) {
  const tagScope = useEmailTagScope(email);
  return <>{tagIds.map((id) => <TagBadge key={id} tagId={id} variant="badge" scope={tagScope} className="max-w-[min(12rem,100%)]" />)}</>;
});

/**
 * Where one message of a conversation is filed, and the labels on it, beside
 * its sender (#2702). A folder chip appears only when it adds information:
 * outside the open folder in a single-folder view, or when the conversation's
 * messages span different folders in aggregate views.
 */
export const ConversationMessageChips = memo(function ConversationMessageChips({
  email, className, showTags = true,
}: { email: Email; className?: string; showTags?: boolean }) {
  const tSidebar = useTranslations("sidebar");
  const showTagChips = useSettingsStore((state) => state.showTagChips);
  const conversationMixed = useContext(ConversationFolderContext);
  useAuthStore(useShallow((s) => [s.activeAccountId, s.connectedAccountsRevision]));
  const folderEntries = useEmailStore(useShallow((state): string[] => {
    const open = removalFolder(state);
    if (!open && conversationMixed === false) return EMPTY;
    const list = foldersFor(state, email);
    const hideOpen = !!open && isOfOpenFolder(state, email);
    const nameOf = (mb: Pick<Mailbox, "role" | "name">) =>
      localizeMailboxName(mb.role, mb.name, (key) => tSidebar(`mailboxes.${key}`));
    const out: string[] = [];
    for (const folder of list) {
      if (!inAccountFolder(email, folder)) continue;
      if (hideOpen && jmapIdOf(folder) === jmapIdOf(open)) continue;
      out.push(folder.id, nameOf(folder), getMailboxPath(folder, list, " / ", nameOf));
    }
    return out.length > 0 ? out : EMPTY;
  }));
  const tagIds = useMemo(
    () => (showTags && showTagChips ? getEmailTagIds(email.keywords) : []),
    [showTags, showTagChips, email.keywords],
  );
  if (folderEntries.length === 0 && tagIds.length === 0) return null;
  return (
    <span className={cn(TAG_GROUP_CLASS, "flex-wrap max-w-full", className)} data-conversation-message-chips="">
      {Array.from({ length: folderEntries.length / 3 }, (_, i) => (
        <FolderChip key={folderEntries[i * 3]} folderId={folderEntries[i * 3]} name={folderEntries[i * 3 + 1]} title={folderEntries[i * 3 + 2]} className="max-w-[min(12rem,100%)]" />
      ))}
      {tagIds.length > 0 && <MessageTagChips email={email} tagIds={tagIds} />}
    </span>
  );
});

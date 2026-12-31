"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { Folder } from "@/components/icons";
import { useEmailTagScope } from "@/hooks/use-account-tags";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { useSettingsStore } from "@/stores/settings-store";
import { accountFolders } from "@/stores/email/routing";
import { localizeMailboxName } from "@/lib/mailbox-label";
import { getEmailTagIds } from "@/lib/thread-utils";
import { cn } from "@/lib/cn";
import type { Email, Mailbox } from "@/lib/jmap/types";
import { TAG_GROUP_CLASS, TagBadge } from "./tag-badge";

/**
 * The folders a conversation message is in, named the way the sidebar names
 * them. The message's own account decides which folder list answers (#2702):
 * a conversation can hold mail from more than one, and the folder the
 * conversation was opened from says nothing about the others.
 */
function useMessageFolders(email: Pick<Email, "mailboxIds" | "sourceClientAccountId" | "sourceAccountId">): Mailbox[] {
  const activeAccountId = useAuthStore((state) => state.activeAccountId);
  const ownAccountId = useAuthStore((state) => state.client?.getAccountId());
  // Drawn again when a folder list arrives or changes, not on every store write.
  const lists = useEmailStore((state) => state.mailboxes);
  const accountLists = useEmailStore((state) => state.accountMailboxes);
  const viewingAccountId = useEmailStore((state) => state.viewingAccountId);
  const ids = email.mailboxIds;
  return useMemo(() => {
    const login = email.sourceClientAccountId ?? viewingAccountId ?? activeAccountId;
    const account = email.sourceAccountId ?? ownAccountId;
    const list = login && account
      ? accountFolders({ mailboxes: lists, accountMailboxes: accountLists }, login, account, ownAccountId)
      : lists;
    return list.filter((folder) => ids?.[folder.id] || (!!folder.originalId && !!ids?.[folder.originalId]));
  }, [email.sourceClientAccountId, email.sourceAccountId, ids, lists, accountLists, viewingAccountId, activeAccountId, ownAccountId]);
}

/**
 * Where one message of a conversation is filed, and the labels on it, beside
 * its sender (#2702). The list only shows a folder chip in the views that mix
 * folders; a conversation mixes them by nature, so each message says.
 * Tags follow the list's "show tags" setting unless `showTags={false}`
 * (used when the caller already renders the message's labels).
 */
export function ConversationMessageChips({ email, className, showTags = true }: { email: Email; className?: string; showTags?: boolean }) {
  const tSidebar = useTranslations("sidebar");
  const showTagChips = useSettingsStore((state) => state.showTagChips);
  const folders = useMessageFolders(email);
  const tagScope = useEmailTagScope(email);
  const tagIds = showTags && showTagChips ? getEmailTagIds(email.keywords) : [];
  if (folders.length === 0 && tagIds.length === 0) return null;
  return (
    <span className={cn(TAG_GROUP_CLASS, "flex-wrap max-w-full", className)} data-conversation-message-chips="">
      {folders.map((folder) => {
        const name = localizeMailboxName(folder.role, folder.name, (key) => tSidebar(`mailboxes.${key}`));
        return (
          <span
            key={folder.id}
            className="inline-flex max-w-[12rem] shrink-0 items-center gap-1 truncate rounded-full border border-border bg-muted/40 px-1.5 py-0.5 text-2xs text-muted-foreground"
            title={name}
            data-conversation-folder={folder.id}
          >
            <Folder className="h-3 w-3 shrink-0" />
            <span className="truncate">{name}</span>
          </span>
        );
      })}
      {tagIds.map((id) => (
        <TagBadge key={id} tagId={id} variant="badge" scope={tagScope} className="max-w-[min(12rem,100%)]" />
      ))}
    </span>
  );
}

"use client";

import { createContext, memo, useContext, useMemo, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { useEmailTagScope } from "@/hooks/use-account-tags";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { useSettingsStore } from "@/stores/settings-store";
import { removalFolder } from "@/stores/email/moves";
import { inAccountFolder, loginClient, mailboxesInView, originSource, resolveUnstampedEmailAccountId, sourceMailboxesKey } from "@/stores/email/routing";
import type { EmailStore } from "@/stores/email/types";
import { isFilterEmpty } from "@/lib/jmap/search-utils";
import { localizeMailboxName } from "@/lib/mailbox-label";
import { getMailboxPath } from "@/lib/mailbox-tree";
import { getEmailTagIds } from "@/lib/thread-utils";
import { cn } from "@/lib/cn";
import type { Email, Mailbox } from "@/lib/jmap/types";
import { FolderChip } from "./folder-chip";
import { TAG_GROUP_CLASS, TagBadge } from "./tag-badge";

type MessageFolderEmail = Pick<Email, "mailboxIds" | "sourceClientAccountId" | "sourceAccountId">;

/**
 * Whether the conversation on screen spans more than one folder set. Used when
 * no single folder is open (unified views, all-folders search, tag list), so a
 * conversation whose messages all live in the same folder stays calm.
 * Null when rendered outside a conversation provider (standalone tests).
 */
const ConversationFolderContext = createContext<boolean | null>(null);

const FIELD_SEP = "\x1f";
const ROW_SEP = "\x1e";
const ANCESTOR_SEP = "\x1d";
const PART_SEP = "\x1c";

function resolveMessageLocation(
  state: EmailStore,
  email: MessageFolderEmail,
): { login: string | undefined; account: string | undefined; ownAccountId: string | undefined; list: Mailbox[] } {
  const auth = useAuthStore.getState();
  const origin = email.sourceClientAccountId && email.sourceAccountId
    ? undefined
    : originSource(email, state.viewingAccountId);
  const login = email.sourceClientAccountId ?? origin?.login ?? state.viewingAccountId ?? auth.activeAccountId ?? undefined;
  const client = login ? loginClient(login) : auth.client ?? undefined;
  const ownAccountId = client?.getAccountId?.();
  const account = email.sourceAccountId
    ?? origin?.account
    ?? resolveUnstampedEmailAccountId({
      mailboxes: mailboxesInView(state),
      selectedMailbox: state.selectedMailbox,
      searchActive: !!state.searchQuery || !isFilterEmpty(state.searchFilters),
      searchMailboxId: state.searchMailboxId,
    })
    ?? ownAccountId;

  const cached = login && account ? state.accountMailboxes[sourceMailboxesKey(login, account)] : undefined;
  let raw: Mailbox[];
  if (cached) {
    raw = cached;
  } else if (login) {
    const isActive = !auth.activeAccountId || login === auth.activeAccountId;
    raw = isActive
      ? (state.mailboxes.length > 0 ? state.mailboxes : state.accountMailboxes[login] ?? [])
      : [...(state.accountMailboxes[login] ?? []), ...(state.accountSharedMailboxes[login] ?? [])];
  } else {
    raw = state.mailboxes;
  }

  let list: Mailbox[];
  if (account) {
    const hasScoped = raw.some((m) => m.accountId === account);
    if (hasScoped) {
      list = raw.filter((m) => m.accountId === account || (!m.accountId && !m.isShared && account === ownAccountId));
    } else if (ownAccountId && account !== ownAccountId) {
      list = [];
    } else {
      list = raw.filter((m) => !m.isShared && (!m.accountId || m.accountId === account));
    }
  } else {
    list = raw.filter((m) => !m.isShared);
  }
  return { login, account, ownAccountId, list };
}

function matchedFoldersFor(state: EmailStore, email: MessageFolderEmail) {
  const location = resolveMessageLocation(state, email);
  const matched = location.list.filter((folder) => inAccountFolder(email, folder));
  return { ...location, matched };
}

function sameFolder(a: Mailbox, b: Mailbox): boolean {
  if (a.id === b.id) return true;
  if (a.originalId && (a.originalId === b.id || a.originalId === b.originalId)) return true;
  if (b.originalId && b.originalId === a.id) return true;
  return false;
}

function folderSetSignature(state: EmailStore, email: MessageFolderEmail): string {
  const { login, account, matched } = matchedFoldersFor(state, email);
  const ids = matched.length > 0
    ? matched.map((f) => f.id).sort()
    : Object.entries(email.mailboxIds ?? {})
      .filter(([, on]) => on)
      .map(([id]) => id)
      .sort();
  return `${login ?? ""}${FIELD_SEP}${account ?? ""}${FIELD_SEP}${ids.join(PART_SEP)}`;
}

/**
 * Computes once per conversation whether its messages live in different folders,
 * returning a boolean from the store so unrelated counter/list updates never
 * re-render the conversation's cards.
 */
export function ConversationFolderProvider({
  emails,
  children,
}: {
  emails?: readonly MessageFolderEmail[];
  children: ReactNode;
}) {
  useAuthStore((s) => s.activeAccountId);
  useAuthStore((s) => s.connectedAccountsRevision);
  const hasMixedFolders = useEmailStore((state) => {
    if (!emails || emails.length < 2) return false;
    // In a single-folder view each card compares directly against the open folder.
    if (removalFolder(state)) return false;
    const first = folderSetSignature(state, emails[0]);
    for (let i = 1; i < emails.length; i++) {
      if (folderSetSignature(state, emails[i]) !== first) return true;
    }
    return false;
  });
  return (
    <ConversationFolderContext.Provider value={emails ? hasMixedFolders : null}>
      {children}
    </ConversationFolderContext.Provider>
  );
}

interface ResolvedFolderChip {
  id: string;
  role: string;
  name: string;
  ancestors: Array<{ role: string; name: string }>;
}

function encodeVisibleFolders(
  state: EmailStore,
  email: MessageFolderEmail,
  conversationMixed: boolean | null,
): string {
  const open = removalFolder(state);
  if (!open && conversationMixed === false) return "";

  const { login, account, list, matched } = matchedFoldersFor(state, email);
  if (matched.length === 0) return "";

  let visible = matched;
  if (open) {
    const auth = useAuthStore.getState();
    const openLogin = state.viewingAccountId ?? auth.activeAccountId ?? undefined;
    const openAccount = open.accountId
      ?? (openLogin ? loginClient(openLogin)?.getAccountId?.() : auth.client?.getAccountId?.());
    const sameAccount = (!openLogin || !login || openLogin === login)
      && (!openAccount || !account || openAccount === account);
    if (sameAccount) {
      visible = matched.filter((folder) => !sameFolder(folder, open));
    }
  }
  if (visible.length === 0) return "";

  return visible
    .map((folder) => {
      const pathChain = getMailboxPath(
        folder,
        list,
        ANCESTOR_SEP,
        (mb) => `${mb.role ?? ""}${PART_SEP}${mb.name}`,
      );
      return `${folder.id}${FIELD_SEP}${folder.role ?? ""}${FIELD_SEP}${folder.name}${FIELD_SEP}${pathChain}`;
    })
    .join(ROW_SEP);
}

function decodeVisibleFolders(encoded: string): ResolvedFolderChip[] {
  if (!encoded) return [];
  return encoded.split(ROW_SEP).map((row) => {
    const [id, role, name, pathChain] = row.split(FIELD_SEP);
    const ancestors = (pathChain ? pathChain.split(ANCESTOR_SEP) : []).map((seg) => {
      const sep = seg.indexOf(PART_SEP);
      return sep === -1 ? { role: "", name: seg } : { role: seg.slice(0, sep), name: seg.slice(sep + 1) };
    });
    return { id, role, name, ancestors };
  });
}

/**
 * The folders to show for one conversation message, encoded as a primitive
 * string from the store so unread counter updates and unrelated store writes
 * never re-render the message card.
 */
function useMessageFolderChips(email: MessageFolderEmail): ResolvedFolderChip[] {
  const conversationMixed = useContext(ConversationFolderContext);
  useAuthStore((s) => s.activeAccountId);
  useAuthStore((s) => s.connectedAccountsRevision);
  const encoded = useEmailStore((state) => encodeVisibleFolders(state, email, conversationMixed));
  return useMemo(() => decodeVisibleFolders(encoded), [encoded]);
}

const MessageTagChips = memo(function MessageTagChips({
  email,
  tagIds,
}: {
  email: Pick<Email, "sourceClientAccountId" | "sourceAccountId">;
  tagIds: string[];
}) {
  const tagScope = useEmailTagScope(email);
  return (
    <>
      {tagIds.map((id) => (
        <TagBadge key={id} tagId={id} variant="badge" scope={tagScope} className="max-w-[min(12rem,100%)]" />
      ))}
    </>
  );
});

/**
 * Where one message of a conversation is filed, and the labels on it, beside
 * its sender (#2702). A folder chip appears only when it adds information:
 * outside the open folder in a single-folder view, or when the conversation's
 * messages span different folders in aggregate views.
 * Tags follow the list's "show tags" setting unless `showTags={false}`
 * (used when the caller already renders the message's labels).
 */
export const ConversationMessageChips = memo(function ConversationMessageChips({
  email,
  className,
  showTags = true,
}: {
  email: Email;
  className?: string;
  showTags?: boolean;
}) {
  const tSidebar = useTranslations("sidebar");
  const showTagChips = useSettingsStore((state) => state.showTagChips);
  const folders = useMessageFolderChips(email);
  const tagIds = useMemo(
    () => (showTags && showTagChips ? getEmailTagIds(email.keywords) : []),
    [showTags, showTagChips, email.keywords],
  );
  if (folders.length === 0 && tagIds.length === 0) return null;
  const localize = (role: string, name: string) =>
    localizeMailboxName(role || undefined, name, (key) => tSidebar(`mailboxes.${key}`));
  return (
    <span className={cn(TAG_GROUP_CLASS, "flex-wrap max-w-full", className)} data-conversation-message-chips="">
      {folders.map((folder) => {
        const name = localize(folder.role, folder.name);
        const path = folder.ancestors.length > 1
          ? folder.ancestors.map((seg) => localize(seg.role, seg.name)).join(" / ")
          : name;
        return (
          <FolderChip
            key={folder.id}
            folderId={folder.id}
            name={name}
            title={path}
            className="max-w-[min(12rem,100%)]"
          />
        );
      })}
      {tagIds.length > 0 && <MessageTagChips email={email} tagIds={tagIds} />}
    </span>
  );
});

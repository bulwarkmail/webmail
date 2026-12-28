"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { usePersistedState } from "@/hooks/use-persisted-state";
import { accountDisplayLabel } from "@/lib/account-utils";
import { resolveFolderCounts, type FolderCountMode } from "@/lib/folder-counts";
import { noteOpenedFolder, readRecentFolders, recentFolderKey } from "@/lib/folder-modes";
import { toUnicodeEmail } from "@/lib/idn";
import { localizeMailboxName } from "@/lib/mailbox-label";
import type { MailboxNode } from "@/lib/mailbox-tree";
import type { AccountEntry } from "@/stores/account-store";
import { useAuthStore } from "@/stores/auth-store";
import { FolderNameField, useFolderNaming } from "./folder-naming";
import { MailboxTreeItem } from "./mailbox-tree";
import { SidebarSectionHeader } from "./section-header";

const NO_FOLDERS = new Set<string>();

/** One login's folders as the pane has them: its own and the shared ones it reaches. */
export interface FolderSource {
  loginId: string;
  account?: AccountEntry;
  isActive: boolean;
  tree: MailboxNode[];
  shared: MailboxNode[];
}

interface ListedFolder {
  key: string;
  node: MailboxNode;
  source: FolderSource;
  label?: string;
}

/** Unread mail waits here: not what was thrown away or is still being written. */
function hasUnread(node: MailboxNode, modes: Record<string, FolderCountMode> | undefined): boolean {
  if (node.role === "trash" || node.role === "junk" || node.role === "drafts") return false;
  return resolveFolderCounts({
    unread: node.unreadEmails, total: node.totalEmails, role: node.role, mode: modes?.[node.id], showTotalGlobally: false, mountainView: false,
  }).unread > 0;
}

/** The folders opened last, the one on screen noted as such. */
export function useRecentFolders(open: { loginId: string; mailboxId: string } | null): string[] {
  const [recent, setRecent] = useState(readRecentFolders);
  const loginId = open?.loginId;
  const mailboxId = open?.mailboxId;
  useEffect(() => {
    if (loginId && mailboxId) setRecent(noteOpenedFolder(loginId, mailboxId));
  }, [loginId, mailboxId]);
  return recent;
}

/**
 * The folder pane's Unread and Recent sections: folders of every login listed, each on a
 * line of its own without its subfolders, in the order the folder list has them. With
 * several logins, under the name of its login.
 */
export function FolderListSections({
  sources, unread, recent, open, first, isCollapsed, colorful, folderCountModes, onSelect, onContextMenu,
}: {
  sources: FolderSource[];
  unread: boolean;
  recent: boolean;
  /** The folder on screen; null for a view, a tag or a search. */
  open: { loginId: string; mailboxId: string } | null;
  /** Nothing above them: no rule over the first one. */
  first: boolean;
  isCollapsed: boolean;
  colorful: boolean;
  folderCountModes: Record<string, FolderCountMode> | undefined;
  onSelect: (source: FolderSource, node: MailboxNode) => void;
  onContextMenu: (e: React.MouseEvent, node: MailboxNode) => void;
}) {
  const tSidebar = useTranslations("sidebar");
  const tViewer = useTranslations("email_viewer");
  const tMove = useTranslations("menuMove");
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const naming = useFolderNaming();
  const [unreadExpanded, setUnreadExpanded] = usePersistedState("sidebarUnreadFoldersExpanded", true);
  const [recentExpanded, setRecentExpanded] = usePersistedState("sidebarRecentFoldersExpanded", true);
  const recentKeys = useRecentFolders(open);
  const openKey = open ? recentFolderKey(open.loginId, open.mailboxId) : null;

  const folders: ListedFolder[] = [];
  if (unread || recent) {
    for (const source of sources) {
      const walk = (nodes: MailboxNode[]) => {
        for (const node of nodes) {
          if (!node.id.startsWith("shared-")) {
            const owner = node.isShared ? node.accountName : undefined;
            const name = localizeMailboxName(node.role, node.name, (k) => tSidebar(`mailboxes.${k}`));
            folders.push({
              key: recentFolderKey(source.loginId, node.id), source, label: owner ? `${name} · ${owner}` : undefined,
              node: { ...node, children: [], depth: 0 },
            });
          }
          if (node.role !== "trash") walk(node.children);
        }
      };
      walk(source.tree);
      walk(source.shared);
    }
  }

  // A folder read to its end stays until another one is opened, or it would go from under the pointer.
  const keptUnread = useRef<string | null>(null);
  const unreadFolders = unread
    ? folders.filter(({ key, node }) => hasUnread(node, folderCountModes) || (key === openKey && key === keptUnread.current))
    : [];
  keptUnread.current = unreadFolders.some(({ key }) => key === openKey) ? openKey : null;
  const recentFolders = recent ? folders.filter(({ key }) => recentKeys.includes(key)) : [];

  const section = (mode: "unread" | "recent", label: string, list: ListedFolder[], expanded: boolean, toggle: () => void, isFirst: boolean) => (
    <div data-folder-section={mode} role="group" aria-label={label}>
      <SidebarSectionHeader label={label} expanded={expanded} onToggle={toggle} isCollapsed={isCollapsed} first={isFirst} />
      {(expanded || isCollapsed) && list.map(({ key, node, source, label: name }, index) => {
        const renamingHere = !isCollapsed
          && naming?.request.kind === "rename"
          && naming.request.section === mode
          && naming.request.mailboxId === node.id
          && (naming.request.targetLoginId ?? activeAccountId) === source.loginId;
        return (
          <Fragment key={key}>
          {!isCollapsed && sources.length > 1 && source.account && list[index - 1]?.source !== source && (
            <div data-folder-section-account="" className="truncate px-5 pt-1.5 pb-0.5 text-xs text-muted-foreground">
              {toUnicodeEmail(accountDisplayLabel(source.account))}
            </div>
          )}
          {renamingHere ? (
            <FolderNameField naming={naming} depth={0} />
          ) : (
            <MailboxTreeItem
              node={node}
              displayAlias={name}
              selectedMailbox={key === openKey ? node.id : ""}
              expandedFolders={NO_FOLDERS}
              onMailboxSelect={() => onSelect(source, node)}
              onToggleExpand={() => {}}
              isCollapsed={isCollapsed}
              colorful={colorful}
              onContextMenu={source.isActive ? onContextMenu : undefined}
              dragAccountId={source.isActive ? null : source.loginId}
              rowLoginId={source.loginId}
              pickOnly={!source.isActive && node.isShared}
            />
          )}
          </Fragment>
        );
      })}
    </div>
  );

  return (
    <>
      {unread && section("unread", tViewer("unread"), unreadFolders, unreadExpanded, () => setUnreadExpanded((on) => !on), first)}
      {recent && section("recent", tMove("recent"), recentFolders, recentExpanded, () => setRecentExpanded((on) => !on), first && !unread)}
    </>
  );
}

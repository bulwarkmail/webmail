"use client";

import type { ReactNode } from "react";
import { FOLDERS_PLACE } from "@/components/email/mail-ask";
import { SidebarSectionHeader, isSystemFolder, SHARED_KEY_PREFIX } from "@/components/layout/sidebar/section-header";
import { toUnicodeEmail } from "@/lib/idn";
import { accountDisplayLabel } from "@/lib/account-utils";
import { Mail, User } from "@/components/icons";
import { FolderRowsSkeleton } from "@/components/boot-skeleton/mail-skeleton";
import { MailboxTreeRows } from "@/components/layout/sidebar/mailbox-tree";
import { SidebarRow } from "@/components/layout/sidebar/sidebar-row";
import { renderScheduledRow } from "./scheduled-row";
import { renderCustomFolders } from "./custom-folders";
import { renderSharedSection } from "./shared-section";
import { type AccountEntry } from "@/stores/account-store";
import { type CustomFoldersProps } from "@/components/layout/sidebar/custom-folders";
import { type ScheduledRowProps } from "@/components/layout/sidebar/scheduled-row";
import { type MailboxNode } from "@/lib/mailbox-tree";
import { type SharedSectionProps } from "@/components/layout/sidebar/shared-section";
import { type useTranslations } from "next-intl";

export interface AccountGroupProps {
  account: AccountEntry;
  collapsedCustomFolders: Set<string>;
  colorfulSidebarIcons: boolean;
  connectedAccounts: AccountEntry[];
  customFolders: CustomFoldersProps;
  expanded: boolean;
  expandedFolders: Set<string>;
  favoritesShown: boolean;
  /** Draws a row, or what is asked in its place. */
  inPlace: (at: string, row: ReactNode) => ReactNode;
  handleFoldersHeaderContextMenu: (e: React.MouseEvent<Element, MouseEvent>) => void;
  isActive: boolean;
  isCollapsed: boolean;
  isViewing: boolean;
  onAccountMailboxSelect: ((accountId: string | null, mailboxId: string) => void) | undefined;
  onLoginSharedMailboxSelect: ((loginId: string, mailboxId: string) => void) | undefined;
  openFolderSettings: () => void;
  scheduledRows: ScheduledRowProps;
  selectedKeyword: string | null;
  selectedMailbox: string;
  shared: MailboxNode[];
  sharedSection: SharedSectionProps;
  showUnified: boolean;
  t: ReturnType<typeof useTranslations<"sidebar">>;
  toggleAccountGroup: (id: string) => void;
  toggleCustomFolders: (key: string) => void;
  tree: MailboxNode[];
  treeHandlers: { onToggleExpand: (id: string) => void; onToggleTagExpand: (id: string) => void; onMailboxContextMenu: (e: React.MouseEvent<Element, MouseEvent>, node: MailboxNode) => void; };
  /** The account is a row like a folder, and all its folders are one tree under it (with the bar above the folders). */
  asRow: boolean;
}

/**
 * One login's group in the Pro sidebar: its heading, its folders with
 * Scheduled, its own folders and its Shared section.
 */
export function renderAccountGroup({
  account, collapsedCustomFolders, colorfulSidebarIcons, connectedAccounts, customFolders, expanded,
  expandedFolders, favoritesShown, inPlace, handleFoldersHeaderContextMenu, isActive, isCollapsed, isViewing,
  onAccountMailboxSelect, onLoginSharedMailboxSelect, openFolderSettings, scheduledRows, selectedKeyword,
  selectedMailbox, shared, sharedSection, showUnified, t, toggleAccountGroup, toggleCustomFolders, tree,
  treeHandlers, asRow,
}: AccountGroupProps) {
  const baseDepth = asRow ? 1 : undefined;
  // "Mark all folders as read" asks in the heading of the login it is about.
  const inHeading = (heading: ReactNode) => (isActive ? inPlace(FOLDERS_PLACE, heading) : heading);
  return (
    <div key={account.id} data-other-login={isActive ? undefined : ""} onContextMenu={isActive ? handleFoldersHeaderContextMenu : undefined}>
      {inHeading(asRow ? (
        <SidebarRow
          rowTestId="account-row"
          icon={<Mail className="w-4 h-4" />}
          label={toUnicodeEmail(accountDisplayLabel(account))}
          hasChildren
          isExpanded={expanded}
          onExpandToggle={() => toggleAccountGroup(account.id)}
          onClick={() => toggleAccountGroup(account.id)}
          isCollapsed={false}
        />
      ) : <SidebarSectionHeader
        label={toUnicodeEmail(accountDisplayLabel(account))}
        expanded={expanded}
        onToggle={() => toggleAccountGroup(account.id)}
        onSettings={isActive ? openFolderSettings : undefined}
        settingsTitle={isActive ? t('settings') : undefined}
        isCollapsed={isCollapsed}
        first={!showUnified && !favoritesShown && account.id === connectedAccounts[0]?.id}
        icon={<User className="w-3.5 h-3.5 text-muted-foreground" />}
      />)}
      {((expanded && !isCollapsed) || isCollapsed) && (
        <>
          {tree.length === 0 ? (
            // The page skeleton's folder rows, so nothing moves when the
            // folders arrive (components/boot-skeleton).
            <div data-testid="folders-loading">
              <span className="sr-only">{t("loading_mailboxes")}</span>
              {!isCollapsed && <FolderRowsSkeleton />}
            </div>
          ) : (
            <>
              <MailboxTreeRows
                nodes={tree.filter(isSystemFolder)}
                selectedMailbox={selectedKeyword || !isViewing ? "" : selectedMailbox}
                expandedFolders={expandedFolders}
                onMailboxSelect={(mailboxId) =>
                  onAccountMailboxSelect?.(isActive ? null : account.id, mailboxId)
                }
                onToggleExpand={treeHandlers.onToggleExpand}
                isCollapsed={isCollapsed}
                colorful={colorfulSidebarIcons}
                onContextMenu={isActive ? treeHandlers.onMailboxContextMenu : undefined}
                dragAccountId={isActive ? null : account.id}
                baseDepth={baseDepth}
                renderAfterNode={(node) => <>
                  {isActive && node.role === 'drafts' && renderScheduledRow(scheduledRows, `scheduled-${account.id}`, { depth: baseDepth })}
                </>}
              />
              {isActive && !tree.some((node) => node.role === 'drafts') && renderScheduledRow(scheduledRows, `scheduled-${account.id}`, { depth: baseDepth })}
              {renderCustomFolders(customFolders, account.id, tree.filter((node) => !isSystemFolder(node)), {
                sub: true,
                selected: selectedKeyword || !isViewing ? "" : selectedMailbox,
                onSelect: (mailboxId) => onAccountMailboxSelect?.(isActive ? null : account.id, mailboxId),
                active: isActive,
                dragAccountId: isActive ? null : account.id,
                baseDepth,
              })}
              {renderSharedSection(sharedSection, shared, {
                sub: true,
                expanded: !collapsedCustomFolders.has(`${SHARED_KEY_PREFIX}${account.id}`),
                onToggle: () => toggleCustomFolders(`${SHARED_KEY_PREFIX}${account.id}`),
                // Another login's shared mailbox is opened by switching to that login.
                selected: selectedKeyword || !isViewing || !isActive ? "" : selectedMailbox,
                onSelect: isActive
                  ? (mailboxId) => onAccountMailboxSelect?.(null, mailboxId)
                  : (mailboxId) => onLoginSharedMailboxSelect?.(account.id, mailboxId),
                active: isActive,
              })}
            </>
          )}
        </>
      )}
    </div>
  );
}

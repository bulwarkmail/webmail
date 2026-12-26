"use client";

import type React from "react";
import { useTranslations } from "next-intl";
import { Folder, Mail, Stack2, Star } from "@/components/icons";
import { standardRoleIcon } from "@/components/icons/mailbox-role-icon";
import { usePersistedState } from "@/hooks/use-persisted-state";
import { automaticViewId, customViewId, UNIFIED_MAILBOX_IDS, CROSS_VIEW_IDS } from "@/lib/jmap/types";
import type { UnifiedMailboxRole } from "@/lib/jmap/types";
import { unifiedRoleMailboxIds, type UnifiedAccountClient, type UnifiedMailboxCounts } from "@/lib/unified-mailbox";
import { commonFolderCountMode, type FolderCountMode } from "@/lib/folder-counts";
import { SidebarRow, getIconClass } from "@/components/layout/sidebar/sidebar-row";
import { SidebarSectionHeader } from "@/components/layout/sidebar/section-header";

const getUnifiedIcon = (role: UnifiedMailboxRole) => standardRoleIcon(role) ?? Folder;

/** "All accounts" lists its folders in the order an account's system folders come in. */
const ALL_ACCOUNTS_ORDER: UnifiedMailboxRole[] = ['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash'];

/**
 * The unified mailbox at the top of the folder list: the views across the
 * accounts the user turned on (all unread, all starred, custom views, all
 * mail), then each role across the accounts it spans. While logins are still
 * coming back the header counts them. The default layout's "All accounts"
 * shows the same rows `plain`, in place of the account's folders: in folder
 * order, with the plain folder names.
 */
export function SidebarUnifiedSection({
  testId, plain = false, label, expanded, onToggle, isCollapsed, first, progress, counts, selectedMailbox, selectedKeyword, colorful,
  folderCountModes, unifiedScope, onMailboxSelect, onUnifiedContextMenu, showCrossUnread, showCrossStarred,
  customNames = [], automaticNames = [], showCrossAll, crossUnreadCount,
}: {
  /** The wrapper's data-testid. */
  testId?: string;
  /** Folder order and plain folder names, for "All accounts". */
  plain?: boolean;
  label: string;
  expanded: boolean;
  onToggle: () => void;
  isCollapsed: boolean;
  /** The first section of the list: no rule above it. */
  first: boolean;
  /** Logins loaded of those the section spans, while they come back. */
  progress: { loaded: number; total: number } | null;
  counts: UnifiedMailboxCounts[];
  selectedMailbox: string;
  selectedKeyword: string | null;
  colorful: boolean;
  folderCountModes: Record<string, FolderCountMode> | undefined;
  unifiedScope: UnifiedAccountClient[];
  onMailboxSelect?: (mailboxId: string) => void;
  onUnifiedContextMenu: (e: React.MouseEvent, count: UnifiedMailboxCounts) => void;
  showCrossUnread: boolean;
  showCrossStarred: boolean;
  customNames?: string[];
  automaticNames?: string[];
  showCrossAll: boolean;
  crossUnreadCount: number | undefined;
}) {
  const t = useTranslations('sidebar');
  const [personalExpanded, setPersonalExpanded] = usePersistedState('sidebarUnifiedPersonalExpanded', true);
  const rows = plain
    ? [...counts].sort((a, b) => ALL_ACCOUNTS_ORDER.indexOf(a.role) - ALL_ACCOUNTS_ORDER.indexOf(b.role))
    : counts;
  return (
    <div data-testid={testId}>
      <SidebarSectionHeader
        label={label}
        expanded={expanded}
        onToggle={onToggle}
        isCollapsed={isCollapsed}
        first={first}
        status={progress && (
          <span
            className="ms-2 text-xs font-normal tabular-nums text-muted-foreground animate-pulse"
            title={t("all_accounts_loading", progress)}
            data-testid="unified-accounts-loading"
          >
            <span aria-hidden="true">{progress.loaded}/{progress.total}</span>
            <span className="sr-only">{t("all_accounts_loading", progress)}</span>
          </span>
        )}
      />
      {((expanded && !isCollapsed) || isCollapsed) && (
        <>
          {[
            { show: showCrossUnread, id: CROSS_VIEW_IDS.unread, Icon: Mail, label: t('unified_all_unread'), unread: crossUnreadCount },
            { show: showCrossStarred, id: CROSS_VIEW_IDS.starred, Icon: Star, label: t('unified_all_starred'), unread: undefined as number | undefined },
            ...customNames.map(name => ({ show: true, id: customViewId(name), Icon: Folder, label: name, unread: undefined })),
            { show: showCrossAll, id: CROSS_VIEW_IDS.all, Icon: Stack2, label: t('unified_all_mail'), unread: crossUnreadCount },
          ].map(({ show, id, Icon, label: rowLabel, unread }) => {
            if (!show) return null;
            const isSelected = !selectedKeyword && selectedMailbox === id;
            return (
              <SidebarRow
                key={id}
                icon={<Icon className={getIconClass(isSelected, false, colorful)} />}
                label={rowLabel}
                testName={id}
                testMailboxId={id}
                depth={0}
                isSelected={isSelected}
                unread={unread}
                onClick={() => onMailboxSelect?.(id)}
                isCollapsed={isCollapsed}
              />
            );
          })}
          {rows.map((count) => {
            const unifiedId = UNIFIED_MAILBOX_IDS[count.role];
            const Icon = getUnifiedIcon(count.role);
            const isSelected = !selectedKeyword && selectedMailbox === unifiedId;
            return (
              <SidebarRow
                key={unifiedId}
                icon={<Icon className={getIconClass(isSelected, false, colorful, count.role)} />}
                label={plain ? t(`mailboxes.${count.role === 'junk' ? 'spam' : count.role}`) : t(`unified_${count.role}`)}
                testRole={count.role}
                testName={`unified-${count.role}`}
                testMailboxId={unifiedId}
                depth={0}
                isSelected={isSelected}
                unread={count.unreadEmails}
                total={count.totalEmails}
                countMode={commonFolderCountMode(folderCountModes, unifiedRoleMailboxIds(unifiedScope, count.role))}
                onClick={() => onMailboxSelect?.(unifiedId)}
                onContextMenu={(e) => onUnifiedContextMenu(e, count)}
                isCollapsed={isCollapsed}
              />
            );
          })}
          {automaticNames.length > 0 && (
            <div data-testid="unified-personal-folders">
              <SidebarSectionHeader
                label={t('your_folders')}
                expanded={personalExpanded}
                onToggle={() => setPersonalExpanded(prev => !prev)}
                isCollapsed={isCollapsed}
                first={false}
              />
              {(personalExpanded || isCollapsed) && automaticNames.map(name => {
                const id = automaticViewId(name);
                const selected = !selectedKeyword && selectedMailbox === id;
                return (
                  <SidebarRow
                    key={id}
                    icon={<Folder className={getIconClass(selected, false, colorful)} />}
                    label={name}
                    testName={id}
                    testMailboxId={id}
                    depth={0}
                    isSelected={selected}
                    onClick={() => onMailboxSelect?.(id)}
                    isCollapsed={isCollapsed}
                  />
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}

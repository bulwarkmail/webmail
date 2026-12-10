"use client";

import type React from "react";
import { useTranslations } from "next-intl";
import { Folder, Mail, Stack2, Star } from "@/components/icons";
import { standardRoleIcon } from "@/components/icons/mailbox-role-icon";
import { UNIFIED_MAILBOX_IDS, CROSS_VIEW_IDS } from "@/lib/jmap/types";
import type { UnifiedMailboxRole } from "@/lib/jmap/types";
import { unifiedRoleMailboxIds, type UnifiedAccountClient, type UnifiedMailboxCounts } from "@/lib/unified-mailbox";
import { commonFolderCountMode, type FolderCountMode } from "@/lib/folder-counts";
import { SidebarRow, getIconClass } from "@/components/layout/sidebar/sidebar-row";
import { SidebarSectionHeader } from "@/components/layout/sidebar/section-header";

const getUnifiedIcon = (role: UnifiedMailboxRole) => standardRoleIcon(role) ?? Folder;

/**
 * The unified mailbox at the top of the folder list: each role across the
 * accounts it spans, then the cross-account views (all unread, all starred,
 * all mail) the user turned on. While logins are still coming back the header
 * counts them.
 */
export function SidebarUnifiedSection({
  label, expanded, onToggle, isCollapsed, first, progress, counts, selectedMailbox, selectedKeyword, colorful,
  folderCountModes, unifiedScope, onMailboxSelect, onUnifiedContextMenu, showCrossUnread, showCrossStarred,
  showCrossAll, crossUnreadCount,
}: {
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
  showCrossAll: boolean;
  crossUnreadCount: number | undefined;
}) {
  const t = useTranslations('sidebar');
  return (
    <div>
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
          {counts.map((count) => {
            const unifiedId = UNIFIED_MAILBOX_IDS[count.role];
            const Icon = getUnifiedIcon(count.role);
            const isSelected = !selectedKeyword && selectedMailbox === unifiedId;
            return (
              <SidebarRow
                key={unifiedId}
                icon={<Icon className={getIconClass(isSelected, false, colorful, count.role)} />}
                label={t(`unified_${count.role}`)}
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
          {[
            { show: showCrossUnread, id: CROSS_VIEW_IDS.unread, Icon: Mail, label: t('unified_all_unread'), unread: crossUnreadCount },
            { show: showCrossStarred, id: CROSS_VIEW_IDS.starred, Icon: Star, label: t('unified_all_starred'), unread: undefined as number | undefined },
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
        </>
      )}
    </div>
  );
}

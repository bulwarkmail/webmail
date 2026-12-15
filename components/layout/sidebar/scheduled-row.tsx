"use client";

import { scopedScheduledMailboxId, SCHEDULED_MAILBOX_ID } from "@/lib/deep-links";
import { SidebarRow, ROLE_ICON_COLOR } from "@/components/layout/sidebar/sidebar-row";
import { CalendarClock } from "@/components/icons";
import { cn } from "@/lib/cn";
import { type useTranslations } from "next-intl";

export interface ScheduledRowProps {
  isCollapsed: boolean;
  mvShell: boolean;
  /** The menu of the login's own Scheduled row: it can be a favourite (#2027). */
  onScheduledContextMenu?: (e: React.MouseEvent, favorite: boolean) => void;
  onMailboxSelect: ((mailboxId: string) => void) | undefined;
  scheduledAccountScope: string | null;
  scheduledTotal: number;
  scheduledTotalByAccount: Record<string, number> | undefined;
  selectedKeyword: string | null;
  selectedMailbox: string;
  showScheduledMailbox: boolean;
  t: ReturnType<typeof useTranslations<"sidebar">>;
}

/**
 * The Scheduled row. Without an account it is the combined view (the user's
 * own tree); with one it scopes the list to that shared account's scheduled
 * mail, which lives in the shared JMAP account rather than the primary one
 * (#874).
 */
export function renderScheduledRow(
  {
    isCollapsed, mvShell, onMailboxSelect, onScheduledContextMenu, scheduledAccountScope, scheduledTotal, scheduledTotalByAccount,
    selectedKeyword, selectedMailbox, showScheduledMailbox, t,
  }: ScheduledRowProps,
  key: string, account?: { accountId?: string; depth?: number; favorite?: boolean },
) {
  if (!showScheduledMailbox) return null;
  const accountId = account?.accountId;
  const favorite = account?.favorite === true;
  // Only the login's own Scheduled can be a favourite (#2027).
  const onContextMenu = !accountId && onScheduledContextMenu
    ? (e: React.MouseEvent) => onScheduledContextMenu(e, favorite)
    : undefined;
  const mailboxId = accountId ? scopedScheduledMailboxId(accountId) : SCHEDULED_MAILBOX_ID;
  const count = accountId
    ? (scheduledTotalByAccount?.[accountId] ?? 0)
    : scheduledTotal;
  // selectedMailbox is always the plain virtual id, so the *scope* decides
  // which of these rows is the active one.
  const isScheduledSelected = selectedMailbox === SCHEDULED_MAILBOX_ID
    && (scheduledAccountScope ?? null) === (accountId ?? null);
  return (
    <SidebarRow
      key={key}
      icon={<CalendarClock className={cn("w-4 h-4 flex-shrink-0", mvShell ? "text-foreground/80" : ROLE_ICON_COLOR.scheduled)} />}
      label={t('scheduled')}
      depth={account?.depth ?? 0}
      isSelected={!selectedKeyword && isScheduledSelected}
      total={count}
      onClick={() => onMailboxSelect?.(mailboxId)}
      isCollapsed={isCollapsed}
      onContextMenu={onContextMenu}
      testRole="scheduled"
      testName="scheduled"
      testMailboxId={favorite ? undefined : mailboxId}
      railKey={favorite ? `favorite:${mailboxId}` : undefined}
      reserveMenuSpace={!onContextMenu}
    />
  );
}

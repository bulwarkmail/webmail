"use client";

import { useCallback } from "react";
import { emailListDate } from "@/lib/email-date";
import { displayText } from "@/lib/bidi";
import { useTranslations } from "next-intl";
import { formatDate } from "@/lib/date-format";
import { cleanMailListPreview } from "@/lib/mail-list-preview";
import { Email } from "@/lib/jmap/types";
import { cn } from "@/lib/cn";
import { flagColorOf, flagStarClass } from "@/lib/flag-colors";
import { Avatar } from "@/components/ui/avatar";
import { useSenderWarning } from "@/hooks/use-sender-warning";
import { shownSender } from "@/lib/sender-name";
import { useBrandLogo } from "@/hooks/use-brand-domain";
import { Paperclip, Star, Circle, CheckSquare, Square, Reply, Forward, CalendarClock } from "@/components/icons";
import { useEmailDrag } from "@/hooks/use-email-drag";
import { useLongPress } from "@/hooks/use-long-press";
import { isModifiedClick, pickFromOpen, pickRowsOnClick } from "@/components/email/list-row-parts";
import { useEmailStore } from "@/stores/email-store";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";
import { useShallow } from "zustand/react/shallow";
import { useSettingsStore } from "@/stores/settings-store";
import { useUIStore } from "@/stores/ui-store";
import { emailKeyFor, getEmailTagIds } from "@/lib/thread-utils";
import { useKeywordFormat } from "@/hooks/use-keyword-format";
import { useEmailTagScope } from "@/hooks/use-account-tags";
import { useRowTagDisplay } from "@/hooks/use-tag-display";
import { TagBadge } from "./tag-badge";
import { ROW_TAG_GROUP_CLASS } from "./row-tag-classes";
import { PluginRowBadges } from "./plugin-row-badges";
import { useListRowShape } from "@/hooks/use-list-row-shape";
import { emailPriority } from "@/lib/message-priority";
import { CardLines, TableCells } from "./list-rows/row-parts";
import { densityShowsAvatar } from "@/lib/density";
import { rowA11yProps, rowLabel } from "./list-a11y";

interface ThreadEmailItemProps {
  email: Email;
  selected?: boolean;
  isLast?: boolean;
  onClick?: () => void;
  onDoubleClick?: () => void;
  onContextMenu?: (e: React.MouseEvent, email: Email) => void;
  onToggleStar?: (email: Email) => void;
  onMarkAsRead?: (email: Email, read: boolean) => void;
  onDelete?: (email: Email) => void;
  onToggleJunk?: (email: Email) => void;
  inJunk?: boolean;
}

export function ThreadEmailItem({
  email,
  selected,
  isLast = false,
  onClick,
  onDoubleClick,
  onContextMenu,
  onToggleStar,
  onMarkAsRead,
  onDelete,
  onToggleJunk,
  inJunk = false,
}: ThreadEmailItemProps) {
  const emailStore = useEmailStoreApi();
  const t = useTranslations('email_viewer');
  const tBatch = useTranslations('email_list.batch_actions');
  const tStatus = useTranslations('email_list');
  const isUnread = !email.keywords?.$seen;
  const isStarred = email.keywords?.$flagged;
  const isAnswered = email.keywords?.$answered;
  const isForwarded = email.keywords?.$forwarded;
  const showTagChips = useSettingsStore((state) => state.showTagChips);
  const tagScope = useEmailTagScope(email);
  const { sortTagIds } = useKeywordFormat(tagScope);
  // A message inside an expanded thread carries its own tags; the collapsed
  // header pools them, so without this they disappear on the way in.
  const tagIds = sortTagIds(getEmailTagIds(email.keywords));
  const { variant: tagVariant } = useRowTagDisplay(showTagChips && tagIds.length > 0);
  const sender = shownSender(email.from?.[0]);
  const senderWarning = useSenderWarning(email);
  const { brandDomain, brandExact } = useBrandLogo(email);
  const { selectedMailbox, selectedEmailKeys, toggleEmailSelection, selectRangeEmails } = useEmailStore(useShallow((state) => ({
    selectedMailbox: state.selectedMailbox,
    selectedEmailKeys: state.selectedEmailKeys,
    toggleEmailSelection: state.toggleEmailSelection,
    selectRangeEmails: state.selectRangeEmails,
  })));
  const density = useSettingsStore((state) => state.density);
  const isChecked = selectedEmailKeys.has(emailKeyFor(email));

  const { dragHandlers, isDragging } = useEmailDrag({
    email,
    sourceMailboxId: selectedMailbox,
  });

  const isMobile = useUIStore((state) => state.isMobile);
  const { table, cardLines } = useListRowShape();
  const tableColumns = useSettingsStore((state) => state.tableColumns);
  const desktopClicks = useSettingsStore((state) => state.desktopClicks);

  const { onTouchStart, onTouchEnd, onTouchMove, onTouchCancel, isPressed } = useLongPress(
    useCallback((pos) => {
      onContextMenu?.(
        { preventDefault: () => {}, stopPropagation: () => {}, clientX: pos.clientX, clientY: pos.clientY } as React.MouseEvent,
        email
      );
    }, [onContextMenu, email]),
    isMobile
  );
  const longPressHandlers = { onTouchStart, onTouchEnd, onTouchMove, onTouchCancel };

  const handleContextMenu = (e: React.MouseEvent) => {
    onContextMenu?.(e, email);
  };

  const handleCheckboxClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (e.shiftKey) selectRangeEmails(email, true);
    else toggleEmailSelection(email);
  };

  const handleClick = (e: React.MouseEvent) => {
    if (pickRowsOnClick(e, {
      toggle: () => { pickFromOpen(emailStore.getState); toggleEmailSelection(email); },
      range: () => { pickFromOpen(emailStore.getState); selectRangeEmails(email, true); },
    })) {
      return;
    } else if (selectedEmailKeys.size > 0 && !desktopClicks) {
      // Selection mode: the whole row is the checkbox (#1014).
      toggleEmailSelection(email);
    } else {
      if (selectedEmailKeys.size > 0) emailStore.getState().clearSelection();
      onClick?.();
    }
  };

  const senderName = sender?.name || sender?.email?.split('@')[0] || t('unknown_sender');
  const selectLabel = tBatch('select_row', { sender: senderName, subject: displayText(email.subject) || t('no_subject') });
  const preview = cleanMailListPreview(email.preview);
  const a11y = rowA11yProps({
    rowKey: emailKeyFor(email),
    label: rowLabel([
      isUnread && t('unread'),
      senderName,
      formatDate(emailListDate(email)),
      isStarred && tStatus('starred'),
      isAnswered && tStatus('replied'),
      isForwarded && tStatus('forwarded'),
      email.hasAttachment && tStatus('has_attachment'),
      // The row shows the message's text where the subject would be.
      preview,
    ]),
    selected: !!selected,
    level: 2,
    checked: isChecked,
    selectionMode: selectedEmailKeys.size > 0,
    onToggleCheck: () => toggleEmailSelection(email),
    onOpenMenu: onContextMenu ? handleContextMenu : undefined,
  });

  const rowHandlers = {
    onClick: handleClick,
    onDoubleClick: (e: React.MouseEvent) => {
      if (isModifiedClick(e)) return;
      if (!onDoubleClick || selectedEmailKeys.size > 0) return;
      e.preventDefault();
      onDoubleClick();
    },
    onContextMenu: handleContextMenu,
  };

  if (table || cardLines) {
    const facts = {
      email, level: 2 as const, last: isLast, names: senderName, subject: displayText(email.subject) || t('no_subject'),
      unread: isUnread, starred: !!isStarred, flagColor: flagColorOf(email.keywords), answered: !!isAnswered, forwarded: !!isForwarded,
      attachment: email.hasAttachment, priority: emailPriority(email), date: formatDate(emailListDate(email)), size: email.size,
      total: 1, unreadCount: isUnread ? 1 : 0, tagIds: showTagChips ? tagIds : [], tagScope,
      checked: isChecked, selectLabel, onCheck: handleCheckboxClick,
      onToggleStar: onToggleStar && (() => onToggleStar(email)),
      onMarkAsRead: onMarkAsRead && ((read: boolean) => onMarkAsRead(email, read)),
      onDelete: onDelete && (() => onDelete(email)),
      onMenu: onContextMenu ? handleContextMenu : undefined,
      onToggleJunk: onToggleJunk && (() => onToggleJunk(email)),
      inJunk,
    };
    return (
      <div
        {...dragHandlers}
        {...rowHandlers}
        {...a11y}
        data-testid="thread-email-row"
        data-unread={isUnread ? 'true' : 'false'}
        data-checked={isChecked ? "" : undefined}
        className={cn(
          "relative cursor-pointer select-none",
          selected ? "bg-selection" : isChecked ? "bg-accent/40" : "hover:bg-muted/50",
          !isLast && "border-b border-border/30",
          isDragging && "opacity-50",
        )}
      >
        {table ? <TableCells facts={facts} columns={tableColumns} /> : <CardLines facts={facts} lines={cardLines as 2 | 3} />}
      </div>
    );
  }

  return (
    <div
      {...dragHandlers}
      {...longPressHandlers}
      {...a11y}
      className={cn(
        "relative cursor-pointer select-none transition-all duration-150",
        "ps-12 pe-4",
        "border-s-2 border-l-transparent",
        selected
          ? "bg-selection border-l-primary"
          : "hover:bg-muted/50",
        isUnread && !selected && "bg-warning/10",
        !isLast && "border-b border-border/30",
        isChecked && "ring-2 ring-primary/20 bg-accent/40",
        isDragging && "opacity-50 scale-[0.98] ring-2 ring-primary/30",
        isPressed && "bg-muted scale-[0.98] ring-2 ring-primary/30"
      )}
      onClick={handleClick}
      onDoubleClick={(e) => {
        if (isModifiedClick(e)) return;
        if (!onDoubleClick || selectedEmailKeys.size > 0) return;
        e.preventDefault();
        onDoubleClick();
      }}
      onContextMenu={handleContextMenu}
      style={{ paddingBlock: 'var(--density-item-py)' }}
    >
      <div role="gridcell" className="flex items-start gap-3">
        {/* Checkbox - only visible when in selection mode */}
        {selectedEmailKeys.size > 0 && (
          <button
            onClick={handleCheckboxClick}
            role="checkbox"
            aria-checked={isChecked}
            aria-label={selectLabel}
            className={cn(
              "p-1 rounded mt-0.5 flex-shrink-0 transition-all duration-200",
              "hover:bg-muted/50 hover:scale-110",
              "active:scale-95",
              "animate-in fade-in zoom-in-95 duration-150",
              isChecked && "text-primary"
            )}
          >
            {isChecked ? (
              <CheckSquare className="w-3.5 h-3.5 animate-in zoom-in-50 duration-200" />
            ) : (
              <Square className="w-3.5 h-3.5 text-muted-foreground opacity-60 hover:opacity-100 transition-opacity" />
            )}
          </button>
        )}

        {/* Unread indicator — anchored on the first line (top padding + half a
            small avatar), not on the row's midpoint, so it stays in line with
            the checkbox and avatar when the row wraps to a second line. */}
        {isUnread && (
          <div
            className="absolute start-7 -translate-y-1/2"
            style={{ top: `calc(var(--density-item-py) + ${densityShowsAvatar(density) ? '1rem' : '0.625rem'})` }}
          >
            <Circle className="w-1.5 h-1.5 fill-unread text-unread" />
          </div>
        )}

        {/* Small Avatar */}
        {densityShowsAvatar(density) && (
          <Avatar
            name={sender?.name}
            email={sender?.email}
            size="sm"
            className="flex-shrink-0"
            senderWarning={senderWarning}
            brandDomain={brandDomain}
            brandExact={brandExact}
          />
        )}

        {/* Content */}
        <div className="flex-1 min-w-0">
          {/* Single line: Sender, indicators, preview, date */}
          <div className="flex items-center gap-2">
            <span className={cn(
              "flex-1 min-w-0 truncate text-sm max-w-[150px]",
              isUnread
                ? "font-semibold text-foreground"
                : "font-medium text-muted-foreground"
            )}>
              {sender?.name || sender?.email?.split('@')[0] || t('unknown_sender')}
            </span>

            {/* Indicators stay outside the clipped tag suffix. */}
            <div className="flex items-center gap-1 flex-shrink-0">
              {email.isScheduled && (
                <CalendarClock className="w-3 h-3 text-primary" />
              )}
              {isStarred && (
                <Star className={cn("w-3 h-3", flagStarClass(flagColorOf(email.keywords)))} />
              )}
              {isAnswered && !isForwarded && (
                <Reply className="w-3 h-3 text-muted-foreground" />
              )}
              {isForwarded && !isAnswered && (
                <Forward className="w-3 h-3 text-muted-foreground" />
              )}
              {isAnswered && isForwarded && (
                <>
                  <Reply className="w-3 h-3 text-muted-foreground" />
                  <Forward className="w-3 h-3 text-muted-foreground" />
                </>
              )}
              {email.hasAttachment && (
                <Paperclip className="w-3 h-3 text-muted-foreground" />
              )}
            </div>
            <PluginRowBadges email={email} />
            {showTagChips && tagIds.length > 0 && (
              <span className={ROW_TAG_GROUP_CLASS}>
                {tagIds.map((id) => (
                  <TagBadge key={id} tagId={id} variant={tagVariant} scope={tagScope} className="max-w-[min(12rem,100%)]" />
                ))}
              </span>
            )}

            {/* Preview snippet */}
            <span className={cn(
              "text-sm flex-1 min-w-0 truncate",
              isUnread
                ? "text-muted-foreground"
                : "text-muted-foreground"
            )}>
              {preview || t('no_preview_available')}
            </span>

            {/* Date */}
            <span className={cn(
              "text-xs flex-shrink-0 tabular-nums",
              isUnread
                ? "text-foreground font-medium"
                : "text-muted-foreground"
            )}>
              {formatDate(emailListDate(email))}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

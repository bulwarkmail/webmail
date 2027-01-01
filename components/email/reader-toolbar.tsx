"use client";

import { useEffect, type ReactNode, type RefObject } from "react";
import type { useTranslations } from "next-intl";
import type { TagScope } from "@/hooks/use-account-tags";
import type { Email, Mailbox } from "@/lib/jmap/types";
import { Button } from "@/components/ui/button";
import { ContextMenu } from "@/components/ui/context-menu";
import type { useContextMenu } from "@/hooks/use-context-menu";
import { useSettingsStore } from "@/stores/settings-store";
import { PluginActions, PluginMenuSection, type useMessageActionTarget } from "@/components/plugins/plugin-actions";
import { PluginSlot } from "@/components/plugins/plugin-slot";
import { cn } from "@/lib/cn";
import { planToHide, toolbarHideOrder } from "@/lib/toolbar-overflow";
import {
  Archive,
  ArrowLeft,
  CalendarClock,
  CalendarX,
  ExternalLink,
  FolderInput,
  Inbox,
  Mail,
  MailOpen,
  Maximize2,
  Minimize2,
  Moon,
  MoreVertical,
  Pencil,
  Printer,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sun,
  Tag,
  Trash2,
  Undo,
} from "@/components/icons";
import type { MessageActionKey, MessageActionOptions } from "./message-actions";
import { MoveFolderList, type useMoveMenu } from "./move-target-list";
import type { useChooseMoveFolder } from "./move-to-dialog";
import { pointAnchorRect } from "@/components/ui/anchored-popover";
import { ReaderMoreMenu } from "./reader-more-menu";
import { TagPicker } from "./tag-picker";
import { MvPager } from "./mv-conversation";
import type { ReaderBarActions } from "./reader-bar-actions";

/** The reader toolbar's overflow items, by priority, as entries of the message's action list. */
const TOOLBAR_PRIORITY_ACTIONS: Record<string, MessageActionKey> = {
  '1': 'reply',
  '2': 'reply_all',
  '3': 'forward',
  '4': 'archive',
  '5': 'move',
  '6': 'tag',
  '7': 'spam',
  '8': 'read',
  '9': 'print',
  '10': 'open_window',
  '11': 'extra:view_mode',
  '12': 'extra:fullscreen',
  // Team mailboxes only (lib/team-mailboxes). Assignment and Done sit in
  // the line under the subject, and in the ⋮ menu.
  '13': 'extra:team_note',
};
/** The overflow priority of each of the bar actions the toolbar shows. */
const REPLY_PRIORITIES: Partial<Record<string, string>> = { reply: '1', reply_all: '2', forward: '3', 'extra:team_note': '13' };
/**
 * The reader toolbar's buttons that stay: Reply (1), Reply all (2), Forward
 * (3), Archive (4, or what stands in its place in Spam and Trash) and Move
 * (5), with Delete, which never gives way. Only a reader too narrow for their
 * icons hides them, in this order.
 */
const REQUIRED_TOOLBAR_PRIORITIES = [5, 3, 2, 4, 1] as const;
/** Set on the toolbar while it shows icons without their labels. */
const TOOLBAR_COMPACT_ATTRIBUTE = 'data-toolbar-compact';
/** Which labels the reader toolbar has dropped: none, all but the main four, or all. */
export type ToolbarCompact = false | 'secondary' | 'all';

type Translate = ReturnType<typeof useTranslations>;
type ContextMenuState = ReturnType<typeof useContextMenu<null>>;

/** Puts back a measured answer: the labels dropped and the items hidden. */
function applyKnownAnswer(el: HTMLElement, items: HTMLElement[], known: { hidden: Set<number>; compact: ToolbarCompact }) {
  if (known.compact) el.setAttribute(TOOLBAR_COMPACT_ATTRIBUTE, known.compact);
  else el.removeAttribute(TOOLBAR_COMPACT_ATTRIBUTE);
  for (const item of items) item.style.display = known.hidden.has(Number(item.dataset.overflowPriority)) ? 'none' : '';
}

/**
 * Measures which of the toolbar's items give way, and hides them: their
 * labels first, then the optional buttons, then the labels of the main ones,
 * then those too. Reads every width in one pass.
 */
function measureToolbarOverflow(el: HTMLElement, items: HTMLElement[]): { hidden: Set<number>; compact: ToolbarCompact; contentWidth: number } {
  // Batch all initial style resets before any layout read, skipping no-op
  // writes so an untouched toolbar does not invalidate style before measuring.
  for (const item of items) {
    if (item.style.display !== '') item.style.display = '';
  }
  if (el.hasAttribute(TOOLBAR_COMPACT_ATTRIBUTE)) el.removeAttribute(TOOLBAR_COMPACT_ATTRIBUTE);
  const leftGroup = el.firstElementChild as HTMLElement;
  const rightGroup = el.lastElementChild as HTMLElement;
  // Temporarily prevent flex shrinking so we can measure natural widths
  leftGroup.style.flexShrink = '0';
  rightGroup.style.flexShrink = '0';
  el.style.overflow = 'hidden';
  // Read gap, padding, container width and scroll widths together after the setup writes.
  const elStyle = getComputedStyle(el);
  const mainGap = parseFloat(elStyle.gap) || 0;
  const padInline = (parseFloat(elStyle.paddingLeft) || 0) + (parseFloat(elStyle.paddingRight) || 0);
  const containerWidth = el.clientWidth;
  const contentWidth = Math.max(0, Math.round(containerWidth - padInline));
  const overflowNow = () => leftGroup.scrollWidth + rightGroup.scrollWidth + mainGap - (containerWidth + 1);
  let overflow = overflowNow();
  // Labels and buttons give way in this order (mail-p2-15): the labels
  // of the optional buttons; then those buttons, into the More menu; then
  // the names of Reply, Reply all, Forward, Archive, Delete and Move
  // (icons keep their tooltips); then, in a reader too narrow even for
  // their icons, the main buttons too.
  let compact: ToolbarCompact = false;
  const hidden = new Set<number>();
  const priorities = items.map((item) => Number(item.dataset.overflowPriority || 0));
  const groupIds = new Map<Element, string>([[leftGroup, 'left'], [rightGroup, 'right']]);
  const groupOf = (item: HTMLElement) => {
    const parent = item.parentElement;
    if (!parent) return '';
    if (!groupIds.has(parent)) groupIds.set(parent, String(groupIds.size));
    return groupIds.get(parent)!;
  };
  const gapOf = () => ({
    left: parseFloat(getComputedStyle(leftGroup).gap) || 0,
    right: parseFloat(getComputedStyle(rightGroup).gap) || 0,
  });
  // Measure every width in one pass and decide from the numbers (see
  // planToHide) rather than hiding items one by one and re-reading.
  // fits false: hiding all of `order` still wouldn't make it fit.
  const planHide = (order: number[]) => {
    const ordered = order.map((i) => items[i]);
    const measured = ordered.map((item) => ({ width: item.offsetWidth, group: groupOf(item) }));
    const plan = planToHide(measured, overflow, gapOf());
    return { ordered, plan };
  };
  if (overflow > 0) {
    compact = 'secondary';
    el.setAttribute(TOOLBAR_COMPACT_ATTRIBUTE, compact);
    overflow = overflowNow();
  }
  if (overflow > 0) {
    const order = toolbarHideOrder(priorities, REQUIRED_TOOLBAR_PRIORITIES);
    const optional = order.filter((i) => !(REQUIRED_TOOLBAR_PRIORITIES as readonly number[]).includes(priorities[i]));
    let { ordered, plan } = planHide(optional);
    if (!plan.fits) {
      compact = 'all';
      el.setAttribute(TOOLBAR_COMPACT_ATTRIBUTE, compact);
      overflow = overflowNow();
      ({ ordered, plan } = planHide(order));
    }
    if (overflow > 0) {
      for (const i of plan.hide) {
        ordered[i].style.display = 'none';
        hidden.add(Number(ordered[i].dataset.overflowPriority));
      }
    }
  }
  // Restore layout
  leftGroup.style.flexShrink = '';
  rightGroup.style.flexShrink = '';
  el.style.overflow = '';
  return { hidden, compact, contentWidth };
}

/**
 * Which toolbar items give way to the More menu, measured whenever the
 * toolbar or what is on it changes. The answers per look of the toolbar are
 * kept, so an open that brings back a toolbar already measured at this width
 * reads no width at all.
 */
export function useReaderToolbarOverflow({
  toolbarRef,
  appliedHiddenPrioritiesRef,
  setHiddenPriorities,
  measuredToolbarRef,
  toolbarWidthRef,
  toolbarPosition,
  liftToolbar,
  email,
  showToolbarLabels,
  isLoading,
  canMoveAnywhere,
  accountTags,
  currentColor,
  isInJunkFolder,
  isFocusedMailLayout,
  place,
  onBack,
  onMarkAsSpam,
  onUndoSpam,
}: {
  toolbarRef: RefObject<HTMLDivElement | null>;
  /** What the measurement last applied: an unchanged result schedules no render. */
  appliedHiddenPrioritiesRef: RefObject<Set<number>>;
  setHiddenPriorities: (hidden: Set<number>) => void;
  /** The answers so far, by what the toolbar looked like. */
  measuredToolbarRef: RefObject<Map<string, { hidden: Set<number>; compact: ToolbarCompact }>>;
  /** The width the toolbar last had. */
  toolbarWidthRef: RefObject<number | undefined>;
  toolbarPosition: string;
  liftToolbar: boolean;
  email: Email | null;
  showToolbarLabels: boolean;
  isLoading: boolean;
  canMoveAnywhere: boolean;
  accountTags: readonly unknown[];
  currentColor: string | null;
  isInJunkFolder: boolean;
  isFocusedMailLayout: boolean;
  /** Where in the message's header the buttons are: changes when they are drawn anew. */
  place?: string;
  onBack?: () => void;
  onMarkAsSpam?: () => void;
  onUndoSpam?: () => void;
}) {
  // The labels' width goes with it, the toolbar's own doesn't.
  const fontSize = useSettingsStore((s) => s.fontSize);
  // Dynamically detect which toolbar items overflow and should move to the More menu
  useEffect(() => {
    const el = toolbarRef.current;
    if (!el) return;

    let rafId: number | null = null;

    const applyHidden = (hidden: Set<number>) => {
      const applied = appliedHiddenPrioritiesRef.current;
      if (applied.size === hidden.size && [...hidden].every(p => applied.has(p))) return;
      appliedHiddenPrioritiesRef.current = hidden;
      setHiddenPriorities(hidden);
    };

    // Everything the decision depends on that can be read without a layout. The buttons that
    // never give way take their room too: a plugin's panel button comes some time after the others.
    const layoutKey = (items: HTMLElement[]) => [
      toolbarWidthRef.current, toolbarPosition, showToolbarLabels, isFocusedMailLayout, fontSize,
      Array.from(el.querySelectorAll('button')).filter((button) => !button.closest('[data-overflow-item]')).length,
      ...items.map((item) => `${item.dataset.overflowPriority}:${item.className}:${item.textContent}`),
    ].join('|');

    const calculate = () => {
      rafId = null;
      const items = Array.from(el.querySelectorAll<HTMLElement>('[data-overflow-item]'));
      if (items.length === 0) {
        applyHidden(new Set());
        return;
      }
      // Opening another message usually leaves the toolbar as it was. Then
      // the last answer still holds: apply it without reading any width,
      // which would force a layout on every open.
      const key = layoutKey(items);
      const known = toolbarWidthRef.current !== undefined ? measuredToolbarRef.current.get(key) : undefined;
      if (known) {
        applyKnownAnswer(el, items, known);
        applyHidden(known.hidden);
        return;
      }
      const { hidden, compact, contentWidth } = measureToolbarOverflow(el, items);
      if (toolbarWidthRef.current === undefined && contentWidth > 0) toolbarWidthRef.current = contentWidth;
      const cacheKey = layoutKey(items);
      const answers = measuredToolbarRef.current;
      if (answers.size >= 8) answers.delete(answers.keys().next().value!);
      answers.set(cacheKey, { hidden, compact });
      applyHidden(hidden);
    };

    const scheduleCalculate = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(calculate);
    };

    // Recalculate on container resize. An observer reports once as soon as it
    // starts observing; that first report is the size the synchronous
    // calculation below has just measured, so it is not worth a second pass.
    // Any other size invalidates the last measurement.
    let sawInitialReport = false;
    const resizeObserver = new ResizeObserver((entries) => {
      const width = entries[entries.length - 1]?.contentRect.width;
      const rounded = width !== undefined ? Math.round(width) : undefined;
      const known = toolbarWidthRef.current;
      toolbarWidthRef.current = rounded;
      if (!sawInitialReport) {
        sawInitialReport = true;
        if (rounded !== undefined && known !== undefined && Math.abs(rounded - known) <= 1) return;
      }
      measuredToolbarRef.current.clear();
      scheduleCalculate();
    });
    resizeObserver.observe(el);

    // A plugin's frame in the row gets its width some time after it mounts
    // and changes it when it likes, without a change to the row's children.
    // Only a frame that is shown counts: the toolbar hiding it into More
    // takes its size to 0, and measuring again showed it, and so on, a few
    // hundred times over twenty messages.
    const slotObserver = new ResizeObserver((entries) => {
      if (entries.every((entry) => (entry.target as HTMLElement).closest<HTMLElement>('[data-overflow-item]')?.style.display === 'none')) return;
      measuredToolbarRef.current.clear();
      scheduleCalculate();
    });
    const observeSlots = () => {
      el.querySelectorAll('[data-plugin-slot="toolbar-actions"]').forEach((slot) => slotObserver.observe(slot));
    };
    observeSlots();

    // Recalculate when children change (conditional items, label visibility)
    const mutationObserver = new MutationObserver(() => {
      observeSlots();
      scheduleCalculate();
    });
    mutationObserver.observe(el, { childList: true, subtree: true });

    // Initial synchronous calculation to avoid flash
    calculate();

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      slotObserver.disconnect();
      mutationObserver.disconnect();
    };
  }, [
    toolbarPosition,
    liftToolbar,
    email?.id,
    showToolbarLabels,
    fontSize,
    isLoading,
    canMoveAnywhere,
    accountTags.length,
    currentColor,
    isInJunkFolder,
    isFocusedMailLayout,
    place,
    onBack,
    onMarkAsSpam,
    onUndoSpam,
    toolbarRef,
    appliedHiddenPrioritiesRef,
    setHiddenPriorities,
    measuredToolbarRef,
    toolbarWidthRef,
  ]);
}

/**
 * What the toolbar shows right now: the ⋮ menu and the phone panel leave
 * those out. Delete and Edit draft are always on the toolbar; on a phone
 * the bottom bar has the replies.
 */
function toolbarShownActions(toolbar: HTMLElement | null, { toolbarPosition, mvViewer, isMobile, mvMobileViewer }: {
  toolbarPosition: string;
  mvViewer: boolean;
  isMobile: boolean;
  mvMobileViewer: boolean;
}): ReadonlySet<MessageActionKey> {
  const shown = new Set<MessageActionKey>(['delete', 'edit_draft']);
  // The star sits by the subject, or on the sender's line in Mountain View.
  if (toolbarPosition !== 'below-subject' || mvViewer) shown.add('star');
  toolbar?.querySelectorAll<HTMLElement>('[data-overflow-item]').forEach((item) => {
    // A button standing in for another (Not spam in Archive's place) says which entry it is.
    const key = item.dataset.overflowAction !== undefined
      ? item.dataset.overflowAction as MessageActionKey
      : TOOLBAR_PRIORITY_ACTIONS[item.dataset.overflowPriority ?? ''];
    if (key && item.getClientRects().length > 0) shown.add(key);
  });
  if (isMobile && !mvMobileViewer) {
    shown.add('reply');
    shown.add('reply_all');
    shown.add('forward');
  }
  return shown;
}

/** The plugin buttons that gave way on the toolbar: the ⋮ menu offers them. */
function toolbarHiddenPluginActions(toolbar: HTMLElement | null): ReadonlySet<string> {
  const hidden = new Set<string>();
  toolbar?.querySelectorAll<HTMLElement>('[data-plugin-action-key]').forEach((item) => {
    if (item.getClientRects().length === 0) hidden.add(item.dataset.pluginActionKey!);
  });
  return hidden;
}

export interface ReaderToolbarProps {
  t: Translate;
  tActions: Translate;
  tP3: Translate;
  tWindows: Translate;
  tSidebar: Translate;
  email: Email;
  /** Reply, Reply all, Forward, Note, Edit draft and paging, shared with the phone's bottom bar. */
  barActions: ReaderBarActions;
  withShortcut: (label: string, action: MessageActionKey) => string;
  toolbarRef: RefObject<HTMLDivElement | null>;
  toolbarPosition: string;
  liftToolbar: boolean;
  showToolbarLabels: boolean;
  interfaceLayout: string;
  isMobile: boolean;
  isFocusedMailLayout: boolean;
  mvViewer: boolean;
  mvMobileViewer: boolean;
  mvPosition?: { index: number; total: number };
  onBack?: () => void;
  onNavigatePrev?: () => void;
  onNavigateNext?: () => void;
  /** No list beside the message (its own tab): the bar has the buttons to the one before and after. */
  listSteps?: boolean;
  isScheduled: boolean;
  canCancelScheduled: boolean;
  isDraft: boolean;
  savedFile: boolean;
  isUnread: boolean;
  isInJunkFolder: boolean;
  isInTrashFolder: boolean;
  isFullscreen: boolean;
  currentMailboxRole?: string;
  rescheduleScheduled: (delayedUntil: string) => Promise<void>;
  setRescheduleOpen: (open: boolean) => void;
  onCancelScheduledForEdit?: () => void;
  onCancelScheduledSend?: () => void;
  readerActionContext: { emailId: string | undefined };
  readerActionTarget: ReturnType<typeof useMessageActionTarget>;
  onUndoSpam?: () => void;
  onMarkAsSpam?: () => void;
  spamApplicable: boolean;
  restoreTarget: Mailbox | undefined;
  archiveInbox: Mailbox | undefined;
  archiveActionEnabled: boolean;
  onArchive?: () => void;
  onDelete?: () => void;
  deleteIsPermanent: boolean;
  onMoveToMailbox?: (mailboxId: string) => void;
  moveUnavailableHint?: string;
  canMoveAnywhere: boolean;
  moveMenu: ContextMenuState;
  moveMenuOpen: boolean;
  closeMoveMenu: () => void;
  moveModel: ReturnType<typeof useMoveMenu>;
  chooseMoveFolder: ReturnType<typeof useChooseMoveFolder>;
  moveEmails: Email[];
  mailboxes: Mailbox[];
  selectedMailbox: string;
  moveHeading?: string;
  tagMenu: ContextMenuState;
  tagMenuOpen: boolean;
  closeTagMenu: () => void;
  currentTagIds: string[];
  tagScope: TagScope | null;
  onSetTag?: (emailId: string, tagId: string | null) => void;
  onMarkAsRead?: (emailId: string, read: boolean) => void;
  devices: { noPrint: boolean };
  handlePrint: () => void;
  effectiveEmailContent: { isHtml: boolean };
  isDark: boolean;
  toggleViewMode: () => void;
  onOpenInWindow?: () => void;
  onToggleFullscreen?: () => void;
  moreMenuRef: RefObject<HTMLDivElement | null>;
  moreButtonRef: RefObject<HTMLButtonElement | null>;
  moreMenuOpen: boolean;
  moreMenuId: string;
  setMoreMenuOpen: (open: boolean) => void;
  setMoreMenuSlideEnabled: (enabled: boolean) => void;
  setMoreMenuSub: (sub: null) => void;
  readerMenu: ContextMenuState;
  closeReaderMenu: () => void;
  readerActionOptions: MessageActionOptions;
  readerMenuPluginKeys: ReadonlySet<string>;
  setReaderMenuOmit: (omit: ReadonlySet<MessageActionKey>) => void;
  setReaderMenuPluginKeys: (keys: ReadonlySet<string>) => void;
  /** The plugin side panel's button, at the end of the row. */
  panelToggle: ReactNode;
}

/**
 * The reader toolbar's items, for the toolbar at the top and the one under
 * the subject: answering on the left, organizing on the right, then ⋮ with
 * the rest. A function rather than a component: the reader draws it on every
 * render, and a component of its own would be one more render each time.
 */
export function renderReaderToolbarItems(p: ReaderToolbarProps, showBackButton: boolean) {
  const {
    t, tActions, tP3, tWindows, tSidebar, email, barActions, withShortcut, toolbarRef, toolbarPosition, showToolbarLabels,
    interfaceLayout, isMobile, isFocusedMailLayout, mvViewer, mvMobileViewer, listSteps, onBack, isScheduled, canCancelScheduled,
    isDraft, savedFile, isUnread, isInJunkFolder, isInTrashFolder, isFullscreen, currentMailboxRole, rescheduleScheduled,
    setRescheduleOpen, onCancelScheduledForEdit, onCancelScheduledSend, readerActionContext, readerActionTarget,
    onUndoSpam, onMarkAsSpam, spamApplicable, restoreTarget, archiveInbox, archiveActionEnabled, onArchive, onDelete,
    deleteIsPermanent, onMoveToMailbox, moveUnavailableHint, canMoveAnywhere, moveMenu, moveMenuOpen, closeMoveMenu,
    moveModel, chooseMoveFolder, moveEmails, mailboxes, selectedMailbox, moveHeading, tagMenu, tagMenuOpen, closeTagMenu,
    currentTagIds, tagScope, onSetTag, onMarkAsRead, devices, handlePrint, effectiveEmailContent, isDark,
    toggleViewMode, onOpenInWindow, onToggleFullscreen, moreMenuRef, moreButtonRef,
    moreMenuOpen, moreMenuId, setMoreMenuOpen, setMoreMenuSlideEnabled, setMoreMenuSub, readerMenu, closeReaderMenu,
    readerActionOptions, readerMenuPluginKeys, setReaderMenuOmit, setReaderMenuPluginKeys, panelToggle,
  } = p;
  const shownActions = () => toolbarShownActions(toolbarRef.current, { toolbarPosition, mvViewer, isMobile, mvMobileViewer });
  const hiddenPluginActions = () => toolbarHiddenPluginActions(toolbarRef.current);
  // Inside the message's header: the main actions only, the rest under ⋮.
  const header = toolbarPosition === 'header';
  // What a theme's styles know a button by there.
  const hook = (action: string) => (header ? { 'data-reader-action': action } : {});
  const spamButton = spamApplicable && !savedFile && !isInJunkFolder && onMarkAsSpam && (
    <Button
      {...hook('spam')}
      variant="ghost"
      size="sm"
      onClick={onMarkAsSpam}
      data-overflow-item
      data-overflow-priority="7"
      className={cn(
        "flex-col items-center gap-0.5 h-auto py-1.5 px-2 sm:flex-row sm:h-8 sm:gap-1.5 sm:py-0",
        mvViewer ? "order-2" : "hover:bg-red-50 dark:hover:bg-red-950/30"
      )}
      title={t('spam.button_title')}
    >
      <ShieldAlert className={cn("h-4 w-4", !mvViewer && "text-red-600 dark:text-red-400")} />
      {showToolbarLabels && <span data-toolbar-label="" className="text-3xs leading-tight sm:hidden sm:text-sm sm:whitespace-nowrap sm:@[30rem]/reader-toolbar:inline">{header ? tSidebar('mailboxes.spam') : t('spam.button_title')}</span>}
    </Button>
  );
  const steps = ((showBackButton && mvMobileViewer) || (listSteps && (barActions.previous.run || barActions.next.run))) && (
    <>
      {[barActions.previous, barActions.next].map(({ key, icon: Icon, title, run }) => (
        <Button
          key={key}
          {...hook(key)}
          variant="ghost"
          size="icon"
          onClick={run}
          disabled={!run}
          className="h-9 w-9 flex-shrink-0"
          aria-label={title}
          title={title}
        >
          <Icon className="w-5 h-5" />
        </Button>
      ))}
    </>
  );
  return (
    <>
      {/* Left: Reply actions */}
      <div data-toolbar-group="reply" className="flex items-center gap-0 sm:gap-0.5">
        {showBackButton && (isMobile || isFocusedMailLayout) && onBack && (
          <Button
            variant="ghost"
            size="icon"
            onClick={onBack}
            className="h-9 w-9 flex-shrink-0 -ms-1"
            aria-label={t('back_to_list')}
          >
            <ArrowLeft className="w-5 h-5" />
          </Button>
        )}
        {((showBackButton && mvMobileViewer) || !header) && steps}
        {isScheduled && canCancelScheduled && (
          <>
            <Button
              variant="default"
              data-filled=""
              size="sm"
              onClick={() => void rescheduleScheduled(new Date(Date.now() + 1000).toISOString())}
              className="sm:flex sm:flex-row sm:h-8 sm:gap-1.5 sm:py-0"
              title={t('send_now')}
            >
              <Send className="w-4 h-4" />
              {showToolbarLabels && <span className="hidden sm:inline text-sm whitespace-nowrap">{t('send_now')}</span>}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setRescheduleOpen(true);
              }}
              className="hidden sm:flex sm:h-8 sm:gap-1.5 sm:px-2 sm:py-0"
              title={t('reschedule_send')}
            >
              <CalendarClock className="w-4 h-4" />
              {showToolbarLabels && <span data-toolbar-label="" className="hidden @[52rem]/reader-toolbar:inline text-sm whitespace-nowrap">{t('reschedule_send')}</span>}
            </Button>
            <Button variant="ghost" size="sm" onClick={onCancelScheduledForEdit} className="hidden sm:flex sm:h-8 sm:gap-1.5 sm:px-2 sm:py-0" title={email.isSmimeScheduled ? t('cancel_and_compose_again') : t('cancel_and_edit')}>
              <Pencil className="w-4 h-4" />
              {showToolbarLabels && <span data-toolbar-label="" className="hidden @[52rem]/reader-toolbar:inline text-sm whitespace-nowrap">{email.isSmimeScheduled ? t('cancel_and_compose_again') : t('cancel_and_edit')}</span>}
            </Button>
            {onCancelScheduledSend && !email.isSmimeScheduled && (
              <Button variant="ghost" size="sm" onClick={onCancelScheduledSend} className="hidden sm:flex sm:h-8 sm:gap-1.5 sm:px-2 sm:py-0" title={t('cancel_scheduled_send')} data-testid="cancel-scheduled-send">
                <CalendarX className="w-4 h-4" />
                {showToolbarLabels && <span data-toolbar-label="" className="hidden @[52rem]/reader-toolbar:inline text-sm whitespace-nowrap">{t('cancel_scheduled_send')}</span>}
              </Button>
            )}
          </>
        )}
        {!isScheduled && isDraft && barActions.editDraft && (
          <Button
            variant="default"
            data-filled=""
            size="sm"
            onClick={barActions.editDraft.run}
            {...hook('edit_draft')}
            data-testid="edit-draft"
            className="sm:flex sm:flex-row sm:h-8 sm:gap-1.5 sm:py-0"
            title={barActions.editDraft.title}
          >
            <barActions.editDraft.icon className="w-4 h-4" />
            <span className="text-sm">{barActions.editDraft.label}</span>
          </Button>
        )}
        {!isScheduled && !isDraft && !mvViewer && barActions.replies.map(({ key, icon: Icon, label, title, run }) => (
          <Button
            key={key}
            {...hook(key.replace('extra:', ''))}
            variant="ghost"
            size="sm"
            onClick={run}
            data-overflow-item
            data-overflow-priority={REPLY_PRIORITIES[key]}
            className="hidden sm:flex sm:flex-row sm:h-8 sm:gap-1.5 sm:px-2 sm:py-0"
            title={title}
            {...(key === 'extra:team_note' ? { 'data-team-note-toolbar': '' } : {})}
          >
            <Icon className="w-4 h-4" />
            {showToolbarLabels && <span data-toolbar-label="primary" className="hidden @[30rem]/reader-toolbar:inline text-sm whitespace-nowrap">{label}</span>}
          </Button>
        ))}
        {/* A plugin's frame here (deprecated; reader-actions replaces it):
            at most 15rem, and it gives way after the plugin buttons and
            before any of the toolbar's own. */}
        <div data-overflow-item data-overflow-priority="99" className="flex min-w-0 max-w-60 items-center overflow-hidden">
          <PluginSlot name="toolbar-actions" className="flex-shrink-0 flex-nowrap" />
        </div>
        {/* Phones get these in the More panel. */}
        {!header && !isMobile && email && (
          <PluginActions
            surface="reader-actions"
            context={readerActionContext}
            target={readerActionTarget}
            mailboxRole={currentMailboxRole ?? null}
            compact={!showToolbarLabels}
            overflowItems
          />
        )}
      </div>

      {/* Right: Organize actions - order: archive, delete, move, tag, spam, read state, print, view source */}
      {!isScheduled && (
      <div data-toolbar-group="organize" className="flex items-center gap-0 sm:gap-0.5">
        {/* Archive. In Spam "Not spam" takes its place, in Trash "Restore". */}
        {isInJunkFolder && onUndoSpam && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onUndoSpam}
            {...hook('spam')}
            data-overflow-item
            data-overflow-priority="4"
            data-overflow-action="spam"
            data-testid="reader-not-spam"
            className={cn("flex-col items-center gap-0.5 h-auto py-1.5 px-2 sm:flex-row sm:h-8 sm:gap-1.5 sm:py-0", mvViewer ? "order-1" : "hover:bg-emerald-50 dark:hover:bg-emerald-950/30")}
            title={t('spam.not_spam_title')}
          >
            <ShieldCheck className={cn("h-4 w-4", !mvViewer && "text-emerald-600 dark:text-emerald-400")} />
            {showToolbarLabels && <span data-toolbar-label="primary" className="text-3xs leading-tight sm:hidden sm:text-sm sm:whitespace-nowrap sm:@[30rem]/reader-toolbar:inline">{t('spam.not_spam_title')}</span>}
          </Button>
        )}
        {isInTrashFolder && restoreTarget && onMoveToMailbox && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onMoveToMailbox(restoreTarget.id)}
            {...hook('restore')}
            data-overflow-item
            data-overflow-priority="4"
            data-overflow-action=""
            data-testid="reader-restore"
            className={cn("flex-col items-center gap-0.5 h-auto py-1.5 px-2 sm:flex-row sm:h-8 sm:gap-1.5 sm:py-0", mvViewer && "order-1")}
            title={tActions('restore')}
            aria-label={tActions('restore')}
          >
            <Undo className="w-4 h-4" />
            {showToolbarLabels && <span data-toolbar-label="primary" className="text-3xs leading-tight sm:hidden sm:text-sm sm:whitespace-nowrap sm:@[30rem]/reader-toolbar:inline">{tActions('restore')}</span>}
          </Button>
        )}
        {!savedFile && archiveInbox && onMoveToMailbox && !isInJunkFolder && !isInTrashFolder && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onMoveToMailbox(archiveInbox.id)}
            {...hook('archive')}
            data-overflow-item
            data-overflow-priority="4"
            data-testid="reader-move-to-inbox"
            className={cn("flex-col items-center gap-0.5 h-auto py-1.5 px-2 sm:flex-row sm:h-8 sm:gap-1.5 sm:py-0", mvViewer && "order-1")}
            title={withShortcut(tP3('move_to_inbox'), 'archive')}
          >
            <Inbox className="w-4 h-4" />
            {showToolbarLabels && <span data-toolbar-label="primary" className="text-3xs leading-tight sm:hidden sm:text-sm sm:whitespace-nowrap sm:@[30rem]/reader-toolbar:inline">{tP3('move_to_inbox')}</span>}
          </Button>
        )}
        {archiveActionEnabled && !savedFile && !archiveInbox && !isInJunkFolder && !isInTrashFolder && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onArchive}
            {...hook('archive')}
            data-overflow-item
            data-overflow-priority="4"
            className={cn("flex-col items-center gap-0.5 h-auto py-1.5 px-2 sm:flex-row sm:h-8 sm:gap-1.5 sm:py-0", mvViewer && "order-1")}
            title={withShortcut(t('archive'), 'archive')}
          >
            <Archive className="w-4 h-4" />
            {showToolbarLabels && <span data-toolbar-label="primary" className="text-3xs leading-tight sm:hidden sm:text-sm sm:whitespace-nowrap sm:@[30rem]/reader-toolbar:inline">{t('archive')}</span>}
          </Button>
        )}
        {header && spamButton}
        {/* Delete */}
        {!savedFile && (<Button
          variant="ghost"
          size="sm"
          onClick={onDelete}
          {...hook('delete')}
          className={cn("flex-col items-center gap-0.5 h-auto py-1.5 px-2 sm:flex-row sm:h-8 sm:gap-1.5 sm:py-0", mvViewer && "order-3")}
          title={deleteIsPermanent ? tActions('delete_forever') : withShortcut(t('delete'), 'delete')}
          data-testid="reader-delete"
        >
          <Trash2 className="w-4 h-4" />
          {showToolbarLabels && <span data-toolbar-label="primary" className="text-3xs leading-tight sm:hidden sm:text-sm sm:whitespace-nowrap sm:@[30rem]/reader-toolbar:inline">{deleteIsPermanent ? tActions('delete_forever') : t('delete')}</span>}
        </Button>)}
        {/* Move to folder */}
        {!header && canMoveAnywhere && onMoveToMailbox && (
          <div data-overflow-item data-overflow-priority="5" className={cn("relative", mvViewer && "order-6")}>
            <Button
              variant="ghost"
              size="sm"
              onClick={(e) => {
                if (moveMenuOpen) closeMoveMenu();
                else { setMoreMenuOpen(false); moveMenu.openContextMenuFrom(e.currentTarget, null, 'end'); }
              }}
              className="flex-col items-center gap-0.5 h-auto py-1.5 px-2 sm:flex-row sm:h-8 sm:gap-1.5 sm:py-0"
              title={t('move_to')}
              aria-label={t('move_to')}
              aria-haspopup="menu"
              aria-expanded={moveMenuOpen}
              data-reader-move=""
            >
              <FolderInput className="w-4 h-4" />
              {showToolbarLabels && <span data-toolbar-label="primary" className="text-3xs leading-tight sm:hidden sm:text-sm sm:whitespace-nowrap sm:@[30rem]/reader-toolbar:inline">{t('move')}</span>}
            </Button>
            <ContextMenu ref={moveMenu.menuRef} isOpen={moveMenuOpen} position={moveMenu.contextMenu.position} onClose={closeMoveMenu} label={t('move_to')}>
              <div className="w-64 max-w-full" data-reader-move-menu="">
                <MoveFolderList
                  model={moveModel}
                  onPick={(mailboxId) => { onMoveToMailbox(mailboxId); closeMoveMenu(); }}
                  onChooseFolder={chooseMoveFolder ? () => { const anchorRect = pointAnchorRect(moveMenu.contextMenu.position.x, moveMenu.contextMenu.position.y); closeMoveMenu(); chooseMoveFolder({ emails: moveEmails, onMove: onMoveToMailbox, mailboxes, selectedMailbox, heading: moveHeading, anchorRect }); } : undefined}
                />
              </div>
            </ContextMenu>
          </div>
        )}
        {/* Move, unavailable: the host says why (moveUnavailableHint) */}
        {!header && !onMoveToMailbox && moveUnavailableHint && (
          <div data-overflow-item data-overflow-priority="5" className={cn("relative", mvViewer && "order-6")}>
            <Button
              variant="ghost"
              size="sm"
              disabled
              className="flex-col items-center gap-0.5 h-auto py-1.5 px-2 sm:flex-row sm:h-8 sm:gap-1.5 sm:py-0"
              title={moveUnavailableHint}
              aria-label={`${t('move_to')}. ${moveUnavailableHint}`}
              data-testid="reader-move-unavailable"
            >
              <FolderInput className="w-4 h-4" />
              {showToolbarLabels && <span data-toolbar-label="primary" className="text-3xs leading-tight sm:hidden sm:text-sm sm:whitespace-nowrap sm:@[30rem]/reader-toolbar:inline">{t('move')}</span>}
            </Button>
          </div>
        )}
        {/* Tag Picker - hidden on mobile, overflows to More menu */}
        {!header && !savedFile && (<div data-overflow-item data-overflow-priority="6" className={cn("hidden sm:flex items-center", mvViewer && "order-7")}>
        {!mvViewer && <div className="w-px h-5 bg-border mx-0.5" />}
        <div className="relative">
          <Button
            variant="ghost"
            size="sm"
            onClick={(e) => {
              if (tagMenuOpen) closeTagMenu();
              else { setMoreMenuOpen(false); tagMenu.openContextMenuFrom(e.currentTarget, null, 'end'); }
            }}
            className="h-8 gap-1.5 px-2"
            title={t('set_tag')}
            aria-label={t('set_tag')}
            aria-haspopup="menu"
            aria-expanded={tagMenuOpen}
          >
            <Tag className="w-4 h-4" />
            {showToolbarLabels && <span data-toolbar-label="" className="text-3xs leading-tight sm:hidden sm:text-sm sm:whitespace-nowrap sm:@[30rem]/reader-toolbar:inline">{t('tag')}</span>}
          </Button>
          <ContextMenu ref={tagMenu.menuRef} isOpen={tagMenuOpen} position={tagMenu.contextMenu.position} onClose={closeTagMenu} label={t('tag')}>
            <div className="w-56">
              <TagPicker
                selectedIds={currentTagIds}
                scope={tagScope}
                onToggle={(tagId) => { if (email) onSetTag?.(email.id, tagId); }}
              />
            </div>
          </ContextMenu>
        </div>
        </div>)}

        {!header && spamButton}

        {/* Toggle read state.
            Both "Read" and "Unread" labels are rendered stacked in one grid cell
            (the inactive one invisible) so the button keeps a fixed width when the
            email is auto-marked as read on open. Otherwise the width change re-runs
            the overflow calculation and the toolbar buttons jump around (#864). */}
        {/* Mountain View groups the actions as Gmail does, with a rule between groups. */}
        {mvViewer && <div className="order-4 w-px h-5 bg-border mx-1" aria-hidden />}
        {!header && !savedFile && (<Button
          variant="ghost"
          size="sm"
          onClick={() => onMarkAsRead?.(email.id, isUnread)}
          data-overflow-item
          data-overflow-priority="8"
          className={cn("flex-col items-center gap-0.5 h-auto py-1.5 px-2 sm:flex-row sm:h-8 sm:gap-1.5 sm:py-0", mvViewer && "order-5")}
          title={isUnread ? t('mark_read') : t('mark_unread')}
        >
          {isUnread ? <MailOpen className="w-4 h-4" /> : <Mail className="w-4 h-4" />}
          {showToolbarLabels && (
            <span data-toolbar-label="" className="grid text-center text-3xs leading-tight sm:text-sm sm:whitespace-nowrap">
              <span className={cn("col-start-1 row-start-1", !isUnread && "invisible")} aria-hidden={!isUnread}>{t('read')}</span>
              <span className={cn("col-start-1 row-start-1", isUnread && "invisible")} aria-hidden={isUnread}>{t('unread')}</span>
            </span>
          )}
        </Button>)}

        {/* Print - hidden on mobile, overflows to More menu. Mountain View
            has it on the subject line. */}
        {!header && !mvViewer && !devices.noPrint && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => handlePrint()}
          data-overflow-item
          data-overflow-priority="9"
          className="hidden sm:inline-flex h-8 gap-1.5 px-2"
          title={t('print')}
        >
          <Printer className="w-4 h-4" />
          {showToolbarLabels && <span data-toolbar-label="" className="hidden sm:inline text-sm whitespace-nowrap">{t('print')}</span>}
        </Button>
        )}

        {/* Dark/light mode toggle for HTML emails. Always mounted: `isHtml`
            flips from false to true once the body arrives, and mounting the
            button then changes the toolbar width and re-runs the overflow
            calculation, so the other buttons jump. Disable it instead. (#964) */}
        {!header && (
        <Button
          variant="ghost"
          size="sm"
          onClick={toggleViewMode}
          data-overflow-item
          data-overflow-priority="11"
          className={cn("hidden sm:inline-flex h-8 gap-1.5 px-2", mvViewer && "order-8")}
          title={isDark ? t('view_in_light_mode') : t('view_in_dark_mode')}
          disabled={!effectiveEmailContent.isHtml}
          aria-disabled={!effectiveEmailContent.isHtml}
        >
          {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </Button>
        )}

        {!header && onOpenInWindow && !mvViewer && (
        <Button
          variant="ghost"
          size="sm"
          onClick={onOpenInWindow}
          data-overflow-item
          data-overflow-priority="10"
          className="hidden sm:inline-flex h-8 gap-1.5 px-2"
          title={tWindows('open_in_window')}
          aria-label={tWindows('open_in_window')}
          data-testid="viewer-open-in-window"
        >
          <ExternalLink className="w-4 h-4" />
        </Button>
        )}

        {/* Fullscreen toggle - hidden on mobile (already fullscreen there).
            The first to give way to the More menu, but never in fullscreen:
            there this button is the way back out, so it must stay visible. */}
        {onToggleFullscreen && !mvViewer && (!header || isFullscreen) && (
        <Button
          variant="ghost"
          size="sm"
          key={isFullscreen ? 'exit' : 'enter'}
          onClick={onToggleFullscreen}
          {...(isFullscreen ? {} : { 'data-overflow-item': '', 'data-overflow-priority': '12' })}
          className="hidden sm:inline-flex h-8 gap-1.5 px-2"
          title={isFullscreen ? t('exit_fullscreen') : t('fullscreen')}
          aria-label={isFullscreen ? t('exit_fullscreen') : t('fullscreen')}
        >
          {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
        </Button>
        )}

        {/* More: the message's action list (R6). On a desktop the ContextMenu,
            on a phone the More panel. */}
        <div ref={moreMenuRef} className={cn("relative", mvViewer && "order-9")}>
          <Button
            ref={moreButtonRef}
            {...hook('more')}
            variant="ghost"
            size="sm"
            className={header && showToolbarLabels ? "h-8 gap-1.5 px-2" : "flex-col items-center gap-0.5 h-auto py-1.5 px-2 sm:flex-row sm:h-8 sm:w-8 sm:gap-0 sm:py-0 sm:px-0"}
            title={t('more_actions')}
            aria-label={t('more_actions')}
            aria-haspopup="menu"
            aria-expanded={isMobile ? moreMenuOpen : readerMenu.contextMenu.isOpen}
            aria-controls={isMobile && moreMenuOpen ? moreMenuId : undefined}
            onClick={(e) => {
              closeTagMenu();
              closeMoveMenu();
              if (isMobile) {
                if (!moreMenuOpen) setReaderMenuOmit(shownActions());
                setMoreMenuOpen(!moreMenuOpen);
                setMoreMenuSlideEnabled(true);
                setMoreMenuSub(null);
                return;
              }
              if (readerMenu.contextMenu.isOpen) {
                closeReaderMenu();
                return;
              }
              setReaderMenuOmit(shownActions());
              setReaderMenuPluginKeys(hiddenPluginActions());
              readerMenu.openContextMenuFrom(e.currentTarget, null, 'end');
            }}
          >
            <MoreVertical className="w-4 h-4 text-muted-foreground" />
            {header && showToolbarLabels && <span data-toolbar-label="" className="hidden text-sm whitespace-nowrap @[30rem]/reader-toolbar:inline">{tSidebar('show_more')}</span>}
            {interfaceLayout !== 'mountain-view' && <span className="text-3xs leading-tight sm:hidden">{t('more_actions')}</span>}
          </Button>
          {readerMenu.contextMenu.isOpen && !isMobile && (
            <ReaderMoreMenu
              menu={readerMenu}
              options={readerActionOptions}
              label={t('more_actions')}
              mailboxes={mailboxes}
              moveHeading={moveHeading}
              selectedMailbox={selectedMailbox}
              onMoveToMailbox={onMoveToMailbox}
              onSetTag={onSetTag ? (tagId) => onSetTag(email.id, tagId) : undefined}
              pluginEntries={header || readerMenuPluginKeys.size > 0 ? (
                <PluginMenuSection
                  surface="reader-actions"
                  context={readerActionContext}
                  target={readerActionTarget}
                  mailboxRole={currentMailboxRole ?? null}
                  only={header ? undefined : readerMenuPluginKeys}
                  onRan={closeReaderMenu}
                />
              ) : undefined}
            />
          )}
        </div>
        {/* The plugin side panel: shown or hidden for every message alike. */}
        {toolbarPosition !== 'below-subject' && panelToggle}
      </div>
      )}
      {/* A scheduled message has no organize actions; the panel button still ends the row. */}
      {isScheduled && toolbarPosition !== 'below-subject' && panelToggle}
      {/* In the header the row ends at the same place for every message, and its start moves with the
          buttons a message has: at the end the arrows stay under the pointer. */}
      {header && steps}
    </>
  );
}

/**
 * The toolbar's main buttons at the end of the open message's sender line. It wraps
 * under the name where the line is too short, and in a narrow pane drops its labels and
 * then its buttons as the toolbar does (the header around it is the container the labels go by).
 */
export function renderReaderHeaderActions(p: ReaderToolbarProps) {
  return (
    <div
      ref={p.toolbarRef}
      data-reader-header-actions=""
      className="ms-auto flex min-w-0 max-w-full items-center justify-end gap-0.5"
    >
      {renderReaderToolbarItems(p, false)}
    </div>
  );
}

/**
 * The toolbar at the top. On a desktop or tablet it spans the whole reader,
 * over the plugin and contact side panels too; on a phone it stays in the
 * message column.
 */
export function renderReaderTopToolbar(p: ReaderToolbarProps) {
  const { liftToolbar, mvViewer, toolbarRef, mvPosition, onNavigatePrev, onNavigateNext } = p;
  return (
    <div
      data-viewer-top-toolbar={liftToolbar ? "full-width" : "column"}
      data-plugin-list-avoid=""
      className={cn(
        "bg-background flex-shrink-0",
        !mvViewer && "border-b border-border",
        "max-desk:sticky max-desk:top-0 max-desk:z-10"
      )}
    >
      <div className={cn("px-2 sm:px-4 lg:px-6 flex items-center", mvViewer ? "h-12 lg:ps-4" : "h-14")}>
        <div
          ref={toolbarRef}
          data-mv-viewer-toolbar={mvViewer ? "" : undefined}
          className={cn("@container/reader-toolbar flex items-center gap-0.5 sm:gap-2 w-full", mvViewer ? "justify-start" : "justify-between")}
        >
          {renderReaderToolbarItems(p, true)}
          {mvViewer && mvPosition && (
            <MvPager position={mvPosition} onPrev={onNavigatePrev} onNext={onNavigateNext} />
          )}
        </div>
      </div>
    </div>
  );
}

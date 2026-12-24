'use client';

// Native tab strip for plugin-registered message-list category tabs
// (Gmail-style Primary / Promotions / Social / Updates). Renders above the
// email list; the active tab's resolved JMAP filter is ANDed into the
// mailbox query by email-store.fetchEmails. Plugins only contribute tab
// DEFINITIONS (stores/message-list-tabs-store.ts) - no plugin iframe here.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronLeft, ChevronRight } from '@/components/icons';
import { useNamedIcon } from '@/components/icons/use-named-icon';
import { KEYWORD_PALETTE } from '@/stores/settings-keywords';
import { useMessageListTabsStore } from '@/stores/message-list-tabs-store';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { isFilterEmpty } from '@/lib/jmap/search-utils';
import type { Email } from '@/lib/jmap/types';
import { cn } from '@/lib/cn';
import { useEmailStoreApi } from '@/hooks/use-email-store-api';

/**
 * Whether an optimistic list update can move category-tab unread totals.
 * Scroll/load-more and star/tag toggles rebuild `emails` without changing
 * unread membership — those must not trigger a recount (one Email/query per tab).
 * An unread row that comes back (Undo after a delete) or arrives (new mail)
 * counts; unread rows on a page appended after the existing ones don't.
 */
export function listChangeMayAffectCategoryUnread(
  previous: Email[],
  next: Email[],
): boolean {
  if (previous === next) return false;
  const nextById = new Map(next.map((email) => [email.id, email]));
  for (const email of previous) {
    const updated = nextById.get(email.id);
    if (!updated) return true;
    if (!!email.keywords?.$seen !== !!updated.keywords?.$seen) return true;
  }
  const appended = previous.every((email, i) => next[i]?.id === email.id);
  if (appended) return false;
  const previousIds = new Set(previous.map((email) => email.id));
  return next.some((email) => !previousIds.has(email.id) && !email.keywords?.$seen);
}

/**
 * The DOM id of a category tab, which labels the panel while it is active.
 * `panelId` is the id of the element around the message list (useId in the
 * mail view, so two mounted mail views don't share ids).
 */
const categoryTabDomId = (panelId: string, tabId: string) => `${panelId}-tab-${tabId}`;

/** Room the scroll buttons take at either end, kept clear for the active tab. */
const SCROLL_BUTTON_ROOM = 32;

/**
 * Which ends of a sideways scroller have more to show. `scrollLeft` runs
 * from 0 towards negative values in right-to-left pages, so the distance
 * from the start is its size either way.
 */
export function scrollEnds(el: { scrollLeft: number; scrollWidth: number; clientWidth: number }): { start: boolean; end: boolean } {
  const fromStart = Math.abs(el.scrollLeft);
  return { start: fromStart > 1, end: fromStart + el.clientWidth < el.scrollWidth - 1 };
}

/**
 * How far to scroll (in `scrollLeft` units, which are physical pixels in
 * both directions) so a tab is fully in view, clear of the scroll buttons.
 * 0 when it already is.
 */
export function scrollDeltaToShow(tab: { left: number; right: number }, strip: { left: number; right: number }, room: number): number {
  if (tab.left < strip.left + room) return tab.left - strip.left - room;
  if (tab.right > strip.right - room) return tab.right - strip.right + room;
  return 0;
}

/**
 * The tab's colour as classes when it is a tag colour key, or as a CSS
 * colour for older plugins that pass one.
 */
function tabColor(color: string | undefined): { bar?: string; icon?: string; css?: string } {
  if (!color) return {};
  const palette = Object.prototype.hasOwnProperty.call(KEYWORD_PALETTE, color) ? KEYWORD_PALETTE[color] : undefined;
  return palette ? { bar: palette.dot, icon: palette.icon } : { css: color };
}

/** Whether the category strip is shown for the current view. */
export function useMessageListTabsVisible(): boolean {
  const tabs = useMessageListTabsStore((s) => s.tabs);
  const mailboxRoles = useMessageListTabsStore((s) => s.mailboxRoles);
  const selectedMailbox = useEmailStore((s) => s.selectedMailbox);
  const mailboxes = useEmailStore((s) => s.mailboxes);
  const selectedKeyword = useEmailStore((s) => s.selectedKeyword);
  const searchQuery = useEmailStore((s) => s.searchQuery);
  const filtersEmpty = useEmailStore((s) => isFilterEmpty(s.searchFilters));
  const isUnifiedView = useEmailStore((s) => s.isUnifiedView);
  const role = mailboxes.find((mb) => mb.id === selectedMailbox)?.role?.toLowerCase() ?? null;
  // Tabs only make sense on a plain mailbox view: tag views, searches and
  // unified fan-outs bypass the category filter in fetchEmails, so the strip
  // must disappear rather than lie about what's being shown.
  return (
    tabs.length > 0 &&
    !!role &&
    mailboxRoles.includes(role) &&
    !selectedKeyword &&
    !searchQuery &&
    filtersEmpty &&
    !isUnifiedView
  );
}

/**
 * Props for the element around the message list: a tab panel labelled by
 * the active category while the strip is shown, a plain box otherwise. The
 * element stays the same either way, so the list never remounts.
 */
export function useMessageListPanelProps(panelId: string): { id: string; role?: 'tabpanel'; 'aria-labelledby'?: string } {
  const visible = useMessageListTabsVisible();
  const activeTabId = useMessageListTabsStore((s) => s.activeTabId);
  if (!visible || !activeTabId) return { id: panelId };
  return { id: panelId, role: 'tabpanel', 'aria-labelledby': categoryTabDomId(panelId, activeTabId) };
}

export function MessageListTabs({ panelId }: { panelId: string }) {
  const emailStore = useEmailStoreApi();
  const t = useTranslations('email_list');
  const tShell = useTranslations('shell');
  const tStrip = useTranslations('category_tab_strip');
  const tabs = useMessageListTabsStore((s) => s.tabs);
  const activeTabId = useMessageListTabsStore((s) => s.activeTabId);
  const tabCounts = useMessageListTabsStore((s) => s.tabCounts);

  const selectedMailbox = useEmailStore((s) => s.selectedMailbox);
  const mailboxes = useEmailStore((s) => s.mailboxes);
  const client = useAuthStore((s) => s.client);

  const mailbox = mailboxes.find((mb) => mb.id === selectedMailbox);
  const visible = useMessageListTabsVisible();

  // A strip wider than the list scrolls sideways; a button at each end that
  // has more says so and scrolls there, and the active tab is kept in view.
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [ends, setEnds] = useState({ start: false, end: false });
  const measure = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const next = scrollEnds(el);
    setEnds((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
  }, []);
  useEffect(() => {
    const el = scrollerRef.current;
    if (!visible || !el) return;
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    return () => {
      el.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, [visible, measure, tabs, tabCounts]);
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!visible || !el || !activeTabId) return;
    const tab = el.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeTabId)}"]`);
    if (!tab) return;
    const { start, end } = scrollEnds(el);
    const room = start || end ? SCROLL_BUTTON_ROOM : 0;
    const delta = scrollDeltaToShow(tab.getBoundingClientRect(), el.getBoundingClientRect(), room);
    if (delta === 0) return;
    // Within the scroll range (negative in right-to-left pages).
    const max = Math.max(0, el.scrollWidth - el.clientWidth);
    const rtl = getComputedStyle(el).direction === 'rtl';
    const next = Math.min(rtl ? 0 : max, Math.max(rtl ? -max : 0, el.scrollLeft + delta));
    if (next !== el.scrollLeft) el.scrollLeft = next;
  }, [visible, activeTabId, tabs]);
  const scrollTowards = (side: 'start' | 'end') => {
    const el = scrollerRef.current;
    if (!el) return;
    const rtl = getComputedStyle(el).direction === 'rtl';
    const step = Math.max(80, el.clientWidth * 0.7) * (side === 'end' ? 1 : -1) * (rtl ? -1 : 1);
    el.scrollBy({ left: step, behavior: 'smooth' });
  };

  // Unread chips are Email/query totals (notKeyword $seen ∧ tab filter). The
  // strip used to refresh only when this effect's deps changed, so delete /
  // archive / mark-read left badges stale until a remount or folder switch.
  // Debounce a recount when the list drops a row or flips $seen — not on
  // every new `emails` array (scroll pages, star toggles, …).
  useEffect(() => {
    if (!visible || !client || !mailbox) return;
    const jmapMailboxId = mailbox.originalId || mailbox.id;
    const accountId = mailbox.isShared ? mailbox.accountId : undefined;
    const refresh = () => {
      void useMessageListTabsStore.getState().refreshCounts(client, jmapMailboxId, accountId);
    };
    refresh();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(refresh, 200);
    };
    const unsub = emailStore.subscribe((state, prev) => {
      if (listChangeMayAffectCategoryUnread(prev.emails, state.emails)) schedule();
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsub();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, client, selectedMailbox, tabs]);

  // A plugin registering (or clearing) tabs after the list was fetched leaves
  // the visible list out of sync with the strip's active-tab filter - refetch
  // exactly when the merged tab set changes, never on ordinary view switches
  // (those already refetch through their own flows).
  const prevTabsRef = useRef(tabs);
  useEffect(() => {
    if (prevTabsRef.current === tabs) return;
    prevTabsRef.current = tabs;
    if (client) void emailStore.getState().fetchEmails(client);
  }, [emailStore, tabs, client]);

  if (!visible) return null;
  // One tab stop: the active tab, or the first while none is.
  const tabStopId = tabs.some((tab) => tab.id === activeTabId) ? activeTabId : tabs[0]?.id;

  const handleSelect = (tabId: string) => {
    if (tabId === activeTabId) return;
    useMessageListTabsStore.getState().setActiveTab(tabId, selectedMailbox);
    // The other tab lists other mail; ticks here would act on rows out of sight.
    emailStore.getState().clearSelection();
    if (client) void emailStore.getState().fetchEmails(client);
  };

  // Arrow keys, Home and End move between the tabs; Enter or Space opens
  // one (manual activation, since each switch fetches the list again).
  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (current === -1) return;
    const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
    let next = -1;
    if (e.key === (rtl ? 'ArrowLeft' : 'ArrowRight')) next = (current + 1) % buttons.length;
    else if (e.key === (rtl ? 'ArrowRight' : 'ArrowLeft')) next = (current - 1 + buttons.length) % buttons.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = buttons.length - 1;
    if (next === -1) return;
    e.preventDefault();
    e.stopPropagation();
    buttons[next].focus();
  };

  const scrollButton = (side: 'start' | 'end') => (
    <div
      className={cn(
        'absolute inset-y-0 z-10 flex items-center bg-background',
        side === 'start' ? 'start-0 border-e border-border' : 'end-0 border-s border-border',
      )}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label={tStrip(side === 'start' ? 'earlier' : 'later')}
        title={tStrip(side === 'start' ? 'earlier' : 'later')}
        onClick={() => scrollTowards(side)}
        className="flex h-full w-8 items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/40 transition-colors"
        data-testid={`category-tabs-scroll-${side}`}
      >
        {side === 'start'
          ? <ChevronLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
          : <ChevronRight className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />}
      </button>
    </div>
  );

  return (
    <div className="relative shrink-0 border-b border-border">
      {ends.start && scrollButton('start')}
      <div
        ref={scrollerRef}
        className="flex items-stretch gap-1 px-2 -mb-px overflow-x-auto"
        style={{ scrollbarWidth: 'none' }}
        role="tablist"
        aria-label={t('category_tabs')}
        onKeyDown={handleKeyDown}
      >
        {tabs.map((tab) => {
          const unread = tabCounts[tab.id] ?? 0;
          const isActive = tab.id === activeTabId;
          const color = isActive ? tabColor(tab.color) : {};
          const showUnread = tab.showUnreadBadge !== false && unread > 0;
          return (
            <CategoryTabButton
              key={tab.id}
              tab={tab}
              panelId={panelId}
              unread={unread}
              isActive={isActive}
              color={color}
              showUnread={showUnread}
              tabIndex={tab.id === tabStopId ? 0 : -1}
              onSelect={handleSelect}
              tabLabel={tShell('folder_unread', { count: unread })}
            />
          );
        })}
      </div>
      {ends.end && scrollButton('end')}
    </div>
  );
}

type CategoryTabEntry = ReturnType<typeof useMessageListTabsStore.getState>['tabs'][number];

interface CategoryTabButtonProps {
  tab: CategoryTabEntry;
  panelId: string;
  unread: number;
  isActive: boolean;
  color: { bar?: string; icon?: string; css?: string };
  showUnread: boolean;
  tabIndex: number;
  onSelect: (id: string) => void;
  tabLabel: string;
}

function CategoryTabButton({
  tab,
  panelId,
  unread,
  isActive,
  color,
  showUnread,
  tabIndex,
  onSelect,
  tabLabel,
}: CategoryTabButtonProps) {
  const Icon = useNamedIcon(tab.icon);
  return (
    <button
      id={categoryTabDomId(panelId, tab.id)}
      type="button"
      role="tab"
      aria-selected={isActive}
      aria-controls={panelId}
      tabIndex={tabIndex}
      onClick={() => onSelect(tab.id)}
      data-category-tab={tab.id}
      className={cn(
        'relative flex items-center gap-1.5 px-3.5 py-2.5 text-sm whitespace-nowrap select-none',
        'border-b-2 rounded-t-md transition-colors duration-150',
        'focus-visible:outline-hidden focus-inset',
        isActive
          ? cn(color.bar ? 'border-transparent' : 'border-primary', 'text-foreground font-medium')
          : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-muted/40',
      )}
      style={color.css ? { borderBottomColor: color.css } : undefined}
    >
      {Icon && (
        <Icon
          className={cn('h-4 w-4 flex-shrink-0', !isActive && 'opacity-70', color.icon)}
          style={color.css ? { color: color.css } : undefined}
          aria-hidden="true"
        />
      )}
      {/* Isolated, so a number in the count never runs into the name in either direction. */}
      <bdi>{tab.label}</bdi>
      {showUnread && (
        <>
          <span
            className={cn(
              'ms-1 text-xs font-semibold tabular-nums',
              isActive ? 'text-primary' : 'text-muted-foreground',
            )}
            title={tabLabel}
            aria-hidden="true"
          >
            {unread > 99 ? '99+' : unread}
          </span>
          <span className="sr-only">{`, ${tabLabel}`}</span>
        </>
      )}
      {color.bar && <span className={cn('absolute inset-x-0 -bottom-0.5 h-0.5', color.bar)} aria-hidden="true" />}
    </button>
  );
}

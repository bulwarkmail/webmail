"use client";

import type React from "react";
import { Archive, CheckSquare, MailOpen, MoreVertical, ShieldAlert, Square, Star, Trash2 } from "@/components/icons";
import type { AppIcon } from "@/components/icons";
import { cn } from "@/lib/cn";
import { generateAvatarColor } from "@/lib/account-utils";
import type { Email } from "@/lib/jmap/types";
import type { SwipeAction } from "@/stores/settings-state";
import type { AccountEntry } from "@/stores/account-store";
import { useSwipeActions } from "@/hooks/use-swipe-actions";
import { usePluginSender } from "@/hooks/use-plugin-sender";
import { useSenderWarning } from "@/hooks/use-sender-warning";
import { useBrandLogo } from "@/hooks/use-brand-domain";
import { useSettingsStore } from "@/stores/settings-store";
import { useUIStore } from "@/stores/ui-store";
import type { StoreGet } from "@/stores/email/types";

/**
 * What a list row (a message's or a conversation's) and a conversation's
 * unfolded message rows have in common: picking rows with the modifier keys,
 * the checkbox, the row's ⋮, the swipe, the row's background and whom it
 * names.
 */

/** A click with Ctrl, ⌘ or Shift picks rows; it never opens one. */
export function isModifiedClick(e: React.MouseEvent): boolean {
  return e.ctrlKey || e.metaKey || e.shiftKey;
}

/**
 * Ctrl/⌘ click ticks or unticks the row, Shift click ticks the range up to
 * it. True when the click did one of them, so the row neither opens nor
 * toggles otherwise.
 */
export function pickRowsOnClick(e: React.MouseEvent, pick: { toggle: () => void; range: () => void }): boolean {
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    pick.toggle();
    return true;
  }
  if (e.shiftKey) {
    e.preventDefault();
    pick.range();
    return true;
  }
  return false;
}

/**
 * Whether clicks select as in a desktop mail program (the `desktopClicks`
 * setting). Not on a phone: it has no Ctrl or Shift, and there a tap goes on
 * ticking.
 */
export function useDesktopClicks(): boolean {
  const on = useSettingsStore((state) => state.desktopClicks);
  return useUIStore((state) => !state.isMobile) && on;
}

/**
 * Where a click opens a row and unticks the others, the open message counts as picked:
 * Ctrl or Shift click on another row starts from it. It picks the row it is in, which
 * for a conversation is all of it. `messageRow`: the click is on an unfolded message.
 */
export function pickFromOpen(get: StoreGet, messageRow = false): void {
  const { selectedEmailKeys, selectedEmail, toggleEmailSelection, selectRangeEmails } = get();
  if (!selectedEmail || selectedEmailKeys.size > 0) return;
  if (!useSettingsStore.getState().desktopClicks || useUIStore.getState().isMobile) return;
  toggleEmailSelection(selectedEmail);
  selectRangeEmails(selectedEmail, messageRow);
}

/** The checkbox of the densities without an avatar, while rows are being picked. */
export function RowSelectCheckbox({ checked, label, oneLine, onClick }: {
  checked: boolean;
  label: string;
  oneLine: boolean;
  onClick: (e: React.MouseEvent) => void;
}) {
  return (
    <button
      onClick={onClick}
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      className={cn(
        "p-3 lg:p-1 rounded flex-shrink-0 transition-all duration-200",
        !oneLine && 'mt-2',
        "hover:bg-muted/50 hover:scale-110",
        "active:scale-95",
        "animate-in fade-in zoom-in-95 duration-150",
        checked && "text-primary"
      )}
    >
      {checked ? (
        <CheckSquare className="w-4 h-4 animate-in zoom-in-50 duration-200" />
      ) : (
        <Square className="w-4 h-4 text-muted-foreground opacity-60 hover:opacity-100 transition-opacity" />
      )}
    </button>
  );
}

/**
 * The row's ⋮, for pointers that can't hover or right-click (MO-18);
 * keyboards use Shift+F10 on the row, so it stays out of the Tab order.
 */
export function RowActionsButton({ label, onOpen }: { label: string; onOpen: (e: React.MouseEvent) => void }) {
  return (
    <div role="gridcell" className="absolute end-2 top-1/2 z-20 -translate-y-1/2">
      <button
        type="button"
        data-row-actions=""
        aria-haspopup="menu"
        onClick={(e) => { e.stopPropagation(); onOpen(e); }}
        aria-label={label}
        title={label}
        className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <MoreVertical className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  );
}

// Visual + behaviour metadata for each mobile swipe action. Keyed by the
// SwipeAction values that map to a row callback ('none' is handled inline).
const SWIPE_ACTION_META: Record<Exclude<SwipeAction, 'none'>, { icon: AppIcon; bg: string }> = {
  archive: { icon: Archive, bg: 'bg-emerald-600' },
  delete: { icon: Trash2, bg: 'bg-red-600' },
  markRead: { icon: MailOpen, bg: 'bg-sky-600' },
  star: { icon: Star, bg: 'bg-amber-500' },
  spam: { icon: ShieldAlert, bg: 'bg-orange-600' },
};

type TouchHandlers = {
  onTouchStart: (e: React.TouchEvent) => void;
  onTouchMove: (e: React.TouchEvent) => void;
  onTouchEnd: (e: React.TouchEvent) => void;
  onTouchCancel: () => void;
};

/**
 * Mobile swipe actions (Gmail-style, MAIL-27): drag a row left or right to
 * fire the action the settings give that side. `run` holds what the row can
 * do; a side whose action the row can't do doesn't swipe. The long press for
 * the context menu keeps working alongside.
 */
export function useRowSwipe({ swipeRows, rightAction, leftAction, run, longPress }: {
  /** Rows swipe here at all (a phone or a touch screen). */
  swipeRows: boolean;
  rightAction: SwipeAction;
  leftAction: SwipeAction;
  run: Partial<Record<Exclude<SwipeAction, 'none'>, (() => void) | undefined>>;
  longPress: TouchHandlers;
}) {
  const actionFor = (action: SwipeAction) => (action === 'none' ? undefined : run[action]);
  const hasRight = !!actionFor(rightAction);
  const hasLeft = !!actionFor(leftAction);
  const enabled = swipeRows && (hasLeft || hasRight);
  const { swipeHandlers, offsetX, side, willCommit, consumeTap } = useSwipeActions({
    enabled,
    hasLeft,
    hasRight,
    onCommit: (s) => actionFor(s === 'right' ? rightAction : leftAction)?.(),
  });
  const activeAction = side === 'right' ? rightAction : side === 'left' ? leftAction : 'none';
  const meta = activeAction !== 'none' ? SWIPE_ACTION_META[activeAction] : null;
  const touchHandlers: TouchHandlers = enabled
    ? {
        onTouchStart: (e) => { longPress.onTouchStart(e); swipeHandlers.onTouchStart(e); },
        onTouchMove: (e) => { longPress.onTouchMove(e); swipeHandlers.onTouchMove(e); },
        onTouchEnd: (e) => { longPress.onTouchEnd(e); swipeHandlers.onTouchEnd(e); },
        onTouchCancel: () => { longPress.onTouchCancel(); swipeHandlers.onTouchCancel(); },
      }
    : longPress;
  return { swipeEnabled: enabled, touchHandlers, offsetX, side, willCommit, consumeTap, meta };
}

/**
 * The swipe's reveal on the physically exposed edge. That edge follows the
 * (physical) translate direction, not text direction, so it is forced LTR to
 * keep justify-start/-end as physical left/right (otherwise the icon flips to
 * the wrong side under RTL).
 */
export function SwipeReveal({ meta, side, willCommit }: {
  meta: { icon: AppIcon; bg: string };
  side: 'left' | 'right' | null;
  willCommit: boolean;
}) {
  return (
    <div
      aria-hidden
      dir="ltr"
      className={cn('absolute inset-0 z-0 flex items-center px-5 text-white', meta.bg, side === 'right' ? 'justify-start' : 'justify-end')}
    >
      <meta.icon className={cn('h-5 w-5 transition-transform', willCommit ? 'scale-110' : 'scale-90 opacity-80')} />
    </div>
  );
}

/**
 * A row's background and outline: the tint (account or tag), the open row,
 * a ticked row, the unread tint (never on the open row) and a long press.
 */
export function rowSurfaceClasses({ tint, selected, checked, unread, mvRow, mvMobileRow, expanded = false, pressed }: {
  tint: string | null;
  selected: boolean;
  checked: boolean;
  unread: boolean;
  mvRow: boolean;
  mvMobileRow: boolean;
  /** An unfolded conversation's own row. */
  expanded?: boolean;
  pressed: boolean;
}) {
  return [
    tint ? tint : (
      selected
        ? "bg-accent"
        : mvRow && !unread
          ? "bg-muted/60"
          : "bg-background"
    ),
    selected && !tint && "shadow-sm",
    !tint && !selected && !checked && "hover:bg-muted hover:shadow-sm",
    !tint && (selected || checked) && "hover:bg-accent hover:shadow-sm",
    tint && "hover:brightness-95 dark:hover:brightness-110",
    unread && !tint && !selected && !mvRow && !mvMobileRow && "bg-accent/30",
    expanded && "border-b border-border/50",
    checked && "ring-2 ring-primary/20",
    checked && !tint && "bg-accent/40",
    pressed && "scale-[0.98] ring-2 ring-primary/30",
    pressed && !tint && "bg-muted",
  ];
}

/**
 * The colour a row of the unified views is tinted in by its account.
 * `accountId` only resolves to a local account for personal entries; shared
 * ones carry the JMAP owner id, which no AccountEntry matches. Falling back
 * to the reaching client and then to a colour derived from the label means
 * every row that knows which account it came from gets tinted, instead of
 * silently staying blank.
 */
export function rowAccountTintSource(
  email: Pick<Email, 'sourceClientAccountId' | 'accountLabel'>,
  accountColor: string | undefined,
  getAccountById: (id: string) => AccountEntry | undefined,
): string | undefined {
  return accountColor
    ?? (email.sourceClientAccountId ? getAccountById(email.sourceClientAccountId)?.avatarColor : undefined)
    ?? (email.accountLabel ? generateAvatarColor(email.accountLabel) : undefined);
}

/**
 * Whom a row names and how. In Sent and Drafts the recipient, since the
 * sender is always "me"; in aggregate role views the selected folder is
 * virtual and the role comes from the unified view, so junk avatar hiding
 * works there too. A plugin may show another sender than From
 * (onSenderResolve, #633); a brand logo vouches for From's domain, not for a
 * sender a plugin shows.
 */
export function useRowPeople(email: Email, role: string | undefined, showAvatarsInJunk: boolean) {
  const showRecipient = role === 'sent' || role === 'drafts';
  const pluginSender = usePluginSender(showRecipient ? null : email);
  const senderWarning = useSenderWarning(showRecipient ? undefined : email);
  const { brandDomain, brandExact } = useBrandLogo(showRecipient || pluginSender ? undefined : email);
  const hideJunkAvatarImages = role === 'junk' && !showAvatarsInJunk;
  return { showRecipient, pluginSender, senderWarning, brandDomain, brandExact, hideJunkAvatarImages };
}

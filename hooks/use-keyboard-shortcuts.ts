"use client";

import { useEffect, useCallback, useRef } from "react";
import { Email } from "@/lib/jmap/types";
import { isActivatableEventTarget, isAppShortcutBlocked, isMailCovered, isEventInside, isSingleCharacterKey, shortcutKey } from "@/lib/keyboard";
import { findMailKey, isTypedSign, type MailKey } from "@/lib/keyboard-shortcuts/key-table";
import type { MailAction } from "@/lib/keyboard-shortcuts";
import type { LayoutCommand } from "@/lib/layout-commands";
import { keyboardHooks } from "@/lib/plugin-hooks";
import { useSettingsStore } from "@/stores/settings-store";

export interface KeyboardShortcutHandlers {
  // Navigation
  onNextEmail?: () => void;
  onPreviousEmail?: () => void;
  onOpenEmail?: () => void;
  onCloseEmail?: () => void;
  /** `n`: open the next unread message below the current one (#514). */
  onNextUnread?: () => void;
  /** `Space` / `Shift + Space`: page down / page up in the reading pane (#2154). */
  onPageMessage?: (direction: 1 | -1) => void;

  // Email actions
  onReply?: () => void;
  onReplyAll?: () => void;
  onForward?: () => void;
  onToggleStar?: () => void;
  onArchive?: () => void;
  onDelete?: () => void;
  onMarkAsUnread?: () => void;
  onMarkAsRead?: () => void;
  onToggleSpam?: () => void;

  // Global actions
  onCompose?: () => void;
  onFocusSearch?: () => void;
  onShowHelp?: () => void;
  onRefresh?: () => void;

  // Selection
  onSelectAll?: () => void;
  onDeselectAll?: () => void;
  /** Shift + ↓/j and Shift + ↑/k: grow or shrink the selection by one row. */
  onExtendSelection?: (direction: 1 | -1) => void;

  // Thread actions
  onToggleThreadExpansion?: () => void;

  /** Mountain View's `x`: put the focused conversation in or out of the selection. */
  onToggleSelection?: () => void;
  /** Mountain View's `g` sequences: `g` then i / s / t / d / a. */
  onGoToMailbox?: (target: GoToMailboxTarget) => void;

  // Only Thunderbird's keys have these.
  onPreviousUnread?: () => void;
  onNextUnreadConversation?: () => void;
  /** Space: a page further, and at the end of the message on to the next unread one. */
  onPageOrUnread?: (direction: 1 | -1) => void;
  onEditAsNew?: () => void;
  onSaveAs?: () => void;
  onViewSource?: () => void;
  onDeleteForever?: () => void;
  /** Read or unread, whichever it isn't. Left out, it goes by the open message. */
  onToggleRead?: () => void;
  onMarkConversationRead?: () => void;
  onMarkFolderRead?: () => void;
  onMarkSpam?: (spam: boolean) => void;
  /** The tag at this place of the user's list, from 1. Null: take all tags off. */
  onTag?: (place: number | null) => void;
  onSearchFilters?: () => void;
  onDeleteFolder?: (row: HTMLElement) => void;
  onRenameFolder?: () => void;
  onSelectConversation?: () => void;
  onExpandAll?: () => void;
  onCollapseAll?: () => void;
  onLayoutCommand?: (command: LayoutCommand) => void;
}

export type GoToMailboxTarget = 'inbox' | 'starred' | 'sent' | 'drafts' | 'all';

/** The letter each `g` sequence ends on. */
const GO_TO_KEYS: Record<string, GoToMailboxTarget> = {
  i: 'inbox',
  s: 'starred',
  t: 'sent',
  d: 'drafts',
  a: 'all',
};

/** How long a pending `g` waits for its second key before lapsing. */
const GO_TO_SEQUENCE_MS = 1500;

/** Actions on the open message. */
const ON_MESSAGE = new Set<MailAction>([
  "open-email", "page-down-message", "page-up-message", "reply", "reply-all", "forward", "toggle-star",
  "toggle-selection", "toggle-thread-expansion", "edit-as-new", "view-source", "mark-conversation-read", "select-conversation",
]);
/** Actions on the ticked messages, or else the open one. */
const ON_SELECTION = new Set<MailAction>([
  "archive", "delete", "delete-forever", "mark-as-read", "mark-as-unread", "toggle-read",
  "toggle-spam", "mark-spam", "mark-not-spam", "tag", "remove-tags", "save-as",
]);

/** What an action runs. Undefined where nobody here handles it. */
function handlerOf({ action, digit }: MailKey, h: KeyboardShortcutHandlers, openEmail: Email | undefined): (() => void) | undefined {
  const withArg = <T,>(fn: ((arg: T) => void) | undefined, arg: T) => fn && (() => fn(arg));
  switch (action) {
    case "next-email": return h.onNextEmail;
    case "previous-email": return h.onPreviousEmail;
    case "extend-selection-down": return withArg(h.onExtendSelection, 1);
    case "extend-selection-up": return withArg(h.onExtendSelection, -1);
    case "open-email": return h.onOpenEmail;
    case "close": return h.onCloseEmail || h.onDeselectAll ? () => { h.onCloseEmail?.(); h.onDeselectAll?.(); } : undefined;
    case "next-unread": return h.onNextUnread;
    case "previous-unread": return h.onPreviousUnread;
    case "next-unread-conversation": return h.onNextUnreadConversation;
    case "page-down-message": return withArg(h.onPageMessage, 1);
    case "page-up-message": return withArg(h.onPageMessage, -1);
    case "page-or-next-unread": return withArg(h.onPageOrUnread, 1);
    case "page-or-previous-unread": return withArg(h.onPageOrUnread, -1);
    case "reply": return h.onReply;
    case "reply-all": return h.onReplyAll;
    case "forward": return h.onForward;
    case "edit-as-new": return h.onEditAsNew;
    case "save-as": return h.onSaveAs;
    case "view-source": return h.onViewSource;
    case "toggle-star": return h.onToggleStar;
    case "archive": return h.onArchive;
    case "delete": return h.onDelete;
    case "delete-forever": return h.onDeleteForever;
    case "tag": return digit === undefined ? undefined : withArg(h.onTag, digit);
    case "remove-tags": return withArg(h.onTag, null);
    case "mark-as-read": return h.onMarkAsRead;
    case "mark-as-unread": return h.onMarkAsUnread;
    case "toggle-read": return h.onToggleRead ?? (openEmail && (openEmail.keywords?.$seen ? h.onMarkAsUnread : h.onMarkAsRead));
    case "mark-conversation-read": return h.onMarkConversationRead;
    case "mark-folder-read": return h.onMarkFolderRead;
    case "toggle-spam": return h.onToggleSpam;
    case "mark-spam": return withArg(h.onMarkSpam, true);
    case "mark-not-spam": return withArg(h.onMarkSpam, false);
    case "compose": return h.onCompose;
    case "focus-search": return h.onFocusSearch;
    case "search-filters": return h.onSearchFilters;
    case "show-help": return h.onShowHelp;
    case "refresh": return h.onRefresh;
    case "rename-folder": return h.onRenameFolder;
    case "select-all": return h.onSelectAll;
    case "select-conversation": return h.onSelectConversation;
    case "toggle-selection": return h.onToggleSelection;
    case "toggle-thread-expansion": return h.onToggleThreadExpansion;
    case "expand-all": return h.onExpandAll;
    case "collapse-all": return h.onCollapseAll;
    case "quick-filter":
    case "reading-pane":
    case "side-panel": return withArg(h.onLayoutCommand, action);
  }
}

/**
 * Where the arrow keys and Ctrl/Cmd+A act: only while the focus is in the
 * message list, so elsewhere they still scroll the reading pane, move a
 * resize handle or select the page's text (#1993).
 */
const LIST_SELECTOR = "#message-list, [data-message-list]";
const FOLDER_NAV_SELECTOR = "[data-folder-nav]";

function isNoFocus(el: Element | null): boolean {
  return !el || el === document.body || el === document.documentElement;
}

export interface UseKeyboardShortcutsOptions {
  enabled?: boolean;
  /**
   * Mountain View assigns `x` to selection rather than to thread expansion,
   * and enables the `g` sequences.
   */
  mountainViewKeys?: boolean;
  /**
   * False turns off every shortcut that is a single character without Ctrl,
   * Alt or ⌘ (WCAG 2.1.4): j, k, e, #, the `g` sequences. Delete, the arrows,
   * Enter, Escape and Ctrl+A keep working.
   */
  singleKeyShortcuts?: boolean;
  emails: Email[];
  selectedEmailId?: string;
  selectionCount?: number;
  handlers: KeyboardShortcutHandlers;
}

export function useKeyboardShortcuts({
  enabled = true,
  mountainViewKeys = false,
  singleKeyShortcuts = true,
  emails,
  selectedEmailId,
  selectionCount = 0,
  handlers,
}: UseKeyboardShortcutsOptions) {
  const keySet = useSettingsStore((s) => s.keySet);
  const goToKeys = mountainViewKeys && keySet === "bulwark";
  const handlersRef = useRef(handlers);
  const emailsRef = useRef(emails);
  emailsRef.current = emails;
  // A `g` waiting for the letter that completes it. Held in a ref so the
  // listener stays stable; cleared on timeout, on completion, and on any key
  // that isn't part of a sequence.
  const pendingGoTo = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Keep handlers ref updated
  useEffect(() => {
    handlersRef.current = handlers;
  }, [handlers]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      // Don't trigger shortcuts when typing in inputs. Must be event-based
      // (composedPath), not document.activeElement: the QuotedHtml island's
      // shadow root retargets activeElement to its plain-div host (#654).
      // Nor while a dialog, menu or popup is open: Delete in the shortcuts
      // help deleted the message behind it.
      if (isAppShortcutBlocked(event) || isMailCovered()) return;
      const thunderbird = keySet === "thunderbird";
      if (!singleKeyShortcuts && (isSingleCharacterKey(event) || (thunderbird && isTypedSign(event)))) {
        if (pendingGoTo.current !== null) {
          clearTimeout(pendingGoTo.current);
          pendingGoTo.current = null;
        }
        return;
      }
      if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !isEventInside(event, LIST_SELECTOR)) return;

      const h = handlersRef.current;
      const key = shortcutKey(event);
      const mod = event.ctrlKey || event.metaKey;
      const keyName = `${mod ? "mod+" : ""}${event.altKey && !mod ? "alt+" : ""}${event.shiftKey && key.length === 1 && /[a-z]/.test(key) ? "shift+" : ""}${key}`;
      // Runs a shortcut's action. Plugins may stop it first (onBeforeShortcut)
      // and hear about it after; with no plugin listening it runs at once.
      const run = (action: string, fn: () => void) => {
        const payload = { key: keyName, action };
        const done = () => {
          fn();
          void keyboardHooks.onAfterShortcut.emit(payload);
        };
        if (keyboardHooks.onBeforeShortcut.size === 0) {
          done();
          return;
        }
        void keyboardHooks.onBeforeShortcut.intercept(payload).then((ok) => { if (ok) done(); });
      };

      // Delete in the folder list never acts on a selected message behind it.
      if (key === 'delete' && isEventInside(event, FOLDER_NAV_SELECTOR)) {
        const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-mailbox-id], [data-favorite-id]') : null;
        if (row && h.onDeleteFolder && !event.repeat && !mod && !event.altKey) {
          event.preventDefault();
          run('delete-folder', () => h.onDeleteFolder?.(row));
        }
        return;
      }

      // The `g` sequences, before the table: `s`, `t`, `a` and `d` reach the folder jump
      // instead of star and reply-all.
      if (goToKeys && !mod && !event.altKey) {
        if (pendingGoTo.current !== null) {
          clearTimeout(pendingGoTo.current);
          pendingGoTo.current = null;
          const target = GO_TO_KEYS[key];
          if (target && h.onGoToMailbox) {
            event.preventDefault();
            const goTo = h.onGoToMailbox;
            run(`go-to-${target}`, () => goTo(target));
            return;
          }
        }
        if (key === "g" && !event.shiftKey && h.onGoToMailbox) {
          // Arm the sequence; the next key either completes it or lapses.
          event.preventDefault();
          pendingGoTo.current = setTimeout(() => {
            pendingGoTo.current = null;
          }, GO_TO_SEQUENCE_MS);
          return;
        }
      }

      let found = findMailKey(event, keySet, mountainViewKeys);
      if (!found) return;
      // Without a selection to grow, Shift + ↓ moves on like ↓.
      if (found.action === "extend-selection-down" && !h.onExtendSelection) found = { action: "next-email" };
      if (found.action === "extend-selection-up" && !h.onExtendSelection) found = { action: "previous-email" };
      const { action } = found;
      // Ctrl/Cmd + A selects all from the message list only. With nothing to select here (a
      // Pro message tab), or from the reading pane, it stays the browser's select-all (#1993).
      if (action === "select-all" && !isEventInside(event, LIST_SELECTOR)) return;
      // In the default key set, F2 renames a folder only when focus is in the
      // folder list or nothing has focus; elsewhere (such as the message list)
      // the key is left alone. Thunderbird's existing fallback stays.
      if (!thunderbird && action === "rename-folder") {
        const active = document.activeElement instanceof Element ? document.activeElement : null;
        const target = event.target instanceof Element ? event.target : null;
        const inFolderNav = isEventInside(event, FOLDER_NAV_SELECTOR) || Boolean(active?.closest(FOLDER_NAV_SELECTOR));
        if (!inFolderNav && !(isNoFocus(active) && isNoFocus(target))) return;
      }
      // Enter and Space on a focused link or button (the skip link) are the control's.
      if ((key === "enter" || key === " ") && isActivatableEventTarget(event)) return;

      const fn = handlerOf(found, h, emailsRef.current.find((email) => email.id === selectedEmailId));
      const onMessage = ON_MESSAGE.has(action);
      const hasTarget = onMessage ? !!selectedEmailId : !ON_SELECTION.has(action) || !!selectedEmailId || selectionCount > 0;
      if (!hasTarget) {
        // Nothing to reply to: Ctrl+R doesn't become the browser's own key again.
        if (thunderbird && mod && fn) event.preventDefault();
        return;
      }
      if (!fn) {
        // A key without a handler here is left alone, default and all: this page can stay
        // mounted behind another Pro tab with only a few of its handlers, and the Calendar
        // and Contacts tabs skip a key someone already claimed. Bulwark's keys on a message
        // are taken even so.
        if (!thunderbird && (onMessage || ON_SELECTION.has(action)) && !action.startsWith("page-")) event.preventDefault();
        return;
      }
      event.preventDefault();
      // Held down, Thunderbird's Delete takes one message, not the whole folder.
      if (thunderbird && event.repeat && (action === "delete" || action === "delete-forever")) return;
      run(action, fn);
    },
    [selectedEmailId, selectionCount, keySet, goToKeys, mountainViewKeys, singleKeyShortcuts]
  );

  // A pending sequence must not outlive the hook.
  useEffect(() => () => {
    if (pendingGoTo.current !== null) clearTimeout(pendingGoTo.current);
  }, []);

  useEffect(() => {
    if (!goToKeys && pendingGoTo.current !== null) {
      clearTimeout(pendingGoTo.current);
      pendingGoTo.current = null;
    }
  }, [goToKeys]);

  useEffect(() => {
    if (!enabled) return;

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [enabled, handleKeyDown]);
}

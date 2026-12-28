"use client";

import { useCallback } from "react";
import { useSettingsStore } from "@/stores/settings-store";
import type { KeySet } from "@/stores/settings-state";
import type { MessageActionKey } from "./message-actions";
import type { MailAction } from "@/lib/keyboard-shortcuts";
import { mailKeyHint } from "@/lib/keyboard-shortcuts/key-table";
import { formatShortcutCombo } from "@/lib/shortcut-keys";
import { isSingleKeyHint } from "@/lib/single-key-shortcuts";

/** The lines of the message menus that have a key, and what it does (lib/keyboard-shortcuts). */
const ACTIONS: Partial<Record<MessageActionKey, readonly MailAction[]>> = {
  reply: ["reply"],
  reply_all: ["reply-all"],
  forward: ["forward"],
  edit_as_new: ["edit-as-new"],
  archive: ["archive"],
  delete: ["delete"],
  star: ["toggle-star"],
  spam: ["toggle-spam", "mark-spam"],
  view_source: ["view-source"],
};

/**
 * The key of a message's action in the set in use, as the menus and tooltips show it. None
 * for a single key when the user turned those off, since it does nothing then. `unread`:
 * the line marks as read. `notSpam`: the line takes mail out of Spam.
 */
export function messageActionShortcut(
  key: MessageActionKey,
  options: { unread?: boolean; notSpam?: boolean; singleKeys: boolean; keySet?: KeySet },
): string | undefined {
  const actions: readonly MailAction[] = key === "read" ? [options.unread ? "mark-as-read" : "mark-as-unread", "toggle-read"]
    : key === "spam" && options.notSpam ? ["toggle-spam", "mark-not-spam"]
      : ACTIONS[key] ?? [];
  const hint = actions.map((action) => mailKeyHint(action, options.keySet ?? "bulwark")).find(Boolean);
  if (!hint || (!options.singleKeys && isSingleKeyHint(hint))) return undefined;
  return hint.length === 1 ? hint.toUpperCase() : hint;
}

/**
 * `messageActionShortcut` with the user's settings, in the app's language as Windows
 * writes the keys ("Umschalt + I" in German), for menus and tooltips.
 */
export function useMessageActionShortcut(): (key: MessageActionKey, unread?: boolean, notSpam?: boolean) => string | undefined {
  const singleKeys = useSettingsStore((state) => state.singleKeyShortcuts !== false);
  const keySet = useSettingsStore((state) => state.keySet);
  return useCallback((key, unread, notSpam) => {
    const hint = messageActionShortcut(key, { unread, notSpam, singleKeys, keySet });
    return hint && formatShortcutCombo(hint);
  }, [singleKeys, keySet]);
}

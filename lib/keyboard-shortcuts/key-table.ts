import { getDesktopBridge } from "@/lib/desktop/bridge";
import { shortcutKey } from "@/lib/keyboard";
import type { KeySet } from "@/stores/settings-state";
import { currentPlatform, shortcutKeyFor } from "./index";
import { MAIL_SECTIONS } from "./mail";
import { THUNDERBIRD_MAIL_SECTIONS } from "./thunderbird";
import type { MailAction, ShortcutEntry, ShortcutHost, ShortcutPlatform } from "./types";

/** A key press as Mail reads it. `digit` says which of a row's digits it was ("1 … 9"). */
export interface MailKey {
  action: MailAction;
  digit?: number;
  exact?: boolean;
}

const entriesOf = (keySet: KeySet) => (keySet === "thunderbird" ? THUNDERBIRD_MAIL_SECTIONS : MAIL_SECTIONS).flatMap((section) => section.entries);

/** The notation's names for keys, as shortcutKey gives them. */
const KEY_NAMES: Record<string, string> = { "↓": "arrowdown", "↑": "arrowup", esc: "escape", del: "delete", space: " " };

/** A character that may need Shift or AltGr to type, which differs by layout: * # ! ? \ and the digits. */
const isSign = (key: string) => /^[!-~]$/.test(key) && !/[a-z]/.test(key);

function chord(key: string, mod: boolean, alt: boolean, shift: boolean): string {
  return `${mod ? "mod+" : ""}${alt ? "alt+" : ""}${shift && !isSign(key) ? "shift+" : ""}${key}`;
}

/** "Mod + Shift + K" as a chord, "1 … 9" as nine of them. */
function chordsOf(combo: string): { chord: string; digit?: number }[] {
  const parts = combo.toLowerCase().split(" + ");
  const name = parts.pop() ?? "";
  const of = (key: string) => chord(key, parts.includes("mod") || parts.includes("ctrl"), parts.includes("alt"), parts.includes("shift"));
  const range = /^(\d) … (\d)$/.exec(name);
  if (!range) return [{ chord: of(KEY_NAMES[name] ?? name) }];
  return Array.from({ length: Number(range[2]) - Number(range[1]) + 1 }, (_, i) => Number(range[1]) + i).map((digit) => ({ chord: of(String(digit)), digit }));
}

const actionsOf = (entry: ShortcutEntry): readonly MailAction[] =>
  entry.action === undefined ? [] : typeof entry.action === "string" ? [entry.action] : entry.action;

/**
 * The keys of a row the page itself runs. The desktop app's own keys belong to its menu in
 * Bulwark's set. Thunderbird's the page takes there as well: a released app without them
 * in its menu has other lines on the same keys.
 */
const pageKeysOf = (entry: ShortcutEntry, keySet: KeySet, host: ShortcutHost, platform: ShortcutPlatform) =>
  keySet === "thunderbird" ? shortcutKeyFor(entry, host, platform) : entry.key;

const tables = new Map<string, Map<string, MailKey>>();

function tableOf(keySet: KeySet, host: ShortcutHost, platform: ShortcutPlatform, mountainView: boolean): Map<string, MailKey> {
  const id = `${keySet} ${host} ${platform} ${mountainView}`;
  const known = tables.get(id);
  if (known) return known;
  const table = new Map<string, MailKey>();
  for (const entry of entriesOf(keySet)) {
    const actions = actionsOf(entry);
    if (actions.length === 0 || (entry.layout && (entry.layout === "mountain-view") !== mountainView)) continue;
    for (const keys of [pageKeysOf(entry, keySet, host, platform), entry.quietKey]) {
      if (!keys) continue;
      keys.split(" / ").forEach((combo, i) => {
        for (const { chord: name, digit } of chordsOf(combo)) table.set(name, { action: actions[i % actions.length], digit, exact: entry.exact });
      });
    }
  }
  tables.set(id, table);
  return table;
}

/** Where the app runs, for the keys: a browser, or the desktop app on one system. */
export function shortcutHost(): ShortcutHost {
  return getDesktopBridge() ? currentPlatform() : "browser";
}

type KeyPress = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"> & Partial<Pick<KeyboardEvent, "getModifierState">>;

/** A sign typed with AltGr (\ on a German keyboard) or a Mac's Option: the modifier belongs to the character. */
export function isTypedSign(event: KeyPress, platform: ShortcutPlatform = currentPlatform()): boolean {
  const key = shortcutKey(event);
  if (!isSign(key) || /\d/.test(key)) return false;
  return !!event.getModifierState?.("AltGraph") || (platform === "mac" && event.altKey && !event.ctrlKey && !event.metaKey);
}

/** What a key press does in Mail under a set of keys, or null. */
export function findMailKey(event: KeyPress, keySet: KeySet, mountainView = false): MailKey | null {
  const platform = currentPlatform();
  const table = tableOf(keySet, shortcutHost(), platform, mountainView);
  const key = shortcutKey(event);
  const mod = event.ctrlKey || event.metaKey;
  if (keySet === "thunderbird") {
    const typed = isTypedSign(event, platform);
    return table.get(chord(key, mod && !typed, event.altKey && !typed, event.shiftKey)) ?? null;
  }
  // Ctrl + A takes any other modifier along; the rest none but Shift, which only matters
  // where a key has a meaning of its own with it.
  const alt = event.altKey && !mod;
  const exact = table.get(chord(key, mod, alt, event.shiftKey));
  if (exact || !event.shiftKey) return exact ?? null;
  const plain = table.get(chord(key, mod, alt, false));
  return plain && !plain.exact ? plain : null;
}

/** The key to show for an action, in the notation of lib/shortcut-keys: the first one listed. */
export function mailKeyHint(action: MailAction, keySet: KeySet): string | undefined {
  for (const entry of entriesOf(keySet)) {
    const at = actionsOf(entry).indexOf(action);
    if (at < 0) continue;
    const keys = pageKeysOf(entry, keySet, shortcutHost(), currentPlatform());
    if (keys) return keys.split(" / ")[at];
  }
  return undefined;
}

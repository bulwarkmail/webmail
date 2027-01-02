"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, ChevronUp, X } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { SearchField } from "@/components/ui/search-field";
import { isDesktopApp } from "@/lib/desktop/bridge";
import { isComposingKey } from "@/lib/composing-key";
import { clearMatches, findInMessage, showMatches } from "@/lib/find-in-message";
import { isAppShortcutBlocked, isMailCovered, shortcutKey } from "@/lib/keyboard";
import { useSettingsStore } from "@/stores/settings-store";

/** The message on screen: in the focused tab in Pro, the only one elsewhere. */
function shownMessage(): HTMLElement | null {
  const panes = Array.from(document.querySelectorAll<HTMLElement>("[data-reader-scroll]")).filter((el) => !el.closest('[hidden], [inert], [aria-hidden="true"]'));
  return panes.find((el) => el.closest("[data-pro-tab-focused]")) ?? panes[0] ?? null;
}

/**
 * Ctrl+F in a message under Thunderbird's keys, in the desktop app: it has no find of its
 * own, as a browser does. F3 and Ctrl+G go on, with Shift back.
 */
export function FindInMessageHost() {
  const t = useTranslations("key_sets");
  const enabled = useSettingsStore((s) => s.keySet === "thunderbird");
  const [message, setMessage] = useState<HTMLElement | null>(null);
  const [query, setQuery] = useState("");
  const [place, setPlace] = useState({ at: 0, of: 0 });
  const inputRef = useRef<HTMLInputElement>(null);

  // Searched again at each step: the body may have loaded or changed since.
  const go = (text: string, step: 1 | -1 | 0) => {
    const matches = message ? findInMessage(message, text) : [];
    const at = matches.length === 0 ? 0 : step === 0 ? 1 : ((place.at - 1 + step + matches.length) % matches.length) + 1;
    setPlace({ at, of: matches.length });
    showMatches(matches, at - 1);
  };
  const goRef = useRef(go);
  goRef.current = go;
  const queryRef = useRef(query);
  queryRef.current = query;

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isDesktopApp() || event.altKey) return;
      const mod = event.ctrlKey || event.metaKey;
      const key = shortcutKey(event);
      const inBar = event.target === inputRef.current;
      if (mod && key === "f" && !event.shiftKey) {
        if (!inBar && (isAppShortcutBlocked(event) || isMailCovered())) return;
        event.preventDefault();
        const shown = shownMessage();
        if (!shown) return;
        setMessage(shown);
        inputRef.current?.select();
        inputRef.current?.focus();
      } else if ((key === "f3" && !mod) || (mod && key === "g")) {
        if (!inputRef.current || (!inBar && (isAppShortcutBlocked(event) || isMailCovered()))) return;
        event.preventDefault();
        goRef.current(queryRef.current, event.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);

  if (!enabled || !message?.isConnected) return null;
  const box = message.getBoundingClientRect();
  const close = () => { clearMatches(); setMessage(null); setPlace({ at: 0, of: 0 }); };
  return (
    <div
      role="search"
      data-find-bar=""
      className="fixed z-40 flex items-center gap-1 border-b border-border bg-background px-2 py-1"
      style={{ top: box.top, left: box.left, width: box.width }}
    >
      <SearchField
        ref={inputRef}
        autoFocus
        label={t("find")}
        value={query}
        onChange={(event) => { setQuery(event.target.value); go(event.target.value, 0); }}
        onKeyDown={(event) => {
          if (isComposingKey(event)) return;
          if (event.key === "Enter") { event.preventDefault(); go(query, event.shiftKey ? -1 : 1); }
          else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
        }}
        wrapperClassName="relative w-64"
        className="h-8"
      />
      <span role="status" data-find-count="" className="px-2 text-xs text-muted-foreground">
        {query && (place.of > 0 ? t("find_place", place) : t("find_none"))}
      </span>
      <IconButton label={t("find_previous")} disabled={place.of === 0} onClick={() => go(query, -1)}><ChevronUp /></IconButton>
      <IconButton label={t("find_next")} disabled={place.of === 0} onClick={() => go(query, 1)}><ChevronDown /></IconButton>
      <IconButton label={t("find_close")} className="ms-auto" onClick={close}><X /></IconButton>
    </div>
  );
}

"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, ChevronUp } from "@/components/icons";
import { cn } from "@/lib/cn";
import { formatDate } from "@/lib/date-format";

/** The message a docked reply answers, as its folded line shows it. */
export interface DockedMessage {
  /** Who wrote it: the name, or the address without one. */
  sender: string;
  /** Its first words, or its subject when there are none. */
  text: string;
  receivedAt?: string | null;
}

/**
 * A reply or forward opened under its message takes the reading pane below
 * the reader's toolbar and subject (compose-12). The message folds to one
 * line, who wrote it, its first words and when, which opens the message
 * again; the reply then folds to a bar at the pane's foot that brings it
 * back. The composer stays mounted all along, with its text and its undo
 * history. Sending or discarding the reply closes the dock, and the message
 * is back as it was.
 *
 * Before, the reply shared the pane with the message, 60 % to 40 % behind a
 * divider, and both were cut short (mail-p2-2, compose-p2-4, inline-reply).
 */
export function ReplyDock({ message, children }: { message: DockedMessage; children: ReactNode }) {
  const t = useTranslations("mail_p2_conv");
  const ref = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [paneHeight, setPaneHeight] = useState(0);
  // The reader's toolbar and subject above its scrolling part: they stay in sight.
  const [readerChrome, setReaderChrome] = useState(0);
  const [showMessage, setShowMessage] = useState(false);
  // The line and the bar swap places: the focus follows to the one now shown.
  const toggled = useRef(false);

  useLayoutEffect(() => {
    const pane = ref.current?.parentElement;
    if (!pane) return;
    const measure = () => {
      const paneBox = pane.getBoundingClientRect();
      setPaneHeight(Math.round(paneBox.height));
      const scroll = pane.querySelector<HTMLElement>("[data-reader-scroll]");
      setReaderChrome(scroll ? Math.max(0, Math.round(scroll.getBoundingClientRect().top - paneBox.top)) : 0);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(pane);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!toggled.current) return;
    toggled.current = false;
    toggleRef.current?.focus();
  }, [showMessage]);

  const toggle = () => {
    toggled.current = true;
    setShowMessage((shown) => !shown);
  };
  const date = message.receivedAt ? formatDate(message.receivedAt) : "";

  return (
    <div
      ref={ref}
      data-reply-dock=""
      data-dock-message-shown={showMessage ? "" : undefined}
      className="relative flex min-h-0 shrink-0 flex-col border-t border-border bg-background"
      style={showMessage ? undefined : { height: Math.max(paneHeight - readerChrome, 0) }}
    >
      {showMessage ? (
        <button
          ref={toggleRef}
          type="button"
          onClick={toggle}
          aria-expanded
          data-dock-back=""
          className="flex shrink-0 items-center gap-2 px-4 h-11 text-sm text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <ChevronUp className="h-4 w-4 shrink-0" />
          <span className="truncate">{t("back_to_reply")}</span>
        </button>
      ) : (
        <button
          ref={toggleRef}
          type="button"
          onClick={toggle}
          aria-expanded={false}
          title={t("show_message")}
          data-dock-message=""
          className="flex shrink-0 items-center gap-3 border-b border-border px-4 h-11 text-sm text-start hover:bg-muted transition-colors"
        >
          <span dir="auto" className="shrink-0 max-w-[40%] truncate font-semibold text-foreground">{message.sender}</span>
          <span dir="auto" className="min-w-0 flex-1 truncate text-muted-foreground">{message.text}</span>
          {date && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{date}</span>}
          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
        </button>
      )}
      {/* Folded, the composer stays mounted, with its text and its undo history. */}
      <div className={cn("flex min-h-0 flex-1 flex-col", showMessage && "hidden")}>
        {children}
      </div>
    </div>
  );
}

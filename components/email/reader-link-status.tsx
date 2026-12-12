"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { frameWebAddress, HELD_LINKS } from "@/lib/email-frame-links";
import { copyWithToast } from "@/lib/clipboard";

export interface WiredFrame {
  iframe: HTMLIFrameElement;
  doc: Document;
  mode: "listener" | "routed";
  srcDoc: string;
}

function destination(target: EventTarget | null) {
  return frameWebAddress((target as Element | null)?.closest?.(`a[href],area[href],${HELD_LINKS}`));
}

/** The address belongs to the reader, outside the sender's styles and scroll area. */
export function ReaderLinkStatus({ frame }: { frame: WiredFrame }) {
  const { iframe, doc, mode } = frame;
  const [address, setAddress] = useState<string | null>(null);
  const copy = useRef<HTMLButtonElement>(null);
  const t = useTranslations("email_viewer");
  const tLink = useTranslations("deep_link");
  useLayoutEffect(() => {
    if (mode === "routed") {
      // WebKit skips even the parent's listeners in this sandbox. Read the
      // link from the parent, leaving time to reach the parent's Copy button.
      let until = 0;
      const timer = window.setInterval(() => {
        if (iframe.contentDocument !== doc) return;
        const hovered = iframe.matches(":hover") && doc.querySelector("a:hover,area:hover");
        const focused = document.activeElement === iframe && doc.activeElement;
        const next = frameWebAddress(hovered || focused || null);
        if (next) until = Date.now() + 1500;
        if (next || (Date.now() > until && !copy.current?.matches(":hover,:focus"))) setAddress(next);
      }, 120);
      return () => window.clearInterval(timer);
    }
    let hover: string | null = null;
    let focus: string | null = null;
    const mouse = (event: MouseEvent) => {
      hover = destination(event.type === "mouseover" ? event.target : event.relatedTarget);
      setAddress(hover ?? focus);
    };
    const keyboard = (event: FocusEvent) => {
      focus = event.type === "focusin" ? destination(event.target) : null;
      setAddress(focus ?? hover);
    };
    doc.addEventListener("mouseover", mouse);
    doc.addEventListener("mouseout", mouse);
    doc.addEventListener("focusin", keyboard);
    doc.addEventListener("focusout", keyboard);
    return () => {
      doc.removeEventListener("mouseover", mouse);
      doc.removeEventListener("mouseout", mouse);
      doc.removeEventListener("focusin", keyboard);
      doc.removeEventListener("focusout", keyboard);
    };
  }, [doc, iframe, mode]);

  if (!address) return null;
  // Keep the host ahead of any long path. User info can resemble a host
  // and push the destination off screen. Copy still uses the full URL.
  const display = address.replace(/^(https?:\/\/)[^/]*@/, "$1…@");
  const tail = Math.min(16, Math.floor(display.length / 3));
  const pane = iframe.closest("[data-reader-pane]");
  return createPortal(
    <div className={`pointer-events-none inset-x-0 bottom-0 z-30 flex items-center bg-background text-foreground border-t border-border px-2 py-1 text-xs print:hidden ${pane ? "absolute" : "fixed"}`}>
      <span role="status" dir="ltr" className="flex flex-1 min-w-0 font-mono">
        <span className="truncate">{display.slice(0, -tail)}</span>
        <span className="flex justify-end shrink-0 max-w-[30%] overflow-hidden"><span className="shrink-0">{display.slice(-tail)}</span></span>
      </span>
      {mode === "routed" && <button type="button" ref={copy} className="pointer-events-auto ms-2 text-primary" onClick={() =>
        void copyWithToast(address, { copied: tLink("copied"), failed: tLink("copy_failed") })
      }>{t("copy_link_address")}</button>}
    </div>,
    pane ?? iframe.ownerDocument.body,
  );
}

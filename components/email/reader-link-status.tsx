"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { frameWebAddress, HELD_LINKS, splitFrameWebAddress } from "@/lib/email-frame-links";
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

  const parts = address && splitFrameWebAddress(address);
  const pane = iframe.closest("[data-reader-pane]");
  // Mount an empty live region before the first link receives focus.
  return createPortal(
    <div className={address ? `pointer-events-none inset-x-0 bottom-0 z-30 flex items-center bg-background text-foreground border-t border-border px-2 py-1 text-xs print:hidden ${pane ? "absolute" : "fixed"}` : "sr-only"}>
      <span role="status" dir="ltr" className="flex flex-1 min-w-0 font-mono">
        {parts && <>
          {/* Clip the host from the left so its domain stays visible. Only
              the clipping box is RTL. The address itself reads left to right. */}
          <span dir="rtl" className="truncate shrink-0 max-w-full"><bdi dir="ltr">{parts.authority}</bdi></span>
          <span className="flex min-w-0 flex-1 overflow-hidden">
            <span className="truncate">{parts.path}</span>
            <span className="flex justify-end shrink-0 max-w-[30%] overflow-hidden"><span className="shrink-0">{parts.tail}</span></span>
          </span>
        </>}
      </span>
      {address && mode === "routed" && <button type="button" ref={copy} className="pointer-events-auto ms-2 max-w-[40%] break-words text-primary" onClick={() =>
        void copyWithToast(address, { copied: tLink("copied"), failed: tLink("copy_failed") })
      }>{t("copy_link_address")}</button>}
    </div>,
    pane ?? iframe.ownerDocument.body,
  );
}

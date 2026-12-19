"use client";

import { useEffect } from "react";
import { clearBootReaderSizes, writeMailViewShape } from "@/lib/boot-skeleton/hints";

/** What stands before the body after the sender's block. */
const AFTER_SENDER = "[data-reader-security-warnings], [data-reader-attachments-strip], [data-reader-notices]";

/**
 * The heights of the open message's blocks: the subject block, the sender's
 * block, what follows it before the body (warnings, attachments, notices) and
 * the reply box under the body. Null while the reader is not laid out.
 */
export function measureReaderShape(pane: HTMLElement): [number, number, number, number] | null {
  const subject = pane.querySelector<HTMLElement>("[data-reader-subject]");
  const scroll = pane.querySelector<HTMLElement>("[data-reader-scroll]");
  const body = pane.querySelector<HTMLElement>("[data-reader-body]");
  if (!subject || !scroll || !body) return null;
  const scrollTop = scroll.getBoundingClientRect().top - scroll.scrollTop;
  const beforeBody = body.getBoundingClientRect().top - scrollTop;
  if (scroll.clientHeight <= 0 || beforeBody < 0) return null;
  const next = scroll.querySelector<HTMLElement>(AFTER_SENDER);
  const sender = next ? Math.min(beforeBody, Math.max(0, next.getBoundingClientRect().top - scrollTop)) : beforeBody;
  const reply = pane.querySelector<HTMLElement>("[data-quick-reply-box]");
  return [
    Math.round(subject.getBoundingClientRect().height),
    Math.round(sender),
    Math.round(beforeBody - sender),
    Math.round(reply ? reply.getBoundingClientRect().height : 0),
  ];
}

/**
 * Leaves the next load of this address the heights of the open message's
 * blocks, so the page skeleton draws them as tall as they are
 * (lib/boot-skeleton/hints.ts, MailViewShape), and keeps them current as
 * rows come and go. `shown` is false until the message itself is drawn.
 * Once it is, the sizes the page was started with are dropped: they were
 * this address's, and the next message's skeleton has its own.
 */
export function useReaderShapeHint(pane: HTMLElement | null, shown: boolean, messageKey: string | null): void {
  useEffect(() => {
    if (!pane || !shown || !messageKey || typeof ResizeObserver === "undefined") return;
    clearBootReaderSizes();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const measure = () => {
      timer = null;
      const reader = measureReaderShape(pane);
      if (reader) writeMailViewShape({ reader });
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(measure, 400);
    };
    // The body and the subject block change size when a row above or inside
    // them comes or goes; the pane's children change when the reply box does.
    const observer = new ResizeObserver(schedule);
    for (const el of pane.querySelectorAll("[data-reader-subject], [data-reader-body], [data-reader-scroll]")) observer.observe(el);
    const mutations = typeof MutationObserver === "undefined" ? null : new MutationObserver(schedule);
    mutations?.observe(pane, { childList: true, subtree: false });
    schedule();
    return () => {
      observer.disconnect();
      mutations?.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [pane, shown, messageKey]);
}

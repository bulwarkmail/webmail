"use client";

import { useMemo } from "react";
import { sanitizePlainTextRenderedHtml } from "@/lib/email-sanitization";
import { plainTextToSafeHtml } from "@/lib/email-text";
import { gateLinkClick } from "@/lib/plugin-hook-result";

interface LinkifiedTextProps {
  /** Plain text, as stored on the object (no markup is interpreted). */
  text: string;
  className?: string;
}

/**
 * Plain text rendered with its http(s) URLs turned into real links.
 *
 * Meeting invitations carry the join URL in the event description (Teams,
 * Meet, Zoom and the iTIP fallbacks all do), so a text-only render leaves the
 * one actionable thing in the event un-clickable: the reader has to select the
 * URL by hand, and it usually wraps across lines.
 *
 * Same pipeline as a plain-text mail body: `plainTextToSafeHtml` escapes the
 * whole string and emits nothing but `<a href="http(s)://...">`, then
 * `sanitizePlainTextRenderedHtml` re-checks the result. That second pass is
 * defense in depth - unlike message bodies this renders into the main
 * document, not the sandboxed iframe. A click or middle-click on a link goes
 * through the plugins' link check (onBeforeExternalLink) like a link in a
 * message.
 */
export function LinkifiedText({ text, className }: LinkifiedTextProps) {
  const html = useMemo(
    () => sanitizePlainTextRenderedHtml(plainTextToSafeHtml(text, "text-primary hover:underline")),
    [text],
  );

  return <span className={className} onClick={gateLinkClick} onAuxClick={gateLinkClick} dangerouslySetInnerHTML={{ __html: html }} />;
}

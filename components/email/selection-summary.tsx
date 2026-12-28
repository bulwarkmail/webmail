"use client";

import { useMemo, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/cn";
import { formatDate } from "@/lib/date-format";
import { emailListDate } from "@/lib/email-date";
import type { Email } from "@/lib/jmap/types";
import { cleanMailListPreview } from "@/lib/mail-list-preview";
import { shownSender } from "@/lib/sender-name";
import { emailKeyFor, threadKeyFor } from "@/lib/thread-utils";

/** More lines than anybody reads through; the rest is counted. */
export const SUMMARY_LINES = 100;

export interface SummaryLine {
  /** The conversation's newest selected message, or the message itself. */
  email: Email;
  /** How many selected messages the line stands for. */
  count: number;
}

const time = (email: Email) => Date.parse(emailListDate(email)) || 0;

/**
 * The lines of a selection, newest first: a conversation is one line, as in the list.
 * With conversations off, or only one of them selected, every message has its own.
 */
export function selectionSummaryLines(emails: readonly Email[], disableThreading: boolean): SummaryLine[] {
  const sorted = [...emails].sort((a, b) => time(b) - time(a));
  const byThread = new Map<string, SummaryLine>();
  for (const email of sorted) {
    const line = byThread.get(threadKeyFor(email));
    if (line) line.count += 1;
    else byThread.set(threadKeyFor(email), { email, count: 1 });
  }
  return disableThreading || byThread.size === 1 ? sorted.map((email) => ({ email, count: 1 })) : [...byThread.values()];
}

/** The selected messages in the reading pane, under the actions for them; a click opens that one alone. */
export function SelectionSummary({ emails, disableThreading, recipients, onOpen, children }: {
  emails: Email[];
  disableThreading: boolean;
  /** Sent and Drafts: whom the mail goes to, as their list shows. */
  recipients: boolean;
  onOpen: (email: Email) => void;
  /** What the pane has for a selection without the list of it. */
  children: ReactNode;
}) {
  const t = useTranslations("mail_parts");
  const tViewer = useTranslations("email_viewer");
  const lines = useMemo(() => selectionSummaryLines(emails, disableThreading), [emails, disableThreading]);
  return (
    <div data-selection-summary="">
      {children}
      <ul className="mx-auto mt-6 w-full max-w-3xl px-4 text-start" data-selection-summary-list="">
        {lines.slice(0, SUMMARY_LINES).map(({ email, count }) => {
          const people = recipients && email.to?.length ? email.to : email.from;
          const names = people?.map((person) => shownSender(person)).map((person) => person?.name || person?.email).filter(Boolean).join(", ");
          const unread = !email.keywords?.$seen;
          return (
            <li key={emailKeyFor(email)} className="border-t border-border">
              <button
                type="button"
                onClick={() => onOpen(email)}
                data-selection-summary-line=""
                data-unread={unread ? "" : undefined}
                className="block w-full px-2 py-2 text-sm outline-none transition-colors hover:bg-muted/50 focus-visible:bg-muted"
              >
                <span className="flex items-baseline gap-2">
                  <span dir="auto" className={cn("min-w-0 truncate text-start", unread ? "font-semibold" : "font-medium")} data-selection-summary-sender="">
                    {names || tViewer("unknown_sender")}
                  </span>
                  {count > 1 && <span className="shrink-0 text-xs tabular-nums text-muted-foreground" data-selection-summary-count="">{count}</span>}
                  <time dateTime={emailListDate(email)} className="ms-auto shrink-0 text-xs text-muted-foreground" data-selection-summary-date="">
                    {formatDate(emailListDate(email))}
                  </time>
                </span>
                <span dir="auto" className={cn("block truncate text-start", unread && "font-semibold")} data-selection-summary-subject="">
                  {email.subject || tViewer("no_subject")}
                </span>
                <span dir="auto" className="block truncate text-start text-muted-foreground" data-selection-summary-preview="">
                  {cleanMailListPreview(email.preview)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {lines.length > SUMMARY_LINES && (
        <p className="mx-auto w-full max-w-3xl px-6 py-2 text-start text-sm text-muted-foreground" data-selection-summary-more="">
          {t("selection_more", { count: lines.length - SUMMARY_LINES })}
        </p>
      )}
    </div>
  );
}

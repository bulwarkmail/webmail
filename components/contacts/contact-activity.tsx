"use client";

import { useEffect, useState } from "react";
import { useTranslations, useFormatter } from "next-intl";
import { format as formatDate, parseISO } from "date-fns";
import { Loader2 } from "@/components/icons";
import { useRouter } from "@/i18n/navigation";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { buildUnifiedAccountClients, buildTagViewAccountClients, unifiedScopeOptions } from "@/stores/email/account-clients";
import { advancedSearchAcrossAccounts } from "@/lib/unified-mailbox";
import { displayText } from "@/lib/bidi";
import { useCalendarStore } from "@/stores/calendar-store";
import { useSettingsStore } from "@/stores/settings-store";
import { Avatar } from "@/components/ui/avatar";
import { cleanMailListPreview } from "@/lib/mail-list-preview";
import { shownSenderName } from "@/lib/sender-name";
import { emailDisplayDate } from "@/lib/email-date";
import { getEventStartDate } from "@/lib/calendar-utils";
import { useDisplayDateFormatter } from "@/hooks/use-display-date-formatter";
import { Section } from "./contact-detail";
import type { ContactCard, Email, CalendarEvent } from "@/lib/jmap/types";

const EMAIL_LIMIT = 5;
const EVENT_LIMIT = 5;
const EVENT_LOOKAHEAD_DAYS = 365;

interface ContactActivityProps {
  contact: ContactCard;
}

function getContactEmails(contact: ContactCard): string[] {
  if (!contact.emails) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const e of Object.values(contact.emails)) {
    const addr = e.address?.trim().toLowerCase();
    if (addr && !seen.has(addr)) {
      seen.add(addr);
      result.push(addr);
    }
  }
  return result;
}

function buildEmailFilter(addresses: string[]): Record<string, unknown> {
  const conditions: Record<string, unknown>[] = [];
  for (const addr of addresses) {
    conditions.push({ from: addr });
    conditions.push({ to: addr });
  }
  if (conditions.length === 1) return conditions[0];
  return { operator: "OR", conditions };
}

function eventInvolvesContact(event: CalendarEvent, addresses: Set<string>): boolean {
  if (event.participants) {
    for (const p of Object.values(event.participants)) {
      const email = p.email?.trim().toLowerCase();
      if (email && addresses.has(email)) return true;
      if (p.sendTo) {
        for (const target of Object.values(p.sendTo)) {
          const m = typeof target === "string" ? target.match(/mailto:(.+)/i) : null;
          if (m && addresses.has(m[1].trim().toLowerCase())) return true;
        }
      }
    }
  }
  if (event.organizerCalendarAddress) {
    const m = event.organizerCalendarAddress.match(/mailto:(.+)/i);
    const org = m ? m[1].trim().toLowerCase() : event.organizerCalendarAddress.trim().toLowerCase();
    if (addresses.has(org)) return true;
  }
  return false;
}

function getEmailSender(email: Email): { name: string; address: string } {
  const from = email.from?.[0];
  return {
    name: shownSenderName(from?.name, from?.email) || from?.email || "",
    address: from?.email || "",
  };
}

function groupEventsByDate(events: CalendarEvent[]): Map<string, CalendarEvent[]> {
  const groups = new Map<string, CalendarEvent[]>();
  for (const e of events) {
    const d = getEventStartDate(e);
    const key = isNaN(d.getTime()) ? e.start : formatDate(d, "yyyy-MM-dd");
    const arr = groups.get(key) || [];
    arr.push(e);
    groups.set(key, arr);
  }
  return groups;
}

export function ContactActivity({ contact }: ContactActivityProps) {
  const t = useTranslations("contacts.activity");
  const format = useFormatter();
  const displayFormat = useDisplayDateFormatter();
  const router = useRouter();
  const client = useAuthStore((s) => s.client);
  const selectEmail = useEmailStore((s) => s.selectEmail);
  // Shared/group mailboxes load after the contact card can open: re-run the
  // search when they arrive so their messages are not missed.
  const mailboxCount = useEmailStore((s) => s.mailboxes.length);
  // The same accounts the unified mailbox merges (Settings › Account › Multiple
  // accounts): re-run when those choices change.
  const includeGroupInUnified = useSettingsStore((s) => s.includeGroupInUnified);
  const unifiedExcluded = useSettingsStore((s) => s.unifiedExcludedSharedAccounts);
  const unifiedCrossAccount = useSettingsStore((s) => s.unifiedCrossAccount);
  const setSelectedEventId = useCalendarStore((s) => s.setSelectedEventId);
  const setSelectedDate = useCalendarStore((s) => s.setSelectedDate);
  const timeFormat = useSettingsStore((s) => s.timeFormat);

  const [emails, setEmails] = useState<Email[] | null>(null);
  // Label of the shared/other account a listed message comes from, by JMAP account id.
  const [otherAccountLabels, setOtherAccountLabels] = useState<Record<string, string>>({});
  const [events, setEvents] = useState<CalendarEvent[] | null>(null);
  const [emailsLoading, setEmailsLoading] = useState(false);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [emailsError, setEmailsError] = useState(false);
  const [eventsError, setEventsError] = useState(false);

  const addresses = getContactEmails(contact);
  const addressKey = addresses.join(",");

  useEffect(() => {
    if (!client || addresses.length === 0) {
      setEmails([]);
      return;
    }
    let cancelled = false;
    setEmailsLoading(true);
    setEmailsError(false);
    // Search the accounts the unified mailbox merges: the own account plus the
    // shared/group mailboxes the user keeps in it ("Include group mailboxes",
    // and the per-mailbox list), so mail with this contact that sits in a
    // shared mailbox shows up too, and a mailbox left out of the unified
    // mailbox stays out here as well.
    buildUnifiedAccountClients(unifiedScopeOptions())
      .then((unified) => {
        // No login registered for the unified scope (e.g. a single session):
        // fall back to the own account, as before.
        const accounts = unified.length > 0
          ? unified
          : buildTagViewAccountClients(useEmailStore.getState, client).filter((a) => !a.isShared);
        const own = accounts.find((a) => !a.isShared && a.client === client);
        // Messages are stamped with their account's `accountId`; label every
        // account but the one being viewed.
        const labels: Record<string, string> = {};
        for (const a of accounts) {
          if (a !== own) labels[a.accountId] = a.accountLabel;
        }
        if (!cancelled) setOtherAccountLabels(labels);
        return advancedSearchAcrossAccounts(accounts, buildEmailFilter(addresses), EMAIL_LIMIT, 0);
      })
      .then((res) => {
        if (cancelled) return;
        // Every account failed: report it; a partial failure still shows the rest.
        if (res.emails.length === 0 && res.errors.size > 0) {
          setEmailsError(true);
          setEmails([]);
          return;
        }
        setEmails(res.emails.slice(0, EMAIL_LIMIT));
      })
      .catch(() => {
        if (cancelled) return;
        setEmailsError(true);
        setEmails([]);
      })
      .finally(() => {
        if (!cancelled) setEmailsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client, addressKey, mailboxCount, includeGroupInUnified, unifiedExcluded, unifiedCrossAccount]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!client || addresses.length === 0) {
      setEvents([]);
      return;
    }
    let cancelled = false;
    setEventsLoading(true);
    setEventsError(false);
    const now = new Date();
    const before = new Date(now.getTime() + EVENT_LOOKAHEAD_DAYS * 24 * 60 * 60 * 1000);
    const addrSet = new Set(addresses);
    client
      .queryAllCalendarEvents(
        { after: now.toISOString(), before: before.toISOString() },
        [{ property: "start", isAscending: true }],
        500,
      )
      .then((all) => {
        if (cancelled) return;
        const matching = all
          .filter((e) => eventInvolvesContact(e, addrSet))
          .sort((a, b) => getEventStartDate(a).getTime() - getEventStartDate(b).getTime())
          .slice(0, EVENT_LIMIT);
        setEvents(matching);
      })
      .catch(() => {
        if (cancelled) return;
        setEventsError(true);
        setEvents([]);
      })
      .finally(() => {
        if (!cancelled) setEventsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client, addressKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (addresses.length === 0) return null;

  const handleOpenEmail = (email: Email) => {
    selectEmail(email);
    router.push("/");
  };

  const handleOpenEvent = (event: CalendarEvent) => {
    const start = getEventStartDate(event);
    if (!isNaN(start.getTime())) setSelectedDate(start);
    setSelectedEventId(event.id);
    router.push("/calendar");
  };

  const formatEmailDate = (dateStr: string) => {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    const now = new Date();
    const sameYear = d.getFullYear() === now.getFullYear();
    return format.dateTime(d, sameYear
      ? { month: "short", day: "numeric" }
      : { year: "numeric", month: "short", day: "numeric" });
  };

  const formatEventTime = (event: CalendarEvent) => {
    if (event.showWithoutTime) return t("all_day");
    const d = getEventStartDate(event);
    if (isNaN(d.getTime())) return "";
    // The app's 12- or 24-hour setting, not the language's own (#1616).
    return displayFormat.dateTime(d, { hour: "numeric", minute: "2-digit", hour12: timeFormat === "12h" });
  };

  const formatEventDateHeader = (isoDate: string) => {
    const d = parseISO(isoDate);
    if (isNaN(d.getTime())) return isoDate;
    const now = new Date();
    const sameYear = d.getFullYear() === now.getFullYear();
    return displayFormat.dateTime(d, sameYear
      ? { weekday: "long", month: "long", day: "numeric" }
      : { weekday: "long", year: "numeric", month: "long", day: "numeric" });
  };

  const eventGroups = events ? Array.from(groupEventsByDate(events).entries()) : [];

  return (
    <div className="grid grid-cols-1 @xl:grid-cols-2 @xl:gap-x-8">
      <Section title={t("recent_emails")}>
        {emailsLoading ? (
          <LoadingRow />
        ) : emailsError ? (
          <p className="text-sm text-muted-foreground">{t("load_failed")}</p>
        ) : !emails || emails.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("no_emails")}</p>
        ) : (
          <div className="-mx-2">
            {emails.map((email) => {
              const sender = getEmailSender(email);
              return (
                <button
                  key={email.id}
                  type="button"
                  onClick={() => handleOpenEmail(email)}
                  className="w-full text-start flex items-start gap-3 px-2 py-2 rounded-md hover:bg-muted/60 transition-colors touch-manipulation"
                >
                  <Avatar name={sender.name} email={sender.address} size="sm" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-sm font-medium truncate" title={sender.name || undefined}>
                        {sender.name || t("unknown_sender")}
                      </span>
                      <span className="text-xs text-muted-foreground flex-shrink-0">
                        {formatEmailDate(emailDisplayDate(email))}
                      </span>
                    </div>
                    <div className="text-sm truncate" title={displayText(email.subject) || undefined}>
                      {displayText(email.subject) || t("no_subject")}
                    </div>
                    {email.accountId && otherAccountLabels[email.accountId] && (
                      <p className="text-xs text-muted-foreground truncate" data-testid="contact-email-account">
                        {otherAccountLabels[email.accountId]}
                      </p>
                    )}
                    {cleanMailListPreview(email.preview) && (
                      <p className="text-xs text-muted-foreground truncate mt-0.5">
                        {cleanMailListPreview(email.preview)}
                      </p>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </Section>

      <Section title={t("upcoming_events")}>
        {eventsLoading ? (
          <LoadingRow />
        ) : eventsError ? (
          <p className="text-sm text-muted-foreground">{t("load_failed")}</p>
        ) : !events || events.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("no_events")}</p>
        ) : (
          <div className="space-y-4">
            {eventGroups.map(([dateKey, group]) => (
              <div key={dateKey}>
                <div className="text-xs font-medium text-muted-foreground mb-1.5">
                  {formatEventDateHeader(dateKey)}
                </div>
                <div className="-mx-2">
                  {group.map((event) => (
                    <button
                      key={event.id}
                      type="button"
                      onClick={() => handleOpenEvent(event)}
                      className="w-full text-start flex items-baseline gap-3 px-2 py-2 rounded-md hover:bg-muted/60 transition-colors touch-manipulation"
                    >
                      <span className="text-xs text-muted-foreground tabular-nums w-20 flex-shrink-0">
                        {formatEventTime(event)}
                      </span>
                      <span className="text-sm truncate flex-1 min-w-0" title={event.title || undefined}>
                        {event.title || t("no_title")}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}

function LoadingRow() {
  return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2 className="w-4 h-4 animate-spin" />
    </div>
  );
}

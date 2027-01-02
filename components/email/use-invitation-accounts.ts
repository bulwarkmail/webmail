"use client";

import { useMemo, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import type { CalendarEvent, Email } from "@/lib/jmap/types";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { readSource } from "@/stores/email/routing";
import { useCalendarStore } from "@/stores/calendar-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useInternalMailDomains } from "@/components/email/external-sender-chip";
import { useAccountOwner } from "@/components/calendar/answer-bars";
import { cachedIdentitiesForAccount } from "@/hooks/use-pro-multi-account-identities";
import { resolveTimeZone } from "@/lib/timezone";
import { calendarAddressKey } from "@/lib/calendar-address";
import { takesEvents } from "@/lib/calendar-targets";
import { inInvitationAccount } from "@/lib/invitation-update";

/**
 * Who the invitation is read and answered for: the login the message is
 * reachable from and the account its blob is in, the addresses that pick
 * the user's participant, a shared or group account answered as itself,
 * and the calendar store of the active login it is acted on in.
 */
export function useInvitationAccounts({ email }: {
  email: Email;
}) {
  const activeClient = useAuthStore((s) => s.client);
  // Who joins an invitation that doesn't list the user (a forwarded one).
  const primaryIdentity = useAuthStore((s) => s.primaryIdentity);
  const ownIdentities = useAuthStore((s) => s.identities);
  const getClientForAccount = useAuthStore((s) => s.getClientForAccount);
  const activeLocalAccountId = useAuthStore((s) => s.activeAccountId);
  const viewingAccountId = useEmailStore((s) => s.viewingAccountId);
  const selectedMailboxId = useEmailStore((s) => s.selectedMailbox);
  const viewMailboxes = useEmailStore((s) => (
    s.viewingAccountId ? (s.accountMailboxes[s.viewingAccountId] ?? s.mailboxes) : s.mailboxes
  ));
  // Blobs are per-account, so the invitation must be parsed and fetched through
  // the login the message is reachable from - its source stamp in aggregate
  // views, the per-account sidebar's viewing account otherwise - and against its
  // owning JMAP account. Against any other account Stalwart answers
  // CalendarEvent/parse with an error. Never through another login: the same
  // blob id is another file there. (#867)
  // Another folder can be open by now: a message that says where it was read goes by that.
  const from = readSource(email, viewingAccountId);
  const sourceClientId = email.sourceClientAccountId ?? from?.localAccountId ?? viewingAccountId ?? null;
  const parseClient = sourceClientId
    ? getClientForAccount?.(sourceClientId) ?? (sourceClientId === activeLocalAccountId ? activeClient : null)
    : activeClient;
  // The calendar actions (import, RSVP, remove) work on the calendar store,
  // which holds the active login's calendars. An invitation in another
  // login's message belongs in that login's calendar: it is shown, and
  // nothing for it is read from or written to the active login's calendar.
  const otherLogin = !!sourceClientId && parseClient !== activeClient;
  const client = otherLogin ? null : activeClient;
  // An undecorated message opened directly in a shared/group folder (the
  // "Shared" sidebar section) has no source stamp, but its blob lives in the
  // folder owner's account, reached through the viewing client - mirrors
  // resolveViewAccountId in the email store. Otherwise the blob is in the
  // client's own mail account.
  const viewedMailbox = viewMailboxes.find((m) => m.id === selectedMailboxId);
  const sharedOwnerAccountId = from ? from.accountId : viewedMailbox?.isShared ? viewedMailbox.accountId : undefined;
  const blobAccountId = email.sourceAccountId ?? sharedOwnerAccountId ?? parseClient?.getAccountId();
  // Every address the user sends as, primary first: an invite may be
  // addressed to an alias identity (#1283). For a message of another login,
  // that login's addresses as last read.
  const activeIdentityEmails = useAuthStore(useShallow((s) => {
    const emails = [s.primaryIdentity?.email, ...s.identities.map((identity) => identity.email)]
      .filter((address): address is string => Boolean(address))
      .map(calendarAddressKey);
    return Array.from(new Set(emails));
  }));
  const identityEmails = useMemo(() => {
    if (!otherLogin) return activeIdentityEmails;
    const ofLogin = (sourceClientId ? cachedIdentitiesForAccount(sourceClientId) : undefined) ?? [];
    return Array.from(new Set(ofLogin.map((identity) => calendarAddressKey(identity.email)).filter(Boolean)));
  }, [otherLogin, sourceClientId, activeIdentityEmails]);
  // The organisation's other domains, for the message's own account.
  const internalMailDomains = useInternalMailDomains(email.sourceClientAccountId);
  const calendarInvitationParsingEnabled = useSettingsStore((s) => s.calendarInvitationParsingEnabled);
  const storeCalendars = useCalendarStore((s) => s.calendars);
  // An invitation in a group mailbox or in a mailbox another person shared
  // (a delegate reading the boss's mail) is answered in that account's
  // calendar, as that account: as the group without SENT-BY, as the person
  // with SENT-BY naming the user (lib/calendar-delegate.ts). Only for an
  // account of the active login, whose calendars the store holds.
  const mailAccountId = email.sourceAccountId ?? sharedOwnerAccountId ?? null;
  const ownAccountIds = [client?.getAccountId?.(), client?.getCalendarsAccountId?.()];
  const sharedMailAccount = mailAccountId && parseClient === client && !ownAccountIds.includes(mailAccountId)
    ? mailAccountId
    : null;
  const sharedAccountCalendars = sharedMailAccount
    ? storeCalendars.filter((c) => inInvitationAccount(c, activeLocalAccountId, sharedMailAccount) && takesEvents(c, storeCalendars))
    : [];
  const sharedCalendar = sharedAccountCalendars.find((c) => c.isDefault) ?? sharedAccountCalendars[0] ?? null;
  const mailOwner = useAccountOwner(
    client,
    sharedMailAccount,
    sharedCalendar?.accountName ?? (sharedMailAccount ? client?.getAccountInfo?.(sharedMailAccount)?.name : undefined),
  );
  const answerAs = sharedMailAccount && mailOwner ? mailOwner : null;
  // The addresses that pick "your" participant in the invitation.
  const actingEmails = answerAs ? answerAs.emails : identityEmails;
  // Answering for a person (not a group) names the user with SENT-BY.
  // Set below, once the function exists; the parse callback reads it late.
  const loadSharedCopyRef = useRef<(uid: string) => Promise<CalendarEvent | null>>(async () => null);
  const answerOptions = answerAs && !answerAs.isGroup && identityEmails[0]
    ? { sentBy: `mailto:${identityEmails[0]}` }
    : undefined;
  const timeFormat = useSettingsStore((s) => s.timeFormat);
  // The user's zone, as getEffectiveTimeZone resolves it.
  const userTimeZone = resolveTimeZone(useSettingsStore((s) => s.timeZone));
  const { calendars: allCalendars, storeSupportsCalendar, importEvents, rsvpEvent, updateEvent, deleteEvent, events: storeEvents, setSelectedDate } = useCalendarStore(useShallow((state) => ({
    calendars: state.calendars,
    storeSupportsCalendar: state.supportsCalendar,
    importEvents: state.importEvents,
    rsvpEvent: state.rsvpEvent,
    updateEvent: state.updateEvent,
    deleteEvent: state.deleteEvent,
    events: state.events,
    setSelectedDate: state.setSelectedDate,
  })));
  return { actingEmails, activeLocalAccountId, allCalendars, answerOptions, blobAccountId, calendarInvitationParsingEnabled, client, deleteEvent, identityEmails, importEvents, internalMailDomains, loadSharedCopyRef, otherLogin, ownIdentities, parseClient, primaryIdentity, rsvpEvent, setSelectedDate, sharedCalendar, sharedMailAccount, storeEvents, storeSupportsCalendar, timeFormat, updateEvent, userTimeZone };
}

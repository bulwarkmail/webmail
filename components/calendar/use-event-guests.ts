"use client";

import { useCalendarMap } from "./use-grid-days";
import { useState, useCallback, useRef, useMemo } from "react";
import { toast } from "@/stores/toast-store";
import type { ParticipantInputHandle } from "./participant-input";
import { useAccountOwner } from "./answer-bars";
import { eventOrganizer, getUserParticipantId, getParticipantList, getStatusCounts, type OrganizerOnBehalf, userOrganizes } from "@/lib/calendar-participants";
import { canUserRsvp, getEventEditability } from "@/lib/calendar-editability";
import { useAuthStore } from "@/stores/auth-store";
import type { EditorAttendee } from "@/lib/recurrence-series-changes";
import { generateUUID } from "@/lib/uuid";
import { formatFileSize } from "@/lib/file-size";
import { useContactNameResolver } from "@/hooks/use-contact-name-resolver";
import { eventAttachments } from "@/lib/calendar-attachments";
import { attachmentAccount, useEventAttachmentDownload, type PendingAttachment } from "./event-attachments";
import type { editorProps, useEventDisplay } from "@/components/calendar/event-modal";
import type { useEventCalendar } from "@/components/calendar/use-event-fields";
import { calendarAddressKey } from "@/lib/calendar-address";

export function useEventPermissions(
  { event, calendars, currentUserEmails, isSubscriptionCalendar }: ReturnType<typeof editorProps>,
  { seed }: ReturnType<typeof useEventDisplay>,
) {
  // Only the organizer invites: someone else's invitation keeps its
  // attendees as the organizer sent them, and a save of the user's own copy
  // sends no messages. The owner's meeting in a calendar shared with the
  // user is the organizer's copy (userOrganizes).
  const userIsOrganizer = useMemo(() => {
    if (!event?.participants) return true;
    return userOrganizes(event, currentUserEmails);
  }, [event, currentUserEmails]);

  // Gate affordances on calendar rights, not identity (see calendar-editability).
  const calendarsById = useCalendarMap(calendars);
  const editability = useMemo(() => {
    if (!event) return "editable" as const;
    return getEventEditability(event, {
      calendarsById,
      userCalendarAddresses: currentUserEmails,
      isSubscriptionCalendar: isSubscriptionCalendar ?? (() => false),
    });
  }, [event, calendarsById, currentUserEmails, isSubscriptionCalendar]);
  const canEditBody = editability === "editable";
  const rsvpMode = editability === "rsvp-only";

  // A received invite lands in the user's own calendar, resolves to 'editable',
  // and so never reaches the rsvp-only view below.
  const canRsvp = useMemo(() => {
    if (!event) return false;
    return canUserRsvp(event, {
      calendarsById,
      userCalendarAddresses: currentUserEmails,
      isSubscriptionCalendar: isSubscriptionCalendar ?? (() => false),
    });
  }, [event, calendarsById, currentUserEmails, isSubscriptionCalendar]);

  // Bare addresses (the organizer above all — Stalwart drops its display name)
  // render with the contact card's name instead of the raw email.
  const resolveContactName = useContactNameResolver();

  const userParticipantId = useMemo(() => {
    if (!event) return null;
    return getUserParticipantId(event, currentUserEmails);
  }, [event, currentUserEmails]);

  const existingParticipants = useMemo(() => {
    if (!seed) return [];
    return getParticipantList(seed, { resolveName: resolveContactName });
  }, [seed, resolveContactName]);

  const organizerInfo = useMemo(() => {
    if (!event?.participants) return null;
    const organizer = existingParticipants.find(p => p.isOrganizer);
    return organizer ? { name: organizer.name, email: organizer.email } : null;
  }, [event, existingParticipants]);

  return {
    userIsOrganizer, canEditBody, rsvpMode, canRsvp, resolveContactName, userParticipantId,
    existingParticipants, organizerInfo,
  };
}

export function useEventGuests(
  { event, calendars, currentUserEmails }: ReturnType<typeof editorProps>,
  { seed }: ReturnType<typeof useEventDisplay>,
  { userIsOrganizer, existingParticipants }: ReturnType<typeof useEventPermissions>,
  { calendarId }: ReturnType<typeof useEventCalendar>,
) {
  const [isSaving, setIsSaving] = useState(false);
  // Set synchronously, so a second save in the same tick is refused too.
  const savingRef = useRef(false);

  // The attendees the editor opened with: a save for every occurrence of a
  // series applies only those the user added or removed.
  const [initialAttendees] = useState<EditorAttendee[]>(() => {
    if (!seed?.participants) return [];
    // A copy is the user's own event: everyone else is invited, its old
    // organizer too, and the user isn't a guest of it.
    if (!event) {
      const mine = new Set(currentUserEmails.map(calendarAddressKey));
      return existingParticipants.reduce<EditorAttendee[]>((acc, p) => {
        const key = calendarAddressKey(p.email);
        if (!key || mine.has(key)) return acc;
        mine.add(key);
        const kind = seed.participants?.[p.id]?.kind;
        acc.push({ name: p.name, email: p.email.trim(), ...(p.optional ? { optional: true } : {}),
          ...(kind === 'location' || kind === 'resource' ? { kind } : {}) });
        return acc;
      }, []);
    }
    // Never seed the invite list with the organizer or with a repeated address:
    // handleSave writes the organizer separately, so either would round-trip
    // into a duplicate entry every time the event is saved (#731). The
    // organizer is the event's own, or the user for an event without one -
    // not the user as such: a sharee who attends the owner's meeting stays
    // on its list.
    const excluded = new Set<string>();
    const organizerAddress = (event && eventOrganizer(event)?.email) || (userIsOrganizer ? currentUserEmails[0] : '');
    if (organizerAddress) {
      excluded.add(calendarAddressKey(organizerAddress));
    }
    return existingParticipants
      .filter(p => !p.isOrganizer)
      .reduce<EditorAttendee[]>((acc, p) => {
        const key = calendarAddressKey(p.email);
        if (!key || excluded.has(key)) return acc;
        excluded.add(key);
        const kind = seed.participants?.[p.id]?.kind;
        acc.push({ name: p.name, email: p.email.trim(), ...(p.optional ? { optional: true } : {}),
          ...(kind === 'location' || kind === 'resource' ? { kind } : {}) });
        return acc;
      }, []);
  });
  const [attendees, setAttendees] = useState<EditorAttendee[]>(initialAttendees);
  const [sendInvitations, setSendInvitations] = useState(true);

  // In another person's or a group's calendar the user may write to, the
  // user organizes for its owner (#1761): the owner is the organizer and the
  // user's address goes in sentBy, as a delegate answers for them (#634).
  const authClient = useAuthStore((s) => s.client);
  const targetCalendar = calendars.find((c) => c.id === calendarId);
  const targetShared = !!targetCalendar?.isShared && !!targetCalendar.myRights?.mayWriteAll;
  const calendarOwner = useAccountOwner(authClient, targetShared ? targetCalendar?.accountId ?? null : null, targetCalendar?.accountName);
  const ownerOrganizer = useMemo<OrganizerOnBehalf | null>(() => {
    if (!targetShared || !calendarOwner) return null;
    const mine = new Set(currentUserEmails.map(calendarAddressKey));
    // A person's own calendar seen through a share of their own: nothing to choose.
    if (!calendarOwner.isGroup && calendarOwner.emails.some((e) => mine.has(e))) return null;
    const delegate = currentUserEmails[0]?.trim();
    return {
      name: calendarOwner.name,
      email: calendarOwner.emails[0],
      ...(!calendarOwner.isGroup && delegate ? { sentBy: `mailto:${delegate}` } : {}),
    };
  }, [targetShared, calendarOwner, currentUserEmails]);
  // Only an event without an organizer gets one: an existing meeting keeps its own.
  // Stalwart only sends scheduling invitations when the organizer is an address
  // of the account that holds the calendar (#2158), so new events in someone
  // else's shared calendar are always organized by the calendar's owner
  // (with the delegate in sentBy), never by "Me".
  const eventHasOrganizer = !!event && !!eventOrganizer(event);
  const showOwnerOrganizer = !!ownerOrganizer && !eventHasOrganizer && userIsOrganizer && attendees.length > 0;
  // The organizer the save writes for someone else: the calendar's owner for a
  // new meeting, or the owner who already organizes the event (its sentBy
  // follows the user who changes it).
  const organizerOnBehalf = useMemo<OrganizerOnBehalf | undefined>(() => {
    if (!ownerOrganizer) return undefined;
    if (!eventHasOrganizer) return ownerOrganizer;
    const current = calendarAddressKey(eventOrganizer(event!)?.email);
    return current && calendarOwner?.emails.includes(current) ? { ...ownerOrganizer, email: eventOrganizer(event!)!.email } : undefined;
  }, [ownerOrganizer, eventHasOrganizer, event, calendarOwner]);
  const participantInputRef = useRef<ParticipantInputHandle>(null);
  // Typed in the participants field and not added yet.
  const [guestText, setGuestText] = useState("");

  return {
    isSaving, setIsSaving, savingRef, initialAttendees, attendees, setAttendees, sendInvitations,
    setSendInvitations, authClient, targetCalendar, ownerOrganizer,
    showOwnerOrganizer, organizerOnBehalf, participantInputRef, guestText, setGuestText,
  };
}

export function useEventFiles(
  { event }: ReturnType<typeof editorProps>,
  { t }: ReturnType<typeof useEventDisplay>,
  { authClient, targetCalendar }: ReturnType<typeof useEventGuests>,
) {
  // Files attached to the event (#1597). Removed ones and newly picked ones
  // only change the event on save; the picked files are uploaded then, into
  // the account the event is saved to. Adding is offered only where the
  // server keeps a link to an uploaded file (Stalwart 1.0); 0.16 drops it.
  const attachments = useMemo(() => (event ? eventAttachments(event) : []), [event]);
  const [removedAttachments, setRemovedAttachments] = useState<string[]>([]);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const keptAttachments = useMemo(
    () => attachments.filter((a) => !removedAttachments.includes(a.key)),
    [attachments, removedAttachments],
  );
  const downloadAttachment = useEventAttachmentDownload(event);
  const attachTarget = attachmentAccount(authClient, event ?? targetCalendar);
  const canAttachFiles = !!attachTarget?.client.supportsCalendarBlobLinks?.(attachTarget.accountId);
  const attachInputRef = useRef<HTMLInputElement>(null);
  const handlePickAttachments = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    const max = attachTarget?.client.getMaxSizeUpload() ?? 0;
    const fitting = files.filter((file) => {
      if (max > 0 && file.size > max) {
        toast.error(t("attachments.too_large", { name: file.name, max: formatFileSize(max) }));
        return false;
      }
      return true;
    });
    if (fitting.length) setPendingAttachments((p) => [...p, ...fitting.map((file) => ({ id: generateUUID(), file }))]);
  }, [attachTarget, t]);

  return {
    attachments, removedAttachments, setRemovedAttachments, pendingAttachments, setPendingAttachments,
    keptAttachments, downloadAttachment, attachTarget, canAttachFiles, attachInputRef,
    handlePickAttachments,
  };
}

export function useEventAttendees(
  { event }: ReturnType<typeof editorProps>,
  { setAttendees }: ReturnType<typeof useEventGuests>,
) {
  const statusCounts = useMemo(() => {
    if (!event?.participants) return null;
    return getStatusCounts(event);
  }, [event]);

  const handleAddAttendee = useCallback((p: { name: string; email: string }) => {
    setAttendees(prev => [...prev, p]);
  }, [setAttendees]);

  const handleRemoveAttendee = useCallback((email: string) => {
    setAttendees(prev => prev.filter(a => a.email.toLowerCase() !== email.toLowerCase()));
  }, [setAttendees]);

  // Required by default; an optional attendee is told so and doesn't
  // block a time in Suggest times.
  const handleToggleOptional = useCallback((email: string) => {
    setAttendees(prev => prev.map((a) => {
      if (a.email.toLowerCase() !== email.toLowerCase()) return a;
      if (a.optional) return { name: a.name, email: a.email, ...(a.kind && { kind: a.kind }) };
      return { ...a, optional: true };
    }));
  }, [setAttendees]);

  return {
    statusCounts, handleAddAttendee, handleRemoveAttendee, handleToggleOptional,
  };
}

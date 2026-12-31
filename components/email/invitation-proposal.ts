import type { useTranslations } from 'next-intl';
import type { CalendarEvent } from '@/lib/jmap/types';
import { formatEventSummary, type EventSummary } from '@/lib/calendar-invitation-schedule';
import { sameRecurrenceId, type CancellationRemoval } from '@/lib/calendar-cancellation';
import { descriptionAsText, plainDescriptionFields } from '@/lib/calendar-description';
import { joinLineFields, joinLineLink } from '@/lib/calendar-join-line';
import { normalizeCalendarEventLike } from '@/lib/calendar-event-normalization';

// What an invitation would change in the calendar: the events a
// cancellation takes out, and what a counter proposal changes in the event.

export interface InvitationChangeItem {
  label: string;
  before: string;
  after: string;
}

/** The stored events a cancellation's removal would delete or change. */
export function cancellationTargets(stored: CalendarEvent[], removal: CancellationRemoval): CalendarEvent[] {
  if (removal.kind === 'delete') return stored.filter((event) => removal.ids.includes(event.id));
  if (removal.kind === 'exclude') return stored.filter((event) => event.id === removal.id);
  return [];
}

/**
 * The event in the calendar a counter proposal is about. An attendee's
 * proposal for one occurrence of a recurring meeting names that occurrence
 * by its recurrence id, one for the whole meeting names none. Matched on the
 * uid alone, the first event with it got the proposal - any occurrence in
 * view. A proposal for a whole series of which only occurrences are in view
 * has no event here, and is not applied to one of them.
 */
export function counterTarget(events: CalendarEvent[], proposal: Partial<CalendarEvent>): CalendarEvent | null {
  const sameUid = events.filter((event) => event.uid === proposal.uid);
  if (!proposal.recurrenceId) return sameUid.find((event) => !event.recurrenceId) ?? null;
  return sameUid.find((event) => sameRecurrenceId(event, proposal)) ?? null;
}

const TIME_KEYS = ['start', 'duration', 'timeZone', 'showWithoutTime'] as const;

/** `event` with `patch` applied. The server's UTC times are those of the old start, so a new time drops them. */
function withPatch(event: Partial<CalendarEvent>, patch: Partial<CalendarEvent>): Partial<CalendarEvent> {
  const patched = { ...event, ...patch };
  if (TIME_KEYS.some((key) => key in patch)) {
    delete patched.utcStart;
    delete patched.utcEnd;
  }
  return patched;
}

function sameMoment(left: string | null, right: string | null): boolean {
  if (left === right) return true;
  const isInstant = (value: string | null): value is string => !!value && /Z$/i.test(value);
  return isInstant(left) && isInstant(right) && new Date(left).getTime() === new Date(right).getTime();
}

/** The proposed time, or nothing when the event is at that time already, be it written in another zone. */
function proposedTimePatch(currentEvent: Partial<CalendarEvent>, proposedEvent: Partial<CalendarEvent>): Partial<CalendarEvent> {
  if (typeof proposedEvent.start !== 'string') return {};
  const patch: Partial<CalendarEvent> = {};
  if (proposedEvent.start !== currentEvent.start) patch.start = proposedEvent.start;
  if (typeof proposedEvent.duration === 'string' && proposedEvent.duration !== currentEvent.duration) {
    patch.duration = proposedEvent.duration;
  }
  if ((proposedEvent.timeZone ?? null) !== (currentEvent.timeZone ?? null)) {
    patch.timeZone = proposedEvent.timeZone ?? null;
  }
  const allDay = normalizeCalendarEventLike(proposedEvent).showWithoutTime ?? false;
  if (allDay !== (currentEvent.showWithoutTime ?? false)) patch.showWithoutTime = allDay;

  const before = formatEventSummary(currentEvent);
  const after = formatEventSummary(withPatch(currentEvent, patch));
  const unchanged = before.isAllDay === after.isAllDay
    && sameMoment(before.start, after.start) && sameMoment(before.end, after.end);
  return unchanged ? {} : patch;
}

function meetingLink(event: Partial<CalendarEvent>): string {
  return Object.values(event.virtualLocations ?? {})[0]?.uri ?? '';
}

/**
 * What a counter proposal changes in the event: only what it names. Many
 * clients send just the new time, so a missing place, link or text is not a
 * wish to remove it. `buildInvitationChangeItems` lists every part of it.
 * With `replaces`, for the organizer's newer version, it is one: that version
 * stands for the whole event.
 */
export function buildProposalPatch(
  currentEvent: Partial<CalendarEvent> | null,
  proposedEvent: Partial<CalendarEvent> | null,
  replaces = false,
): Partial<CalendarEvent> | null {
  if (!currentEvent || !proposedEvent) {
    return null;
  }

  const patch: Partial<CalendarEvent> = proposedTimePatch(currentEvent, proposedEvent);

  if (proposedEvent.title && proposedEvent.title !== currentEvent.title) {
    patch.title = proposedEvent.title;
  }

  const proposedDescription = descriptionAsText(proposedEvent);
  if (proposedEvent.description && proposedDescription && proposedDescription !== descriptionAsText(currentEvent)) {
    Object.assign(patch, proposedEvent.descriptionContentType
      ? { description: proposedEvent.description, descriptionContentType: proposedEvent.descriptionContentType }
      : plainDescriptionFields(currentEvent, proposedEvent.description));
  }

  const proposedLocation = formatEventSummary(proposedEvent).location;
  if (proposedLocation && proposedLocation !== formatEventSummary(currentEvent).location) {
    patch.locations = proposedEvent.locations;
  }

  const proposedLink = meetingLink(proposedEvent);
  if (proposedLink && proposedLink !== meetingLink(currentEvent)) {
    patch.virtualLocations = proposedEvent.virtualLocations;
    // The line for the link in the organizer's description goes with it.
    if (!replaces) {
      Object.assign(patch, joinLineFields({ ...currentEvent, ...patch }, { known: [joinLineLink(currentEvent)], hasGuests: true }));
    }
  }

  if (replaces) {
    if (!proposedDescription && descriptionAsText(currentEvent)) patch.description = '';
    if (!proposedLocation && formatEventSummary(currentEvent).location) patch.locations = null;
    if (!proposedLink && meetingLink(currentEvent)) patch.virtualLocations = null;
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

/** The changes `patch` (from `buildProposalPatch`) makes to the event, one line for each. */
export function buildInvitationChangeItems(
  t: ReturnType<typeof useTranslations>,
  meetingLinkLabel: string,
  currentEvent: Partial<CalendarEvent> | null,
  patch: Partial<CalendarEvent> | null,
  formatSchedule: (summary: EventSummary) => string,
): InvitationChangeItem[] {
  if (!currentEvent || !patch) {
    return [];
  }

  const changedEvent = withPatch(currentEvent, patch);
  const before = formatEventSummary(currentEvent);
  const after = formatEventSummary(changedEvent);
  const changes: InvitationChangeItem[] = [];
  const add = (label: string, from: string | null, to: string | null) => {
    changes.push({ label, before: from || t('change_empty'), after: to || t('change_empty') });
  };

  if ('title' in patch) add(t('change_title'), before.title, after.title);
  if (TIME_KEYS.some((key) => key in patch)) {
    add(t('change_time'), before.start && formatSchedule(before), after.start && formatSchedule(after));
  }
  if ('locations' in patch) add(t('change_location'), before.location, after.location);
  if ('virtualLocations' in patch) add(meetingLinkLabel, meetingLink(currentEvent), meetingLink(changedEvent));
  if ('description' in patch) {
    add(t('change_description'), descriptionAsText(currentEvent), descriptionAsText(changedEvent));
  }

  return changes;
}

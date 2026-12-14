import type { useTranslations } from 'next-intl';
import type { CalendarEvent } from '@/lib/jmap/types';
import { formatEventSummary, type EventSummary } from '@/lib/calendar-invitation-schedule';
import { sameRecurrenceId, type CancellationRemoval } from '@/lib/calendar-cancellation';
import { descriptionAsText } from '@/lib/calendar-description';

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

function hasMeaningfulDifference<T>(left: T | null | undefined, right: T | null | undefined): boolean {
  return JSON.stringify(left ?? null) !== JSON.stringify(right ?? null);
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

export function buildProposalPatch(
  currentEvent: Partial<CalendarEvent> | null,
  proposedEvent: Partial<CalendarEvent> | null,
): Partial<CalendarEvent> | null {
  if (!currentEvent || !proposedEvent) {
    return null;
  }

  const patch: Partial<CalendarEvent> = {};

  if (typeof proposedEvent.title === 'string' && proposedEvent.title !== currentEvent.title) {
    patch.title = proposedEvent.title;
  }

  if (typeof proposedEvent.description === 'string' && proposedEvent.description !== currentEvent.description) {
    patch.description = proposedEvent.description;
  }

  if (typeof proposedEvent.descriptionContentType === 'string' && proposedEvent.descriptionContentType !== currentEvent.descriptionContentType) {
    patch.descriptionContentType = proposedEvent.descriptionContentType;
  }

  if (typeof proposedEvent.start === 'string' && proposedEvent.start !== currentEvent.start) {
    patch.start = proposedEvent.start;
  }

  if (typeof proposedEvent.duration === 'string' && proposedEvent.duration !== currentEvent.duration) {
    patch.duration = proposedEvent.duration;
  }

  if ((proposedEvent.timeZone ?? null) !== (currentEvent.timeZone ?? null)) {
    patch.timeZone = proposedEvent.timeZone ?? null;
  }

  if ((proposedEvent.showWithoutTime ?? false) !== (currentEvent.showWithoutTime ?? false)) {
    patch.showWithoutTime = proposedEvent.showWithoutTime ?? false;
  }

  if (hasMeaningfulDifference(proposedEvent.locations, currentEvent.locations)) {
    patch.locations = proposedEvent.locations ?? null;
  }

  if (hasMeaningfulDifference(proposedEvent.virtualLocations, currentEvent.virtualLocations)) {
    patch.virtualLocations = proposedEvent.virtualLocations ?? null;
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

export function buildInvitationChangeItems(
  t: ReturnType<typeof useTranslations>,
  currentEvent: Partial<CalendarEvent> | null,
  proposedEvent: Partial<CalendarEvent> | null,
  formatSchedule: (summary: EventSummary) => string,
): InvitationChangeItem[] {
  if (!currentEvent || !proposedEvent) {
    return [];
  }

  const currentSummary = formatEventSummary(currentEvent);
  const proposedSummary = formatEventSummary(proposedEvent);
  const changes: InvitationChangeItem[] = [];

  if (currentSummary.title !== proposedSummary.title && proposedSummary.title) {
    changes.push({
      label: t('change_title'),
      before: currentSummary.title || t('change_empty'),
      after: proposedSummary.title,
    });
  }

  const currentSchedule = currentSummary.start
    ? formatSchedule(currentSummary)
    : t('change_empty');
  const proposedSchedule = proposedSummary.start
    ? formatSchedule(proposedSummary)
    : t('change_empty');
  if (currentSchedule !== proposedSchedule && proposedSummary.start) {
    changes.push({
      label: t('change_time'),
      before: currentSchedule,
      after: proposedSchedule,
    });
  }

  if ((currentSummary.location ?? '') !== (proposedSummary.location ?? '') && proposedSummary.location) {
    changes.push({
      label: t('change_location'),
      before: currentSummary.location || t('change_empty'),
      after: proposedSummary.location,
    });
  }

  const currentDescription = descriptionAsText(currentEvent);
  const proposedDescription = descriptionAsText(proposedEvent);
  if (currentDescription !== proposedDescription && proposedDescription) {
    changes.push({
      label: t('change_description'),
      before: currentDescription || t('change_empty'),
      after: proposedDescription,
    });
  }

  return changes;
}

/**
 * Saving an event editor change made on one occurrence of a series for the
 * part of the series the user picks in the recurrence scope dialog: that
 * occurrence, it and the ones after it, or all of them.
 */

import { SchedulingDeniedError } from '@/lib/jmap/scheduling-error';
import { parseISO } from 'date-fns';
import type { RecurrenceEditScope } from '@/components/calendar/recurrence-scope-dialog';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { CalendarEvent } from '@/lib/jmap/types';
import { joinLineFields, joinLineLink, seriesJoinLineFields } from '@/lib/calendar-join-line';
import { hasAnsweredAttendees, hasGuestsWithoutOrganizer, userOrganizes } from '@/lib/calendar-participants';
import {
  buildFallbackExcludePatch,
  buildFallbackOverridePatch,
  createsOverride,
  isBrowserExpandedOccurrence,
  isServerRecurrenceInstance,
  overrideContextOf,
  resolveOverrideKey,
  withNewOverrideDetails,
} from '@/lib/recurrence-instances';
import { stableJson } from '@/lib/stable-json';
import { debug } from '@/lib/debug';
import { reportNotTold } from '@/lib/jmap/not-told';
import {
  type EventEditorState,
  WHEN_KEYS,
  type OverrideMap,
  type OverrideEntry,
  seriesUpdatesFromOccurrence,
  followingSeriesData,
  isOwnChange,
  truncateSeriesData,
  seriesKeywordsPatch,
} from '@/lib/recurrence-series-changes';

/** Options of the calendar store's updateEvent. */
export interface EventUpdateOptions {
  /**
   * The user organizes the event. A change to one occurrence that gives it
   * its own override then reaches the attendees who have answered too
   * (see the calendar store's updateEvent).
   */
  asOrganizer?: boolean;
  /** The update sets `sequence` itself (withRaisedSequences); it is not stripped. */
  keepSequence?: boolean;
  /**
   * Builds the update from the base event as the server holds it, read
   * right before the write through the account the write goes to; it
   * replaces the update given, which goes out when there is nothing to read.
   */
  fromCurrent?: (current: CalendarEvent) => Partial<CalendarEvent>;
}

/** Changes of a series its attendees see - Stalwart announces them, and 1.0 raises the SEQUENCE for them. */
const ANNOUNCED_KEYS = [
  'title', 'description', 'locations', 'virtualLocations', 'status', 'participants', 'recurrenceRules',
  'excludedRecurrenceRules', 'recurrenceOverrides', ...WHEN_KEYS,
] as const;

/**
 * `series`, a change to the series `master` its attendees are told of, with
 * the SEQUENCE of the series and of each of its changed occurrences one up.
 *
 * Stalwart raises every occurrence's SEQUENCE the same way itself for a
 * change it announces, and keeps a number it would have given (live: the
 * same result with and without). An organizer's copy stored by 0.16 may hold
 * a lower SEQUENCE for an occurrence than its attendees got (0.16 sent the
 * raise without keeping it); one up from what the copy holds is at least
 * what the attendees got.
 *
 * `master` is the series as the server holds it right before the write
 * (EventUpdateOptions.fromCurrent): a copy read earlier - a series opened
 * from a link while another client changed it - gave a lower number than
 * the attendees had, which their servers refused, and a pointer into an
 * override removed meanwhile failed the whole save. An override `series`
 * rewrites, built on that copy, goes at least one above the series.
 */
function withRaisedSequences(series: Partial<CalendarEvent>, master: CalendarEvent): Partial<CalendarEvent> {
  const base = master.sequence ?? 0;
  const raised: Record<string, unknown> = { ...series, sequence: base + 1 };
  const raise = (entry: OverrideEntry) => (entry.excluded ? entry : { ...entry, sequence: Math.max(Number(entry.sequence ?? base), base) + 1 });
  if (series.recurrenceOverrides !== undefined) {
    if (series.recurrenceOverrides) {
      raised.recurrenceOverrides = Object.fromEntries(Object.entries(series.recurrenceOverrides)
        .map(([key, entry]) => [key, raise(entry as OverrideEntry)]));
    }
  } else {
    for (const [key, entry] of Object.entries(master.recurrenceOverrides ?? {})) {
      if (!(entry as OverrideEntry).excluded) raised[`recurrenceOverrides/${key}/sequence`] = raise(entry as OverrideEntry).sequence;
    }
  }
  return raised as Partial<CalendarEvent>;
}

/**
 * Whether saving `series` for every occurrence of `master` raises their
 * SEQUENCE (withRaisedSequences): the user organizes the series and tells
 * its attendees of a change they see, and it has occurrences of its own a
 * change of one of them may have left behind.
 */
function raisesSequences(series: Partial<CalendarEvent>, master: CalendarEvent, edit: OccurrenceEdit): boolean {
  return !!edit.sendScheduling
    && !!edit.editor
    && Object.keys(master.participants ?? {}).length > 0
    && userOrganizes(master, edit.userEmails)
    && Object.values(master.recurrenceOverrides ?? {}).some((entry) => !(entry as OverrideEntry).excluded)
    && ANNOUNCED_KEYS.some((key) => key in series);
}

/** What saving an occurrence edit works with: the calendar store's actions and the app's series lookup. */
/**
 * How an occurrence edit or deletion ended: true when it was made, false when
 * the series could not be found, "stopped" when a plugin refused a write (and
 * said why itself).
 */
type OccurrenceOutcome = boolean | 'stopped';

/**
 * "This and all following" splits a series: ends the old one, creates the rest as
 * a new one. Queued on a device these are two writes the server takes or refuses
 * apart, with no one there to put the series back when only one goes through, so
 * it waits for the server.
 */
class SeriesSplitNeedsServerError extends Error {
  constructor() {
    super('Splitting a series needs the server');
    this.name = 'SeriesSplitNeedsServerError';
  }
}

/** The line for the meeting link in a series and its dates (lib/calendar-join-line.ts), when this save writes it. */
function seriesJoinLines(edit: OccurrenceEdit, before: Partial<CalendarEvent>, after: Partial<CalendarEvent>): Partial<CalendarEvent> {
  const word = edit.editor?.joinWord;
  return word ? seriesJoinLineFields(before, after, { word, openedLink: joinLineLink(edit.event) }) : {};
}

/** The store actions resolve to false when a plugin stopped the write. */
function stopped(result: boolean | void): boolean {
  return result === false;
}

export interface OccurrenceEditActions {
  client: IJMAPClient;
  updateEvent: (
    client: IJMAPClient,
    id: string,
    updates: Partial<CalendarEvent>,
    sendSchedulingMessages?: boolean,
    options?: EventUpdateOptions,
  ) => Promise<boolean | void>;
  createEvent: (client: IJMAPClient, event: Partial<CalendarEvent>, sendSchedulingMessages?: boolean) => Promise<CalendarEvent | null>;
  /** The base event of a series, from one of its occurrences. */
  findMasterEvent: (occurrence: CalendarEvent) => Promise<CalendarEvent | null>;
}

interface OccurrenceEdit {
  /** The occurrence the editor was opened on. */
  event: CalendarEvent;
  /** What the editor wrote for it. */
  updates: Partial<CalendarEvent>;
  /** What the editor had. Without it the updates go to the series as they are. */
  editor?: EventEditorState;
  sendScheduling?: boolean;
  /** The user's calendar addresses; the first organizes new invitations. */
  userEmails: string[];
  /** A name for an address the event data carries none for. */
  resolveName?: (email: string) => string | undefined;
}

/** One day of a series the calendar holds without the series (an invitation to that day alone): all there is of it. */
function withoutSeries(event: CalendarEvent): boolean {
  return !!event.recurrenceId && !event.recurrenceRules?.length && !isServerRecurrenceInstance(event);
}

/** A series itself, not one of its occurrences: it has rules and no recurrence id. */
function isSeries(event: CalendarEvent): boolean {
  return (event.recurrenceRules?.length ?? 0) > 0 && !event.recurrenceId;
}

/**
 * `event` as an occurrence of `master`, to override or exclude on it: itself
 * when it is one, the series' first occurrence when it is the series itself.
 * The calendar shows a series it has not expanded - one just created, one
 * opened from a link - as the series, once, at its first occurrence; a
 * change to "this occurrence" of it went to the series and rewrote every
 * occurrence, and deleting it deleted them all.
 */
function asOccurrenceOf(event: CalendarEvent, master: CalendarEvent): CalendarEvent {
  const occurrence = event.recurrenceId
    ? event
    : { ...event, recurrenceId: master.start, recurrenceIdTimeZone: master.timeZone ?? null };
  return overrideContextOf(occurrence, master);
}

/** Whether `event` is `master`'s first occurrence, or the series itself standing for it. */
function isFirstOccurrence(event: CalendarEvent, master: CalendarEvent): boolean {
  if (!event.recurrenceId) return true;
  return parseISO(event.recurrenceId).getTime() === parseISO(master.start).getTime();
}

/**
 * End the series `master` just before `occurrence`. With `sendScheduling`,
 * when the user organizes the series, the attendees are told: Stalwart
 * sends them the shortened series, and their copies end there too (they
 * kept every occurrence before). The overrides from `occurrence` on go as
 * well: a rule that ends does not end them, and each kept its occurrence -
 * a changed one showed on in the old series, next to the new one (live on
 * 1.0). Resolves to what puts the series back, for a rollback -
 * its rules as they were and those overrides - whether the attendees were
 * told, and the overrides, for the new series; null when a plugin stopped
 * the truncation.
 */
async function truncateSeries(
  master: CalendarEvent,
  occurrence: CalendarEvent,
  actions: Pick<OccurrenceEditActions, 'client' | 'updateEvent'>,
  scheduling: { sendScheduling?: boolean; userEmails?: string[] } = {},
): Promise<{ restore: Partial<CalendarEvent>; announced: true | undefined; removed: OverrideMap } | null> {
  const { patch, restore, removed } = truncateSeriesData(master, occurrence);
  const announced = scheduling.sendScheduling && userOrganizes(master, scheduling.userEmails ?? []) ? true : undefined;
  if (stopped(await actions.updateEvent(actions.client, master.id, patch as Partial<CalendarEvent>, announced))) return null;
  return { restore, announced, removed };
}

/**
 * Change `occurrence` of `master`, which has no override yet, so that the
 * change reaches every attendee who has not declined - in the two steps the
 * calendar store takes for an occurrence of an expanded series (its
 * updateNewOverrideForEveryone). Stalwart sends a new override only to
 * attendees who have not answered, a change to an existing one to all who
 * have not declined: the occurrence first gets its override as it is,
 * without messages, and the change then goes out as a change of it. This
 * is the series itself standing for its first occurrence - one opened from
 * a link or a search - which changed in one write that reached nobody who
 * had answered. The override is written on the series, under the key it
 * keeps, so the second step needs no fresh read.
 */
async function overrideForEveryone(
  occurrence: CalendarEvent,
  master: CalendarEvent,
  updates: Partial<CalendarEvent>,
  actions: Pick<OccurrenceEditActions, 'client' | 'updateEvent'>,
): Promise<OccurrenceOutcome> {
  const key = resolveOverrideKey(occurrence);
  const copy = buildFallbackOverridePatch(occurrence, withNewOverrideDetails(occurrence, {}, { seriesKeys: true }));
  if (!key || !copy) return false;
  if (stopped(await actions.updateEvent(actions.client, master.id, copy, false))) return 'stopped';
  const written = (copy.recurrenceOverrides?.[key] ?? (copy as Record<string, unknown>)[`recurrenceOverrides/${key}`]) as OverrideMap[string];
  const overridden = { ...occurrence, recurrenceOverrides: { ...(occurrence.recurrenceOverrides ?? {}), [key]: written } };
  const change = buildFallbackOverridePatch(overridden, withNewOverrideDetails(overridden, updates, { seriesKeys: true }));
  if (!change) return false;
  if (stopped(await actions.updateEvent(actions.client, master.id, change, true))) return 'stopped';
  return true;
}

/**
 * Categories are the whole series' (#1820): changed on one occurrence, or
 * from one on, they go to the series first, as privacy does. The write of
 * the occurrence, or of the new series, then carries the same.
 */
async function giveSeriesKeywords(
  master: CalendarEvent,
  keywords: CalendarEvent['keywords'],
  actions: Pick<OccurrenceEditActions, 'client' | 'updateEvent'>,
): Promise<boolean | void> {
  if (stableJson(master.keywords ?? null) === stableJson(keywords)) return;
  return actions.updateEvent(actions.client, master.id, seriesKeywordsPatch(master, keywords), false);
}

async function saveSingleOccurrence(edit: OccurrenceEdit, actions: OccurrenceEditActions): Promise<OccurrenceOutcome> {
  const { client, updateEvent, findMasterEvent } = actions;
  const { event, editor } = edit;
  const updates = editor?.joinWord
    ? { ...edit.updates, ...joinLineFields({ ...event, ...edit.updates }, {
        known: [joinLineLink(event)], word: editor.joinWord, hasGuests: editor.attendees.length > 0,
      }) }
    : edit.updates;
  const sendScheduling = edit.sendScheduling && !isOwnChange(event, updates);
  // Privacy is the whole series': Stalwart 1.0 refuses one occurrence
  // whose privacy differs from its series'. The series takes it first,
  // so the occurrence's write then carries its series' value.
  if (updates.privacy !== undefined && updates.privacy !== (event.privacy ?? 'public')) {
    const master = await findMasterEvent(event);
    if (master && (master.privacy ?? 'public') !== updates.privacy) {
      if (stopped(await updateEvent(client, master.id, { privacy: updates.privacy }, false))) return 'stopped';
    }
  }
  if (updates.keywords !== undefined) {
    const master = await findMasterEvent(event);
    if (master && stopped(await giveSeriesKeywords(master, updates.keywords, actions))) return 'stopped';
  }
  const asOrganizer = updates.participants === undefined
    ? !hasGuestsWithoutOrganizer(event) && userOrganizes(event, edit.userEmails)
    : userOrganizes({ ...event, participants: updates.participants }, edit.userEmails);
  if (isServerRecurrenceInstance(event) || isBrowserExpandedOccurrence(event)) {
    // The store writes one occurrence through its own (synthetic) id, or
    // as a recurrence override on the base event it was expanded from.
    if (stopped(await updateEvent(client, event.id, updates, sendScheduling, { asOrganizer }))) return 'stopped';
    return true;
  }
  // An override outside an expanded series, or the series itself standing
  // for its first occurrence: override that occurrence on the series,
  // never write it to the series itself.
  const master = await findMasterEvent(event);
  if (master) {
    const occurrence = asOccurrenceOf(event, master);
    const participants = updates.participants === undefined ? occurrence.participants : updates.participants;
    if (sendScheduling && createsOverride(occurrence) && asOrganizer
      && hasAnsweredAttendees({ ...occurrence, participants })) {
      return overrideForEveryone(occurrence, master, updates, actions);
    }
    const overridePatch = buildFallbackOverridePatch(occurrence, withNewOverrideDetails(occurrence, updates, { seriesKeys: true, asOrganizer }));
    if (!overridePatch) return false;
    if (stopped(await updateEvent(client, master.id, overridePatch, sendScheduling))) return 'stopped';
    return true;
  }
  // One occurrence the server keeps as an event of its own (an
  // invitation to that occurrence alone) is itself what changes.
  if (isSeries(event)) return false;
  if (stopped(await updateEvent(client, event.id, updates, sendScheduling))) return 'stopped';
  return true;
}

async function saveFollowingOccurrences(edit: OccurrenceEdit, actions: OccurrenceEditActions): Promise<OccurrenceOutcome> {
  const { client, updateEvent, createEvent, findMasterEvent } = actions;
  const { event, sendScheduling } = edit;
  // A drag names the guests only when they are asked again, and the new series
  // is a new event, which has those it is made with.
  const updates = edit.updates.participants === undefined && event.participants
    && !hasGuestsWithoutOrganizer(event) && userOrganizes(event, edit.userEmails)
    ? { ...edit.updates, participants: event.participants }
    : edit.updates;
  const master = await findMasterEvent(event);
  if (!master) return withoutSeries(event) && saveSingleOccurrence(edit, actions);
  // From the first occurrence on is the whole series; ended before its
  // first occurrence, the series would be left with none.
  if (isFirstOccurrence(event, master)) return saveOccurrenceEdit('all', edit, actions);
  if (client.answeredFromDevice) {
    // Whether the server is there right now: the last answer may be minutes old.
    await client.getCalendarEvent(master.originalId ?? master.id, master.accountId);
    if (client.answeredFromDevice()) throw new SeriesSplitNeedsServerError();
  }
  if (updates.keywords !== undefined && stopped(await giveSeriesKeywords(master, updates.keywords, actions))) return 'stopped';
  const truncated = await truncateSeries(master, event, actions, { sendScheduling, userEmails: edit.userEmails });
  if (!truncated) return 'stopped';
  const { restore, announced, removed } = truncated;
  const newEventData = followingSeriesData(event, master, updates, restore.recurrenceRules ?? null, {
    editor: edit.editor,
    overrides: removed,
  });
  Object.assign(newEventData, seriesJoinLines(edit, { ...master, recurrenceOverrides: removed }, newEventData));
  try {
    // The calendar store answers most failures with null, and reports
    // them itself: the series was left ended, and the rest gone for
    // everyone, while the save said it had worked.
    const created = await createEvent(client, newEventData, sendScheduling);
    if (!created) throw new Error('Failed to create the rest of the series');
  } catch (createError) {
    debug.error('Failed to create new series, rolling back master truncation:', createError);
    try {
      // The guests may have heard that the series ends: they hear that it goes on.
      try {
        await updateEvent(client, master.id, restore, announced);
      } catch (refused) {
        if (!announced) throw refused;
        // The series matters more than telling: put back all the same, and said.
        await updateEvent(client, master.id, restore, false);
        if (refused instanceof SchedulingDeniedError) reportNotTold([refused.details ?? { code: '', description: refused.reason }]);
      }
    } catch (rollbackError) {
      debug.error('Rollback of master event also failed:', rollbackError);
    }
    throw createError;
  }
  return true;
}

async function saveWholeSeries(edit: OccurrenceEdit, actions: OccurrenceEditActions): Promise<OccurrenceOutcome> {
  const { client, updateEvent, findMasterEvent } = actions;
  const { event, updates, sendScheduling } = edit;
  const master = await findMasterEvent(event);
  if (!master) return withoutSeries(event) && saveSingleOccurrence(edit, actions);
  let seriesUpdates: Partial<CalendarEvent>;
  if (edit.editor) {
    seriesUpdates = seriesUpdatesFromOccurrence(event, master, updates, edit.editor, {
      userEmail: edit.userEmails[0],
      userEmails: edit.userEmails,
      resolveName: edit.resolveName,
    });
    Object.assign(seriesUpdates, seriesJoinLines(edit, master, { ...master, ...seriesUpdates }));
  } else {
    seriesUpdates = { ...updates };
    delete seriesUpdates.recurrenceId;
  }
  if (raisesSequences(seriesUpdates, master, edit)) {
    const series = seriesUpdates;
    const raised = await updateEvent(client, master.id, withRaisedSequences(series, master), sendScheduling, {
      keepSequence: true,
      fromCurrent: (current) => withRaisedSequences(series, current),
    });
    return stopped(raised) ? 'stopped' : true;
  }
  if (stopped(await updateEvent(client, master.id, seriesUpdates, sendScheduling))) return 'stopped';
  return true;
}

/**
 * Save the editor's change to one occurrence for `scope`. Resolves to false
 * when the series the occurrence belongs to cannot be found, to "stopped"
 * when a plugin refused a write.
 */
export async function saveOccurrenceEdit(
  scope: RecurrenceEditScope,
  edit: OccurrenceEdit,
  actions: OccurrenceEditActions,
): Promise<OccurrenceOutcome> {
  switch (scope) {
    case 'this': return saveSingleOccurrence(edit, actions);
    case 'this_and_future': return saveFollowingOccurrences(edit, actions);
    case 'all': return saveWholeSeries(edit, actions);
    default: {
      const exhaustive: never = scope;
      throw new Error(`Unhandled scope: ${exhaustive}`);
    }
  }
}

/** What deleting part of a series works with: the calendar store's actions and the app's series lookup. */
interface OccurrenceDeleteActions extends Pick<OccurrenceEditActions, 'client' | 'updateEvent' | 'findMasterEvent'> {
  deleteEvent: (client: IJMAPClient, id: string, sendSchedulingMessages?: boolean) => Promise<boolean | void>;
}

/**
 * Delete the part of a series `scope` names, from `event`, the occurrence
 * the user picked it on. Resolves to false when the series cannot be found,
 * to "stopped" when a plugin refused a write.
 */
export async function deleteOccurrence(
  scope: RecurrenceEditScope,
  deletion: { event: CalendarEvent; sendScheduling?: boolean; userEmails: string[] },
  actions: OccurrenceDeleteActions,
): Promise<OccurrenceOutcome> {
  const { client, updateEvent, deleteEvent, findMasterEvent } = actions;
  const { event, sendScheduling } = deletion;
  switch (scope) {
    case 'this': {
      if (isServerRecurrenceInstance(event) || isBrowserExpandedOccurrence(event)) {
        // The store destroys a server occurrence, or excludes one the
        // browser expanded on its base event.
        if (stopped(await deleteEvent(client, event.id, sendScheduling))) return 'stopped';
        return true;
      }
      // An override outside an expanded series, or the series itself standing
      // for its first occurrence: exclude that occurrence on the series,
      // never delete the series.
      const master = await findMasterEvent(event);
      if (master) {
        const excludePatch = buildFallbackExcludePatch(asOccurrenceOf(event, master));
        if (!excludePatch) return false;
        if (stopped(await updateEvent(client, master.id, excludePatch, sendScheduling))) return 'stopped';
        return true;
      }
      if (isSeries(event)) return false;
      if (stopped(await deleteEvent(client, event.id, sendScheduling))) return 'stopped';
      return true;
    }
    case 'this_and_future': {
      const master = await findMasterEvent(event);
      if (!master) return withoutSeries(event) && deleteOccurrence('this', deletion, actions);
      if (isFirstOccurrence(event, master)) {
        if (stopped(await deleteEvent(client, master.id, sendScheduling))) return 'stopped';
        return true;
      }
      const truncated = await truncateSeries(master, event, actions, { sendScheduling, userEmails: deletion.userEmails });
      return truncated ? true : 'stopped';
    }
    case 'all': {
      const master = await findMasterEvent(event);
      if (!master) return withoutSeries(event) && deleteOccurrence('this', deletion, actions);
      if (stopped(await deleteEvent(client, master.id, sendScheduling))) return 'stopped';
      return true;
    }
    default: {
      const exhaustive: never = scope;
      throw new Error(`Unhandled scope: ${exhaustive}`);
    }
  }
}

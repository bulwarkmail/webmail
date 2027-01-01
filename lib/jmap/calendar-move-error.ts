import { jmapErrorType } from '@/lib/jmap/core/errors';

export type CalendarMoveErrorCode =
  | 'guests'
  | 'invitation'
  | 'occurrence'
  | 'readonly'
  | 'subscription'
  | 'birthday'
  | 'offline'
  | 'already_exists'
  | 'attachment_failed'
  | 'verification_failed'
  | 'delete_refused'
  | 'both_exist'
  | 'create_uncertain'
  | 'delete_uncertain'
  | 'not_found'
  | 'changed_elsewhere'
  | 'removed_elsewhere'
  | 'move_uncertain'
  | 'custom_timezone'
  | 'private_in_shared';

export interface CalendarMoveErrorDetails {
  kind?: 'event' | 'task';
  attachmentName?: string;
  missing?: string[];
  sourceCalendarName?: string;
  destCalendarName?: string;
  cause?: unknown;
}

export class CalendarMoveError extends Error {
  readonly code: CalendarMoveErrorCode;
  readonly kind: 'event' | 'task';
  readonly attachmentName?: string;
  readonly missing?: string[];
  readonly sourceCalendarName?: string;
  readonly destCalendarName?: string;

  constructor(code: CalendarMoveErrorCode, details: CalendarMoveErrorDetails = {}) {
    super(defaultErrorMessage(code, details));
    this.name = 'CalendarMoveError';
    this.code = code;
    this.kind = details.kind ?? 'event';
    this.attachmentName = details.attachmentName;
    this.missing = details.missing;
    this.sourceCalendarName = details.sourceCalendarName;
    this.destCalendarName = details.destCalendarName;
    if (details.cause !== undefined) this.cause = details.cause;
  }
}

function defaultErrorMessage(code: CalendarMoveErrorCode, details: CalendarMoveErrorDetails): string {
  const what = details.kind === 'task' ? 'task' : 'event';
  const plural = details.kind === 'task' ? 'Tasks' : 'Events';
  const place = details.kind === 'task' ? 'list' : 'calendar';
  const places = details.kind === 'task' ? 'lists' : 'calendars';
  switch (code) {
    case 'guests': return 'Events with guests cannot be moved to another account';
    case 'invitation': return 'Invitations cannot be moved to another account';
    case 'occurrence': return 'Only the whole series can be moved to another account';
    case 'readonly': return `Cannot move ${what} because the calendar is read-only`;
    case 'subscription': return 'Events in a subscribed calendar cannot be moved';
    case 'birthday': return 'Birthday events cannot be moved';
    case 'offline': return `Moving a ${what} to another account requires a connection`;
    case 'already_exists': return `The other account already has a ${what} with this UID`;
    case 'attachment_failed': return details.attachmentName
      ? `Could not copy attachment "${details.attachmentName}" to the other account`
      : 'Could not copy an attachment to the other account';
    case 'verification_failed': return `Moved ${what} did not match the original (${(details.missing ?? []).join(', ') || 'data missing'})`;
    case 'delete_refused': return `Could not remove the original ${what}; the move was cancelled`;
    case 'both_exist': return `The ${what} was copied to the other ${place}, but the original could not be removed; it now exists in both ${places}`;
    case 'create_uncertain': return `Could not confirm whether the ${what} arrived in the other ${place}; the original was not touched`;
    case 'delete_uncertain': return `The ${what} is in the new ${place}, and may still be in the old one`;
    case 'not_found': return `This ${what} no longer exists on the server`;
    case 'changed_elsewhere': return `This ${what} was just changed elsewhere; the move was cancelled`;
    case 'removed_elsewhere': return `The original ${what} was removed or moved elsewhere meanwhile; the ${what} is in the new ${place}`;
    case 'move_uncertain':
      return details.sourceCalendarName && details.destCalendarName
        ? `Could not confirm whether the ${what} is in "${details.sourceCalendarName}" or "${details.destCalendarName}"; check both ${places}`
        : `Could not confirm whether the ${what} is in the old or the new ${place}; check both ${places}`;
    case 'custom_timezone': return `${plural} with a custom time zone cannot be moved to another account`;
    case 'private_in_shared': return 'This shared calendar does not allow private events';
  }
}

/** Whether a move error leaves server state needing a refresh of both accounts. */
export function isUnclearMoveOutcome(error: unknown): boolean {
  return error instanceof CalendarMoveError && (
    error.code === 'both_exist'
    || error.code === 'create_uncertain'
    || error.code === 'delete_uncertain'
    || error.code === 'removed_elsewhere'
    || error.code === 'move_uncertain'
  );
}

/** Marker on errors thrown when the server explicitly refused a JMAP write (method error or notCreated/notDestroyed). */
const SERVER_REFUSED = Symbol('calendarMoveServerRefused');

export function markServerRefusal<E extends Error>(error: E): E {
  (error as unknown as Record<symbol, boolean>)[SERVER_REFUSED] = true;
  return error;
}

export function isServerRefusal(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if ((error as Record<symbol, boolean>)[SERVER_REFUSED] === true) return true;
  return Boolean(jmapErrorType(error));
}

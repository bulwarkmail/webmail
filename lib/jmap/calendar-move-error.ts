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
  | 'custom_timezone'
  | 'private_in_shared';

export interface CalendarMoveErrorDetails {
  kind?: 'event' | 'task';
  attachmentName?: string;
  missing?: string[];
  cause?: unknown;
}

export class CalendarMoveError extends Error {
  readonly code: CalendarMoveErrorCode;
  readonly kind: 'event' | 'task';
  readonly attachmentName?: string;
  readonly missing?: string[];

  constructor(code: CalendarMoveErrorCode, details: CalendarMoveErrorDetails = {}) {
    super(defaultErrorMessage(code, details));
    this.name = 'CalendarMoveError';
    this.code = code;
    this.kind = details.kind ?? 'event';
    this.attachmentName = details.attachmentName;
    this.missing = details.missing;
    if (details.cause !== undefined) this.cause = details.cause;
  }
}

function defaultErrorMessage(code: CalendarMoveErrorCode, details: CalendarMoveErrorDetails): string {
  const what = details.kind === 'task' ? 'task' : 'event';
  const plural = details.kind === 'task' ? 'Tasks' : 'Events';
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
    case 'both_exist': return `The ${what} was copied to the other calendar, but the original could not be removed; it now exists in both calendars`;
    case 'create_uncertain': return `Could not confirm whether the ${what} arrived in the other calendar; the original was not touched`;
    case 'delete_uncertain': return `The ${what} is in the new calendar, and may still be in the old one`;
    case 'not_found': return `This ${what} no longer exists on the server`;
    case 'changed_elsewhere': return `This ${what} was just changed elsewhere; the move was cancelled`;
    case 'custom_timezone': return `${plural} with a custom time zone cannot be moved to another account`;
    case 'private_in_shared': return 'This shared calendar does not allow private events';
  }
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

/**
 * The JMAP wire format (RFC 8620): the session resource and the shapes of a
 * request and its response. Kept loose on purpose: servers differ in what
 * they put in a session and in a method's result.
 */

/** The session resource (RFC 8620 section 2). */
export interface JmapSession {
  /** The authenticated login (Session.username), confirmed by the server. */
  username?: string;
  apiUrl: string;
  downloadUrl: string;
  uploadUrl?: string;
  eventSourceUrl?: string;
  primaryAccounts?: Record<string, string>;
  accounts?: Record<string, JmapAccount>;
  capabilities?: Record<string, unknown>;
}

/** One account of a session. */
export interface JmapAccount {
  name?: string;
  isPersonal?: boolean;
  isReadOnly?: boolean;
  accountCapabilities?: Record<string, unknown>;
}

/** One method call of a request: name, arguments, call id. */
export type JmapMethodCall = [string, Record<string, unknown>, string];

/** What a method answered, read as the caller expects it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type JmapResult = Record<string, any>;

/** One entry of a response's `methodResponses`: name (or "error"), result, call id. */
export type JmapMethodResponse = [string, JmapResult, string];

export interface JmapResponse {
  methodResponses: JmapMethodResponse[];
}

export const CORE_CAPABILITY = 'urn:ietf:params:jmap:core';
export const MAIL_CAPABILITY = 'urn:ietf:params:jmap:mail';
export const SUBMISSION_CAPABILITY = 'urn:ietf:params:jmap:submission';
export const VACATION_CAPABILITY = 'urn:ietf:params:jmap:vacationresponse';
export const SIEVE_CAPABILITY = 'urn:ietf:params:jmap:sieve';
export const CONTACTS_CAPABILITY = 'urn:ietf:params:jmap:contacts';
/**
 * The server puts an organizer's newer version of an invitation over the copy
 * in the calendar when asked to (CalendarEvent/takeOver, Legacy Proxy).
 * Stalwart does that by itself when the mail arrives and doesn't list it.
 *
 * Named in `using` of every calendar call when the server lists it: it then
 * knows that this client shows who wasn't told of a change (not-told.ts) and
 * offers to go on without telling them.
 */
export const INVITATION_UPDATES_CAPABILITY = 'https://bulwarkmail.com/ns/jmap/invitation-updates';
export const CALENDARS_CAPABILITY = 'urn:ietf:params:jmap:calendars';
export const PRINCIPALS_CAPABILITY = 'urn:ietf:params:jmap:principals';
/** RFC 9670: lets calls name the owner of shared data. */
export const PRINCIPALS_OWNER_CAPABILITY = 'urn:ietf:params:jmap:principals:owner';
/** RFC 9749: the key the server signs its web push with. */
export const WEB_PUSH_VAPID_CAPABILITY = 'urn:ietf:params:jmap:webpush-vapid';
export const FILENODE_CAPABILITY = 'urn:ietf:params:jmap:filenode';
/** RFC 9670 mail sharing: shareWith on mailboxes. */
export const MAIL_SHARE_CAPABILITY = 'urn:ietf:params:jmap:mail:share';

/** A StateChange push object (RFC 8620 section 7.1): the new state of each changed data type, per account. */
export interface StateChange {
  '@type': 'StateChange';
  /** By account, then by data type name (Email, Mailbox, CalendarEvent ...). */
  changed: Record<string, Partial<Record<string, string>>>;
}

/** The last state the client saw of each data type, per account. */
export type AccountStates = Record<string, Partial<Record<string, string>>>;

/** The `using` list of a request on the given capabilities' data. */
export function usingCapabilities(...capabilities: string[]): string[] {
  return [CORE_CAPABILITY, ...capabilities];
}

/**
 * Calendars, events and tasks (RFC 8984 JSCalendar, the JMAP Calendars
 * draft): the objects as the server stores them.
 */

export interface JmapCalendarRights {
  mayReadFreeBusy: boolean;
  mayReadItems: boolean;
  mayWriteAll: boolean;
  mayWriteOwn: boolean;
  mayUpdatePrivate: boolean;
  mayRSVP: boolean;
  mayShare: boolean;
  mayDelete: boolean;
}

export interface JmapCalendarParticipant {
  '@type': 'Participant';
  name: string;
  email: string;
  calendarAddress: string | null;
  description: string | null;
  sendTo: Record<string, string> | null;
  kind: 'individual' | 'group' | 'location' | 'resource';
  roles: Record<string, boolean>;
  /** Stalwart 1.4 on: `required`, `optional`, `chair` or `informational`. Read `roles` instead (readParticipantRoles). */
  role?: string | null;
  /** Stalwart 1.4 on: the server's mark for an owner of the event. Read `roles.owner` instead (readParticipantRoles). */
  isOwner?: boolean;
  participationStatus: 'accepted' | 'declined' | 'tentative' | 'delegated' | 'needs-action';
  participationComment: string | null;
  expectReply: boolean;
  scheduleAgent: 'server' | 'client' | 'none';
  scheduleForceSend: boolean;
  scheduleId: string | null;
  scheduleSequence: number;
  scheduleStatus: string[] | null;
  scheduleUpdated: string | null;
  invitedBy: string | null;
  /**
   * Who answered for this participant (RFC 5545 SENT-BY), as a
   * `mailto:` address. Set when a delegate answers for the calendar's owner.
   */
  sentBy?: string | null;
  delegatedTo: Record<string, boolean> | null;
  delegatedFrom: Record<string, boolean> | null;
  memberOf: Record<string, boolean> | null;
  locationId: string | null;
  language: string | null;
  links: Record<string, JmapCalendarLink> | null;
}

export interface JmapCalendarRecurrenceRule {
  '@type': 'RecurrenceRule';
  frequency: 'yearly' | 'monthly' | 'weekly' | 'daily' | 'hourly' | 'minutely' | 'secondly';
  interval: number;
  // Optional and normally omitted: these RFC 7529 (RSCALE/SKIP) fields only
  // apply to non-Gregorian scales / invalid-date handling. Emitting a default
  // SKIP=OMIT breaks some CalDAV clients (DAVx5).
  rscale?: string;
  skip?: 'omit' | 'backward' | 'forward';
  firstDayOfWeek: 'mo' | 'tu' | 'we' | 'th' | 'fr' | 'sa' | 'su';
  byDay: JmapCalendarNDay[] | null;
  byMonthDay: number[] | null;
  byMonth: string[] | null;
  byYearDay: number[] | null;
  byWeekNo: number[] | null;
  byHour: number[] | null;
  byMinute: number[] | null;
  bySecond: number[] | null;
  bySetPosition: number[] | null;
  count: number | null;
  until: string | null;
}

export interface JmapCalendarNDay {
  day: string;
  nthOfPeriod?: number;
}

export interface JmapCalendarEventAlert {
  '@type': 'Alert';
  trigger: JmapCalendarOffsetTrigger | JmapCalendarAbsoluteTrigger;
  action: 'display' | 'email';
  acknowledged: string | null;
  relatedTo: Record<string, JmapCalendarRelation> | null;
}

export interface JmapCalendarOffsetTrigger {
  '@type': 'OffsetTrigger';
  offset: string;
  relativeTo: 'start' | 'end';
}

export interface JmapCalendarAbsoluteTrigger {
  '@type': 'AbsoluteTrigger';
  when: string;
}

export interface JmapCalendarLocation {
  '@type': 'Location';
  name: string;
  description: string | null;
  locationTypes: Record<string, boolean> | null;
  coordinates: string | null;
  timeZone: string | null;
  links: Record<string, JmapCalendarLink> | null;
  relativeTo: 'start' | 'end' | null;
}

export interface JmapCalendarVirtualLocation {
  '@type': 'VirtualLocation';
  name: string | null;
  description: string | null;
  uri: string;
  features: Record<string, boolean> | null;
}

export interface JmapCalendarLink {
  '@type': 'Link';
  /** A link points either to a URL or to a blob the server stores (JSCalendar 2.0). */
  href?: string;
  blobId?: string;
  cid: string | null;
  contentType: string | null;
  size: number | null;
  rel: string | null;
  display: string | null;
  title: string | null;
}

export interface JmapCalendarRelation {
  '@type': 'Relation';
  relation: Record<string, boolean> | null;
}

/**
 * A ParticipantIdentity (draft-ietf-jmap-calendars §6): one of the calendar
 * addresses the user may act as when organising or replying to events. The
 * server derives them from the account's addresses; the default one is what
 * new invitations are sent from.
 */
export interface JmapCalendarParticipantIdentity {
  id: string;
  name: string;
  /** `mailto:` URI of the scheduling address. */
  calendarAddress: string;
  isDefault: boolean;
}

/** What CalendarEvent/takeOver says: `newer` (only checked) or `updated`, else why the copy in the calendar stays. */
export type InvitationTakeOver =
  | 'updated' | 'newer' | 'current' | 'notFound' | 'notFromOrganizer' | 'notAnUpdate'
  /** The calendar holds only other days of the series the mail is about. */
  | 'otherDays';

/** What a guest's answer that came by mail is to the user's event (CalendarEvent/takeOver for METHOD:REPLY, Legacy Proxy). */
export type GuestAnswerOutcome =
  | 'updated' | 'newer' | 'current'
  /** The event has a newer answer of this guest, or the time has changed since. */
  | 'olderAnswer' | 'olderVersion'
  | 'dayGone' | 'delegated'
  /** The calendar server writes to the guests itself, so nothing is written. */
  | 'byServer'
  | 'notInvited' | 'notFromGuest' | 'notOrganizer' | 'proposal' | 'notFound' | 'notAnUpdate';

export interface GuestAnswer {
  /** The day of the series, as a key of `recurrenceOverrides`; null for the event or the whole series. */
  recurrenceId: string | null;
  status: 'accepted' | 'tentative' | 'declined' | 'delegated';
  /** What the calendar has, or had before it was written. */
  oldStatus: string | null;
  comment: string | null;
  outcome: GuestAnswerOutcome;
}

export interface GuestAnswerReport {
  /** The first that any of the answers has, in the order above. */
  outcome: GuestAnswerOutcome;
  /** As the stored event has them; null when the mail names none. */
  guest: { email: string; name: string } | null;
  /** One per day in the mail. */
  answers: GuestAnswer[];
}

export interface JmapCalendarEventNotification {
  id: string;
  created: string;
  changedBy: {
    name: string;
    email: string;
    principalId: string | null;
    scheduleId: string | null;
  };
  comment: string | null;
  type: 'created' | 'updated' | 'destroyed';
  calendarEventId: string;
  isDraft: boolean;
  event?: JmapCalendarEvent;
  eventPatch?: Record<string, unknown>;
}

export interface JmapCalendarEventFilter {
  /**
   * A FilterOperator (RFC 8620 §5.5) sets these and no property keys:
   * Stalwart rejects a filter that mixes the two.
   */
  operator?: 'AND' | 'OR' | 'NOT';
  conditions?: JmapCalendarEventFilter[];
  inCalendars?: string[];
  /** One calendar, as Stalwart takes it. */
  inCalendar?: string;
  after?: string;
  before?: string;
  text?: string;
  title?: string;
  description?: string;
  location?: string;
  owner?: string;
  attendee?: string;
  participationStatus?: string;
  uid?: string;
  types?: string[];
}

export interface JmapCalendar {
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  sortOrder: number;
  isSubscribed: boolean;
  isVisible: boolean;
  isDefault: boolean;
  includeInAvailability: 'all' | 'attending' | 'none';
  defaultAlertsWithTime: Record<string, JmapCalendarEventAlert> | null;
  defaultAlertsWithoutTime: Record<string, JmapCalendarEventAlert> | null;
  timeZone: string | null;
  shareWith: Record<string, JmapCalendarRights> | null;
  myRights: JmapCalendarRights;
}

export interface JmapCalendarEvent {
  id: string;
  // Set by the server on every CalendarEvent/get result. For an occurrence
  // handed out by CalendarEvent/query?expandRecurrences=true (a "synthetic"
  // id) this is the id of the stored base event; for a base event it equals
  // `id`.
  baseEventId?: string | null;
  calendarIds: Record<string, boolean>;
  isDraft: boolean;
  isOrigin: boolean;
  utcStart: string | null;
  utcEnd: string | null;
  '@type': 'Event';
  uid: string;
  title: string;
  description: string;
  descriptionContentType: string;
  created: string | null;
  updated: string;
  sequence: number;
  start: string;
  duration: string;
  timeZone: string | null;
  // The zone the end is shown and edited in, when it is not the start's
  // (a flight from New York to London). The duration is exact time either way.
  endTimeZone?: string | null;
  showWithoutTime: boolean;
  status: 'tentative' | 'confirmed' | 'cancelled';
  freeBusyStatus: 'free' | 'busy';
  privacy: 'public' | 'private' | 'secret';
  color: string | null;
  keywords: Record<string, boolean> | null;
  categories: Record<string, boolean> | null;
  locale: string | null;
  replyTo: Record<string, string> | null;
  organizerCalendarAddress: string | null;
  /** The iTIP method ("request", "reply", ...) of a parsed .ics; only JmapCalendarEvent/parse sets it. */
  method?: string;
  participants: Record<string, JmapCalendarParticipant> | null;
  mayInviteSelf: boolean;
  mayInviteOthers: boolean;
  hideAttendees: boolean;
  recurrenceId: string | null;
  recurrenceIdTimeZone: string | null;
  recurrenceRules: JmapCalendarRecurrenceRule[] | null;
  recurrenceOverrides: Record<string, Partial<JmapCalendarEvent>> | null;
  excludedRecurrenceRules: JmapCalendarRecurrenceRule[] | null;
  useDefaultAlerts: boolean;
  alerts: Record<string, JmapCalendarEventAlert> | null;
  locations: Record<string, JmapCalendarLocation> | null;
  virtualLocations: Record<string, JmapCalendarVirtualLocation> | null;
  links: Record<string, JmapCalendarLink> | null;
  relatedTo: Record<string, JmapCalendarRelation> | null;
}

export type JcalProperty = [string, Record<string, unknown>, string, ...unknown[]];

/**
 * Unmapped iCalendar data kept by Stalwart (draft-ietf-calext-jscalendar-icalendar)
 * when `iCalendar` is requested in CalendarEvent/get, used to read and write
 * CalDAV-compatible task properties such as X-APPLE-SORT-ORDER.
 */
export interface JmapTaskICalendar {
  name?: string;
  properties?: JcalProperty[];
  components?: unknown[];
  convertedProperties?: Record<string, unknown>;
}

export interface JmapTask {
  id: string;
  calendarIds: Record<string, boolean>;
  '@type': 'Task';
  uid: string;
  title: string;
  description: string;
  due: string | null;
  start: string | null;
  duration: string | null;
  timeZone: string | null;
  showWithoutTime: boolean;
  progress: 'needs-action' | 'in-process' | 'completed' | 'cancelled';
  progressUpdated?: string | null;
  priority: number;
  privacy: 'public' | 'private' | 'secret';
  keywords: Record<string, boolean> | null;
  categories: Record<string, boolean> | null;
  color: string | null;
  created: string | null;
  updated: string;
  recurrenceRules: JmapCalendarRecurrenceRule[] | null;
  recurrenceOverrides?: Record<string, Partial<JmapTask> & { excluded?: boolean }> | null;
  // While on, Stalwart 1.0 fills the calendar's default alerts into `alerts`.
  useDefaultAlerts?: boolean;
  alerts: Record<string, JmapCalendarEventAlert> | null;
  relatedTo: Record<string, JmapCalendarRelation> | null;
  links?: Record<string, JmapCalendarLink> | null;
  iCalendar?: JmapTaskICalendar | null;
}

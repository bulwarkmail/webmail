import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar, CalendarEvent, CalendarParticipantIdentity, CalendarRights, CreateCalendarOptions } from '@/lib/jmap/types';
import type { EventUpdateOptions } from '@/lib/recurrence-scope-edit';
import type { TeamMember } from '@/lib/team-availability';

/** The Team view (#1878) over a week or a month: one view each in the view menu. */
export type TeamViewMode = 'team-week' | 'team-month';

export type CalendarViewMode = 'month' | 'week' | 'day' | 'agenda' | TeamViewMode | 'tasks';

/** What a calendar was made to hold besides, or instead of, events. */
export type TaskCalendarKind = 'tasks' | 'both';

export type CalendarStoreSet = (partial: Partial<CalendarStore> | ((state: CalendarStore) => Partial<CalendarStore>)) => void;

export interface ICalSubscription {
  id: string;
  url: string;
  calendarId: string;
  // The JMAP account this subscription belongs to. Optional for back-
  // compat with subs persisted before multi-account scoping landed -
  // legacy entries with no accountId are shown only in whichever account
  // the user has active (treated as floating). New subs always set it.
  accountId?: string;
  /**
   * The login that owns the subscription (subscriptionOwner()). A JMAP
   * account id alone is not unique - two servers hand out the same small
   * ids - so a subscription is only refreshed or removed through the login
   * it was created with. Missing on subscriptions created before this was
   * recorded; those are adopted once their calendar is found in the account.
   */
  owner?: string;
  name: string;
  color: string;
  refreshInterval: number; // minutes
  lastRefreshed: string | null;
  updatedAt?: string;
}

/**
 * One connected JMAP account. When the Pro shell aggregates calendars from
 * every logged-in account, the page hands the calendar store a list of
 * these so we can fetch + tag each account's data with its local app-store
 * accountId (used to route mutations back to the right client).
 */
export interface CalendarAccountClient {
  localAccountId: string;
  client: IJMAPClient;
}

interface FetchEventsOptions {
  /** Reload without flipping `isLoadingEvents` (background refresh after a mutation). */
  silent?: boolean;
  /**
   * Reload only these accounts' events and keep the others' (a push named
   * them as changed). The whole range is loaded again while the calendar
   * shows several logins or a plugin edits the loaded events.
   */
  accountIds?: readonly string[];
  /** Internal: follow-up reload triggered by a UID collision across accounts (prevents loops). */
  fromUidCollision?: boolean;
}

export interface CalendarStore {
  calendars: Calendar[];
  events: CalendarEvent[];
  selectedDate: Date;
  viewMode: CalendarViewMode;
  selectedCalendarIds: string[];
  /** The user picked the visible calendars by hand: an empty pick hides them all. */
  calendarSelectionChosen: boolean;
  /** Calendars the last fetch returned: one not in it is new and starts shown (#1372). Null before the first record. */
  knownCalendarIds: string[] | null;
  selectedEventId: string | null;
  isLoading: boolean;
  isLoadingEvents: boolean;
  supportsCalendar: boolean;
  error: string | null;
  /**
   * The last range load failed. The events loaded before it stay, and the
   * calendar says they may be out of date. Only a successful range load
   * clears it, so other actions that reset `error` leave it alone.
   */
  eventsLoadError: boolean;
  /** The range last asked for, loaded or not: push and refresh reload it. */
  dateRange: { start: string; end: string } | null;
  // The user's ParticipantIdentity list (calendar addresses to organise
  // as); the default one is used as organizer of new invitations.
  participantIdentities: CalendarParticipantIdentity[];
  fetchParticipantIdentities: (client: IJMAPClient) => Promise<void>;
  setDefaultParticipantIdentity: (client: IJMAPClient, id: string) => Promise<void>;

  setSupported: (supported: boolean) => void;
  /** `background`: a load nobody on screen waits for (start-up off its page); it goes after what someone waits for.
   *  `joinRunning`: nothing changed, the list is only needed: a load already running for the login will do. */
  fetchCalendars: (client: IJMAPClient, options?: { background?: boolean; joinRunning?: boolean }) => Promise<void>;
  fetchEvents: (client: IJMAPClient, start: string, end: string, options?: FetchEventsOptions) => Promise<void>;
  /**
   * The logins the calendar shows while it shows several (Pro shell, or two
   * signed-in logins: pim-12); null for the active login only. While set,
   * fetchCalendars and fetchEvents load all of them, so a push or a refresh
   * that names one client keeps the merged list.
   */
  accountClients: CalendarAccountClient[] | null;
  accountClientsActiveId: string | null;
  setAccountClients: (accounts: CalendarAccountClient[] | null, activeLocalAccountId?: string | null) => void;
  /** `activeLocalAccountId`: the login whose calendars un-namespaced selected ids name. */
  fetchAllAccountsCalendars: (accounts: CalendarAccountClient[], activeLocalAccountId?: string | null, options?: { joinRunning?: boolean }) => Promise<void>;
  fetchAllAccountsEvents: (accounts: CalendarAccountClient[], start: string, end: string, options?: FetchEventsOptions) => Promise<void>;
  createEvent: (client: IJMAPClient, event: Partial<CalendarEvent>, sendSchedulingMessages?: boolean) => Promise<CalendarEvent | null>;
  updateEvent: (
    client: IJMAPClient,
    id: string,
    updates: Partial<CalendarEvent>,
    sendSchedulingMessages?: boolean,
    options?: EventUpdateOptions,
  ) => Promise<boolean>;
  /**
   * Moves an event (or whole recurring series) into a calendar of another
   * account (a shared calendar on the same server, or another signed-in login).
   * Reads fresh, creates there unchanged with `sendSchedulingMessages: false`,
   * compares, re-reads and destroys the original with `ifInState`. Resolves to
   * null when a plugin stopped it.
   */
  moveEventToAccount: (
    client: IJMAPClient,
    event: CalendarEvent,
    destCalendarId: string,
    options?: {
      userEmails?: string[];
      scope?: 'this' | 'this_and_future' | 'all';
    },
  ) => Promise<CalendarEvent | null>;
  deleteEvent: (client: IJMAPClient, id: string, sendSchedulingMessages?: boolean) => Promise<boolean>;
  /**
   * `options.sentBy`: answering for the calendar's owner as their delegate
   * (`mailto:<user>`, lib/calendar-delegate.ts). Without it an old sentBy
   * on the participant is cleared, so the owner's own answer isn't sent
   * as the delegate's.
   */
  rsvpEvent: (client: IJMAPClient, eventId: string, participantId: string, status: string, replyTo?: Record<string, string> | null, scope?: 'occurrence' | 'series', options?: { sentBy?: string }) => Promise<boolean>;
  /**
   * Create `events` in the calendar, linking those whose UID the account
   * already has; resolves to how many were created or linked, or null when a
   * plugin stopped the import. With `throwIfNoneImported`, rejects with the
   * server's first refusal (its SetError type kept) when none was. With
   * `sendSchedulingMessages`, the server sends the iTIP messages the new
   * events call for (joining a forwarded invitation sends the REPLY). With
   * `userEmails` (the import dialog), an event whose organizer is someone
   * else and that does not invite the user is imported as the user's own,
   * without organizer and participants.
   */
  importEvents: (
    client: IJMAPClient,
    events: Partial<CalendarEvent>[],
    calendarId: string,
    options?: ImportEventsOptions,
  ) => Promise<number | null>;
  updateCalendar: (client: IJMAPClient, calendarId: string, updates: Partial<Calendar>) => Promise<void>;
  /**
   * Subscribe to a calendar shared with the user, or unsubscribe (JMAP
   * isSubscribed, #1731). Shown at once, undone if the server says no.
   */
  setCalendarSubscribed: (client: IJMAPClient, calendarId: string, isSubscribed: boolean) => Promise<void>;
  /** Store `orderedIds` in that order by renumbering their sortOrder. */
  reorderCalendars: (client: IJMAPClient, orderedIds: string[]) => Promise<void>;
  setDefaultCalendar: (client: IJMAPClient, calendarId: string) => Promise<void>;
  shareCalendar: (client: IJMAPClient, calendarId: string, principalId: string, rights: CalendarRights | null) => Promise<void>;
  createCalendar: (client: IJMAPClient, calendar: Partial<Calendar>, options?: CreateCalendarOptions, targetAccountId?: string) => Promise<Calendar | null>;
  removeCalendar: (client: IJMAPClient, calendarId: string) => Promise<void>;
  /** How many events clearCalendarEvents would remove; a series counts once. */
  countCalendarEvents: (client: IJMAPClient, calendarId: string) => Promise<number>;
  clearCalendarEvents: (client: IJMAPClient, calendarId: string) => Promise<number>;
  setSelectedDate: (date: Date) => void;
  /** The view picked by the user, kept as their calendar view. */
  setViewMode: (mode: CalendarViewMode) => void;
  /**
   * Shows a view in this tab without keeping it as the user's view: a link
   * like /calendar/month/<date> (one a restored tab reloads with too) must not
   * replace the view picked since (#1727).
   */
  showViewMode: (mode: CalendarViewMode) => void;
  toggleCalendarVisibility: (calendarId: string) => void;
  /**
   * Task lists the tasks view leaves out. The tasks view filters by these,
   * not by the grid's calendar selection, so a task-only list (which the
   * grid never shows) has its tasks listed (pim-1).
   */
  hiddenTaskListIds: string[];
  toggleTaskListVisibility: (calendarId: string) => void;
  /**
   * The people on the Team view (#1878), per account (the auth store's
   * activeAccountId), kept on this device.
   */
  teamMembers: Record<string, TeamMember[]>;
  /** Adds someone to the account's Team view; an address already on it is left alone. */
  addTeamMember: (account: string, member: TeamMember) => void;
  removeTeamMember: (account: string, email: string) => void;
  /**
   * The calendar a new event last went into, per local account ('' with one
   * account): new events, quick create and imports preselect it (pim-p2-4).
   */
  lastEventCalendarIds: Record<string, string>;
  /**
   * Calendars made in this browser to hold tasks, by login and server id
   * (taskKindKey). The server doesn't report it, see withTaskKinds.
   */
  taskCalendarKinds: Record<string, TaskCalendarKind>;
  rememberEventCalendar: (calendar: { id: string; localAccountId?: string }) => void;
  setSelectedEventId: (id: string | null) => void;
  clearState: () => void;

  // iCal subscriptions
  icalSubscriptions: ICalSubscription[];
  deletedSubscriptionIds: Record<string, string>;
  addICalSubscription: (client: IJMAPClient, url: string, name: string, color: string, refreshInterval?: number) => Promise<ICalSubscription | null>;
  updateICalSubscription: (client: IJMAPClient, subscriptionId: string, updates: { url?: string; name?: string; color?: string; refreshInterval?: number }) => Promise<void>;
  removeICalSubscription: (client: IJMAPClient, subscriptionId: string) => Promise<void>;
  refreshICalSubscription: (client: IJMAPClient, subscriptionId: string) => Promise<void>;
  /** Drop every subscription of a signed-out login (its feed URLs are secrets). */
  forgetICalSubscriptions: (owner: string) => void;
  /** Drop all subscriptions, e.g. once nobody is signed in any more. */
  clearICalSubscriptions: () => void;
  refreshAllSubscriptions: (client: IJMAPClient) => Promise<void>;
  isSubscriptionCalendar: (calendarId: string) => boolean;

  applySyncedState: (
    subscriptions: unknown,
    deletedSubscriptionIds: unknown,
    opts: { merge: boolean; owner?: string }
  ) => void;
}

/** Options of a calendar import (CalendarState.importEvents). */
export interface ImportEventsOptions {
  throwIfNoneImported?: boolean;
  sendSchedulingMessages?: boolean;
  /** The user's calendar addresses; given, a foreign published event is imported as the user's own. */
  userEmails?: string[];
  /**
   * Told once, after the import, how many events aren't in the calendar and
   * the first reason. `interrupted`: for some the server never answered, so
   * importing them again can add them.
   */
  onRefused?: (count: number, reason: string, interrupted: boolean) => void;
}

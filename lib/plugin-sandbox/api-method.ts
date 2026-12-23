// The shape of one plugin API method on the host. Each API area exports a
// table of these; host-api.ts joins the tables into the one method list that
// dispatchApiCall checks every call against.

import type { InstalledPlugin, Permission } from '../plugin-types';
import type { EventStreamSink } from './event-streams';
import type { StreamSink } from './proxy-client';

/** What the bridge knows about the frame a call came from. */
export interface ApiCallContext {
  /** The frame runs in the privileged (same-origin) tier. */
  privileged?: boolean;
  /** Where proxy.fetch streams a response body. */
  sink?: StreamSink;
  /** Where http.openEventStream delivers events. */
  eventSink?: EventStreamSink;
  /** Aborts when the frame goes, for toasts and notices it owns. */
  toastSignal?: AbortSignal;
  frame?: 'background' | 'slot';
  frameElement?: Element;
  /** Runs one of the calling frame's own handlers (a prompt's validator). */
  hookTarget?: { invokeHook(hookName: string, args: unknown[]): Promise<unknown> };
}

/**
 * Calls of all methods with the same `kind` count together, per plugin. The
 * numbers are for a plugin that runs away: nothing a person does with one,
 * a first sync of a large address book included, comes near them.
 */
export interface RateLimit {
  kind: string;
  max: number;
  /** One minute when not given. */
  windowMs?: number;
}

const TEN_MINUTES = 10 * 60_000;

/** The limits of the writing methods. */
export const WRITE_RATES = {
  // In bulk: the Birthdays plugin's first sync writes one event per contact,
  // one after the other. So a long window, with room for a burst.
  calendar: { kind: 'calendar-write', max: 1000, windowMs: TEN_MINUTES },
  tasks: { kind: 'task-write', max: 1000, windowMs: TEN_MINUTES },
  contacts: { kind: 'contact-write', max: 1000, windowMs: TEN_MINUTES },
  templates: { kind: 'template-write', max: 500, windowMs: TEN_MINUTES },
  // Inbox Category Tabs takes its keywords off page by page, 50 messages to
  // each `email.query`, of which it has 120 a minute.
  keywords: { kind: 'keyword-write', max: 6000 },
  uploads: { kind: 'upload', max: 300 },
  tags: { kind: 'tag-settings', max: 120 },
  sieve: { kind: 'sieve', max: 120 },
  // Each is one decision of the user's.
  identities: { kind: 'identity-write', max: 60 },
  settings: { kind: 'settings-write', max: 30 },
  filters: { kind: 'filter-create', max: 60 },
  vacation: { kind: 'vacation-write', max: 10 },
  // Each sends a mail to an organizer.
  invitationAnswers: { kind: 'invitation-answer', max: 10 },
} as const satisfies Record<string, RateLimit>;

export interface ApiMethod {
  /**
   * The permission the plugin needs, checked before `run`. null when the
   * method needs none, or checks its own per call (the slot catalogue, the
   * view a call opens).
   */
  permission: Permission | null;
  /**
   * Only the privileged tier may call it, whatever the plugin was granted:
   * raw message bytes, raw submission, the user's keys.
   */
  privileged?: true;
  /** How often one plugin may call it (RateLimit), counted before `run`. Methods without one may count by themselves. */
  rate?: RateLimit;
  run(plugin: InstalledPlugin, args: unknown[], context: ApiCallContext | undefined): unknown;
}

export type ApiMethods = Readonly<Record<string, ApiMethod>>;

/**
 * Deep links (permalinks) for every app surface.
 *
 * The app is a single client-side shell per surface, so the URL is not what
 * mounts a view - it is a serialisation of the view the user is looking at.
 * This module owns that serialisation in both directions:
 *
 *   build*  - view state  → app-relative path (`/mail/message/abc`)
 *   parse*  - route segments → a typed "intent" the surface applies on mount
 *
 * Paths produced here are *app-relative*: no locale prefix and no mount
 * prefix. Use `appPath()` (or `appUrl()` for something copyable) to turn one
 * into a real URL, so subpath deploys (NEXT_PUBLIC_BASE_PATH) and every
 * NEXT_PUBLIC_LOCALE_PREFIX mode are handled in exactly one place.
 *
 * Nothing here throws or 404s on bad input: an unparseable link resolves to
 * `null` and the surface falls back to its default view. Old links degrade,
 * they don't break.
 */

import { routing } from '@/i18n/routing';
import { getLocaleFromPath, getPathPrefix, withBasePath } from '@/lib/browser-navigation';
import {
  UNIFIED_MAILBOX_IDS,
  UNIFIED_ROLE_BY_ID,
  CROSS_VIEW_IDS,
  CROSS_VIEW_BY_ID,
  isCustomView,
  type Mailbox,
} from '@/lib/jmap/types';
import type { CalendarViewMode } from '@/stores/calendar/types';
import { splitScopedId } from '@/lib/jmap/scoped-ids';

/** Sentinel mailbox id for the virtual "Scheduled" view (see the mail page). */
export const SCHEDULED_MAILBOX_ID = '__scheduled__';

/**
 * Sidebar-only id for a shared account's "Scheduled" row. The store keeps a
 * single virtual scheduled mailbox (SCHEDULED_MAILBOX_ID); the account is
 * carried alongside it as a view scope, so this suffixed form never reaches
 * the store or a deep link.
 */
export const scopedScheduledMailboxId = (accountId: string) => `${SCHEDULED_MAILBOX_ID}:${accountId}`;

/** Splits a (possibly account-scoped) scheduled id into its parts. */
export function parseScheduledMailboxId(mailboxId: string): { isScheduled: boolean; accountId: string | null } {
  if (mailboxId === SCHEDULED_MAILBOX_ID) return { isScheduled: true, accountId: null };
  if (mailboxId.startsWith(`${SCHEDULED_MAILBOX_ID}:`)) {
    return { isScheduled: true, accountId: mailboxId.slice(SCHEDULED_MAILBOX_ID.length + 1) || null };
  }
  return { isScheduled: false, accountId: null };
}

// ---------------------------------------------------------------------------
// URL assembly
// ---------------------------------------------------------------------------

/**
 * Turns an app-relative path into one the browser can navigate to, applying
 * the configured locale prefix and the deployment's mount prefix.
 *
 *   appPath('/mail/message/abc')              // prefix "never"  → /mail/message/abc
 *   appPath('/mail/message/abc', 'de')        // prefix "always" → /de/mail/message/abc
 *   appPath('/mail', 'en')                    // "as-needed", default locale → /mail
 *
 * `locale` defaults to the locale in the current URL, so callers in event
 * handlers don't have to thread it through.
 */
export function appPath(path: string, locale?: string): string {
  const normalized = path === '' ? '/' : path;
  const resolved = locale ?? getLocaleFromPath();
  let withLocale = normalized;

  if (routing.localePrefix === 'always') {
    withLocale = `/${resolved}${normalized === '/' ? '' : normalized}`;
  } else if (routing.localePrefix === 'as-needed' && resolved !== routing.defaultLocale) {
    withLocale = `/${resolved}${normalized === '/' ? '' : normalized}`;
  }

  return withBasePath(withLocale);
}

/**
 * Absolute URL for an app-relative path - what "Copy link" puts on the
 * clipboard. Falls back to the bare path during SSR, where there is no origin.
 */
export function appUrl(path: string, locale?: string): string {
  const resolved = appPath(path, locale);
  if (typeof window === 'undefined') return resolved;
  return `${window.location.origin}${resolved}`;
}

/** Percent-encodes an opaque id for use as a single path segment. */
function encodeSegment(value: string): string {
  return encodeURIComponent(value);
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    // A malformed %-sequence is a broken link, not a crash: use it verbatim
    // and let the surface's "not found" path handle it.
    return value;
  }
}

// ---------------------------------------------------------------------------
// Mail
// ---------------------------------------------------------------------------

/**
 * Readable aliases for folders that have no stable server-side id: the virtual
 * unified / cross-account views and the client-side Scheduled view.
 */
const VIRTUAL_FOLDER_ALIASES: Record<string, string> = {
  scheduled: SCHEDULED_MAILBOX_ID,
  'unified-inbox': UNIFIED_MAILBOX_IDS.inbox,
  'unified-sent': UNIFIED_MAILBOX_IDS.sent,
  'unified-drafts': UNIFIED_MAILBOX_IDS.drafts,
  'unified-trash': UNIFIED_MAILBOX_IDS.trash,
  'unified-archive': UNIFIED_MAILBOX_IDS.archive,
  'unified-junk': UNIFIED_MAILBOX_IDS.junk,
  'cross-unread': CROSS_VIEW_IDS.unread,
  'cross-starred': CROSS_VIEW_IDS.starred,
  'cross-all': CROSS_VIEW_IDS.all,
};

const VIRTUAL_ALIAS_BY_ID: Record<string, string> = Object.fromEntries(
  Object.entries(VIRTUAL_FOLDER_ALIASES).map(([alias, id]) => [id, alias]),
);

/** Mailbox roles that get a readable alias instead of their opaque JMAP id. */
const ALIASED_ROLES = new Set(['inbox', 'sent', 'drafts', 'trash', 'archive', 'junk']);

/**
 * `accountId` is the local account (AccountEntry.id). `slot` names the
 * login by its cookie slot instead - what a push notification knows.
 */
export type MailDeepLink =
  | { kind: 'folder'; ref: string; accountId?: string; slot?: number; ownerAccountId?: string }
  | {
    kind: 'message'; id: string; accountId?: string; slot?: number; fullscreen?: boolean; ownerAccountId?: string; reply?: boolean;
    /** A team note in the message's conversation to show (a mention's notification). */
    note?: string;
    /**
     * The folder this message was open in. The Mail tab names it in its
     * address, so a reload restores the message beside the list instead of
     * opening it as an email tab (#2239). A message permalink has none.
     */
    folderRef?: string;
  }
  | { kind: 'thread'; id: string; accountId?: string; slot?: number; ownerAccountId?: string };

export interface MailLinkState {
  mailboxId: string | null;
  emailId: string | null;
  threadId: string | null;
  /**
   * The JMAP account a linked message or conversation lives in, when it is not
   * the login's own: email ids repeat across accounts (#1351).
   */
  ownerAccountId?: string | null;
  /** The login (AccountEntry.id) reaching it. */
  loginId?: string | null;
  /** Open a message link alone, without sidebar and list. */
  fullscreen?: boolean;
}

/**
 * The URL-facing reference for a mailbox: a virtual alias, a role name, or the
 * raw JMAP id for custom folders (whose ids are the only thing that is stable).
 */
export function buildFolderRef(mailboxId: string, mailboxes: Mailbox[] = []): string {
  const virtual = VIRTUAL_ALIAS_BY_ID[mailboxId];
  if (virtual) return virtual;

  const mailbox = mailboxes.find((m) => m.id === mailboxId);
  // A folder of a shared account goes by its role or bare id within that
  // account; `folderOwner` adds the account to the address.
  const owner = folderOwner(mailboxId, mailboxes);
  if (mailbox?.role && ALIASED_ROLES.has(mailbox.role) && (!mailbox.isShared || owner)) {
    return mailbox.role;
  }
  if (owner) return mailbox?.originalId ?? splitScopedId(mailboxId)?.id ?? mailboxId;
  return mailboxId;
}

/**
 * The shared account a folder belongs to, for `?owner=` in its address, so a
 * shared Inbox reads `/mail/folder/inbox?owner=<account>` instead of its
 * scoped id. Null for the login's own folders.
 */
export function folderOwner(mailboxId: string, mailboxes: Mailbox[] = []): string | null {
  const mailbox = mailboxes.find((m) => m.id === mailboxId);
  if (!mailbox?.isShared) return null;
  return mailbox.accountId ?? splitScopedId(mailboxId)?.accountId ?? null;
}

/**
 * Inverse of `buildFolderRef`. Returns null when the reference matches nothing
 * in this account - a link to a folder that was deleted or belongs elsewhere.
 *
 * Exact ids are checked before aliases so a custom folder whose id happens to
 * read like an alias still resolves to itself.
 */
export function resolveFolderRef(ref: string, mailboxes: Mailbox[] = [], ownerAccountId?: string): string | null {
  const decoded = decodeSegment(ref);

  if (ownerAccountId) {
    const owned = mailboxes.filter((mailbox) => mailbox.accountId === ownerAccountId);
    const exact = owned.find((mailbox) => mailbox.id === decoded)
      ?? owned.find((mailbox) => mailbox.originalId === decoded);
    if (exact) return exact.id;
    return ALIASED_ROLES.has(decoded)
      ? owned.find((mailbox) => mailbox.role === decoded)?.id ?? null
      : null;
  }

  if (mailboxes.some((m) => m.id === decoded)) return decoded;

  const virtual = VIRTUAL_FOLDER_ALIASES[decoded];
  if (virtual) return virtual;

  if (ALIASED_ROLES.has(decoded)) {
    const byRole = mailboxes.find((m) => m.role === decoded && !m.isShared)
      ?? mailboxes.find((m) => m.role === decoded);
    if (byRole) return byRole.id;
    return null;
  }

  // Unknown id: the mailbox list may simply not be loaded yet, so hand it back
  // and let the caller decide (it re-runs once mailboxes arrive).
  return decoded || null;
}

/**
 * The folder a message link names beside its message (`folderRef`), or null:
 * none named, or one that isn't in `mailboxes`. A folder of the account the
 * message is in, or a view over several accounts, which belongs to none.
 */
export function messageLinkFolder(link: MailDeepLink, mailboxes: Mailbox[], ownAccountId?: string): string | null {
  if (link.kind !== 'message' || !link.folderRef) return null;
  const owner = link.ownerAccountId === ownAccountId ? undefined : link.ownerAccountId;
  const id = resolveFolderRef(link.folderRef, mailboxes, owner)
    ?? (Object.hasOwn(VIRTUAL_FOLDER_ALIASES, link.folderRef) ? VIRTUAL_FOLDER_ALIASES[link.folderRef] : null);
  return id && (isVirtualFolder(id) || mailboxes.some((m) => m.id === id)) ? id : null;
}

/** Whether a folder id is a view over several folders or accounts, not a folder on the server. */
export function isVirtualFolder(mailboxId: string): boolean {
  return Object.hasOwn(VIRTUAL_ALIAS_BY_ID, mailboxId);
}

/** The parts of the mail list's state that decide what a folder link shows. */
export interface OpenFolderView {
  selectedMailbox: string;
  isUnifiedView: boolean;
  isScheduledView: boolean;
  selectedKeyword: string | null;
  hasSearch: boolean;
}

/**
 * Whether a folder link names the plain folder the list already shows.
 *
 * The address bar carries the open folder (`buildMailPath`), so reloading the
 * page hands that folder back as a link once the boot fetch has loaded it.
 * Selecting it again would only fetch the same list a second time under the
 * loading overlay. Virtual views are never "already open" at boot: the boot
 * fetch does not load them.
 */
export function isFolderLinkOpen(mailboxId: string, view: OpenFolderView): boolean {
  if (VIRTUAL_ALIAS_BY_ID[mailboxId]) return false;
  return (
    mailboxId === view.selectedMailbox &&
    !view.isUnifiedView &&
    !view.isScheduledView &&
    !view.selectedKeyword &&
    !view.hasSearch
  );
}

/**
 * The canonical path for the current mail view. Returns `/mail` for the bare
 * list so the address bar stays clean when nothing is open.
 *
 * A thread wins over a single message: when the conversation view is open the
 * thread is what the user is looking at.
 */
export function buildMailPath(state: MailLinkState, mailboxes: Mailbox[] = []): string {
  const query = (fullscreen: boolean) => {
    const params = new URLSearchParams();
    if (state.loginId) params.set('account', state.loginId);
    if (state.ownerAccountId) params.set('owner', state.ownerAccountId);
    if (fullscreen) params.set('view', 'fullscreen');
    const qs = params.toString();
    return qs ? `?${qs}` : '';
  };
  if (state.threadId) return `/mail/thread/${encodeSegment(state.threadId)}${query(false)}`;
  if (state.emailId) return `/mail/message/${encodeSegment(state.emailId)}${query(!!state.fullscreen)}`;
  // Custom view ids contain a private label, not a shareable folder id.
  if (state.mailboxId && isCustomView(state.mailboxId)) return '/mail';
  if (state.mailboxId) {
    const params = new URLSearchParams();
    if (state.loginId) params.set('account', state.loginId);
    const owner = folderOwner(state.mailboxId, mailboxes);
    if (owner) params.set('owner', owner);
    const qs = params.toString();
    return `/mail/folder/${encodeSegment(buildFolderRef(state.mailboxId, mailboxes))}${qs ? `?${qs}` : ''}`;
  }
  return '/mail';
}

export function mailDeepLinkPath(link: MailDeepLink): string {
  if (link.kind === 'folder' && isCustomView(link.ref)) return '/mail';
  const params = new URLSearchParams();
  if ('accountId' in link && link.accountId) params.set('account', link.accountId);
  if (link.slot !== undefined) params.set('slot', String(link.slot));
  if (link.ownerAccountId) params.set('owner', link.ownerAccountId);
  if (link.kind === 'message') {
    if (link.fullscreen) params.set('view', 'fullscreen');
    if (link.reply) params.set('reply', '1');
    if (link.note) params.set('note', link.note);
    if (link.folderRef) params.set('folder', link.folderRef);
  }
  const query = params.toString();
  const segment = link.kind === 'folder' ? link.ref : link.id;
  return `/mail/${link.kind}/${encodeSegment(segment)}${query ? `?${query}` : ''}`;
}

/**
 * The mail link of a real browser address (any mount or locale prefix): a
 * folder, message or conversation link, or the legacy `/mail?email=<id>`.
 * Null for any other address. Read before the shell renders, when only the
 * address bar can tell a reload of a link from a plain visit to the app.
 */
export function mailLinkFromLocation(pathname: string, search: string): MailDeepLink | null {
  const params = new URLSearchParams(search);
  const match = /(?:^|\/)mail\/(folder|message|thread)\/([^/]+)/.exec(pathname);
  if (match) return parseMailPath([match[1], match[2]], params);
  return /(?:^|\/)mail\/?$/.test(pathname) ? parseMailPath([], params) : null;
}

/**
 * The folder a page opened on `link` shows while the link is still being
 * applied, so the list never shows another folder first: the folder a folder
 * link names or a message link names beside its message, else the inbox of the
 * account a message or conversation link is in (`?owner=`, else the login's own). Null when the link names another login
 * (it switches to that login first), a virtual view, or nothing in
 * `mailboxes`: the caller's own default stands then.
 */
export function linkStartFolder(
  link: MailDeepLink | null,
  mailboxes: Mailbox[],
  activeLogin: string | null | undefined,
): string | null {
  if (!link || !isLinkInLogin(link, activeLogin)) return null;
  const beside = messageLinkFolder(link, mailboxes);
  if (beside) return isVirtualFolder(beside) ? null : beside;
  const id = resolveFolderRef(link.kind === 'folder' ? link.ref : 'inbox', mailboxes, link.ownerAccountId);
  return id && mailboxes.some((m) => m.id === id) ? id : null;
}

/**
 * Whether a link is read through the login on screen: it names that login or
 * none. A login named by its cookie slot (a push notification) is left to the
 * link's own handling.
 */
export function isLinkInLogin(link: MailDeepLink, activeLogin: string | null | undefined): boolean {
  return link.slot === undefined && (!link.accountId || link.accountId === activeLogin);
}

/** Whether a folder is in the JMAP account a link names; without one, the login's own. */
export function isInLinkAccount(mailbox: Mailbox, ownerAccountId: string | undefined): boolean {
  return ownerAccountId ? mailbox.accountId === ownerAccountId : !mailbox.isShared;
}

/**
 * Parses the segments after `/mail`. Also accepts the legacy `?email=<id>`
 * query the push service worker used to emit, so notifications from an older
 * installed worker keep opening the right message.
 */
export function parseMailPath(
  segments: string[] = [],
  search?: URLSearchParams,
): MailDeepLink | null {
  const accountId = search?.get('account') ?? undefined;
  const rawSlot = search?.get('slot');
  const slotNumber = rawSlot != null && rawSlot !== '' ? Number(rawSlot) : NaN;
  const slot = Number.isInteger(slotNumber) && slotNumber >= 0 ? slotNumber : undefined;
  // `?view=fullscreen` asks for the message alone, no sidebar or list - what
  // a mail dragged out into a new browser tab opens as. The Pro shell always
  // opens message links as fullscreen email tabs and ignores the flag.
  const fullscreen = search?.get('view') === 'fullscreen' || undefined;
  const ownerAccountId = search?.get('owner') || undefined;
  // `?reply=1`, a notification's Reply: opens the reply composer once. Only
  // opens it: nothing a link says can send or change mail.
  const reply = search?.get('reply') === '1' || undefined;
  // `?note=<id>`, a mention's notification: the conversation opens at that note.
  const note = search?.get('note') || undefined;
  // `?folder=<ref>`: the message was open in the Mail tab of that folder, not
  // in a message tab of its own (mailTabPath, #2239).
  const folderRef = search?.get('folder') || undefined;
  const [kind, value] = segments;

  if (kind && value) {
    const id = decodeSegment(value);
    if (id) {
      if (kind === 'message') return { kind: 'message', id, accountId, slot, fullscreen, ownerAccountId, ...(folderRef ? { folderRef } : {}), ...(reply ? { reply } : {}), ...(note ? { note } : {}) };
      if (kind === 'thread') return { kind: 'thread', id, accountId, slot, ownerAccountId };
      if (kind === 'folder') return { kind: 'folder', ref: id, accountId, slot, ownerAccountId };
    }
  }

  const legacyEmail = search?.get('email');
  if (legacyEmail) return { kind: 'message', id: legacyEmail, accountId, slot };

  return null;
}

// ---------------------------------------------------------------------------
// Calendar
// ---------------------------------------------------------------------------

const CALENDAR_VIEWS: CalendarViewMode[] = ['month', 'week', 'day', 'agenda', 'team-week', 'team-month', 'tasks'];

export type CalendarDeepLink =
  | { kind: 'event'; id: string; accountId?: string; login?: string; recurrenceId?: string }
  | { kind: 'view'; view: CalendarViewMode; date: Date | null };

export interface CalendarLinkState {
  view: CalendarViewMode;
  date: Date | null;
  eventId?: string | null;
  /** Which occurrence of the series `eventId` names. */
  recurrenceId?: string | null;
  /** JMAP account owning the event - needed for shared/secondary calendars. */
  accountId?: string | null;
  /** Connected-account id (login) reaching the event, when not the active one (global search). */
  login?: string | null;
}

/** `YYYY-MM-DD` in local time - the date the user sees, not a UTC shift of it. */
export function formatLinkDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Parses `YYYY-MM-DD` as a local-midnight Date. Returns null if malformed. */
export function parseLinkDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [, y, m, d] = match;
  const date = new Date(Number(y), Number(m) - 1, Number(d));
  if (Number.isNaN(date.getTime())) return null;
  // Rejects impossible dates that Date silently rolls over (2026-02-31).
  if (date.getMonth() !== Number(m) - 1 || date.getDate() !== Number(d)) return null;
  return date;
}

/**
 * What a link to an open event carries: the id its server knows it by, which
 * the link reads back with CalendarEvent/get. The calendar's own ids are not
 * that id. An occurrence the browser expanded is `<series id>:<recurrence id>`,
 * which no server has, so after a save the link said the event was no longer
 * available; it links to its series and says which occurrence it is. A login's or
 * a shared calendar's prefix comes off too, with the login named when it isn't the
 * active one.
 */
export function calendarEventLinkState(
  event: { id: string; originalId?: string; accountId?: string; localAccountId?: string; recurrenceId?: string | null },
  activeLogin?: string | null,
): Pick<CalendarLinkState, 'eventId' | 'recurrenceId' | 'accountId' | 'login'> {
  return {
    eventId: event.originalId || event.id,
    ...(event.recurrenceId ? { recurrenceId: event.recurrenceId } : {}),
    accountId: event.accountId ?? null,
    login: event.localAccountId && activeLogin && event.localAccountId !== activeLogin ? event.localAccountId : null,
  };
}

export function buildCalendarPath(state: CalendarLinkState): string {
  if (state.eventId) {
    const path = `/calendar/event/${encodeSegment(state.eventId)}`;
    const params = new URLSearchParams();
    if (state.recurrenceId) params.set('on', state.recurrenceId);
    if (state.accountId) params.set('account', state.accountId);
    if (state.login) params.set('login', state.login);
    const query = params.toString();
    return query ? `${path}?${query}` : path;
  }
  if (!state.date) return `/calendar/${state.view}`;
  return `/calendar/${state.view}/${formatLinkDate(state.date)}`;
}

export function parseCalendarPath(
  segments: string[] = [],
  search?: URLSearchParams,
): CalendarDeepLink | null {
  const [first, second] = segments;
  if (!first) return null;

  if (first === 'event') {
    const id = second ? decodeSegment(second) : '';
    if (!id) return null;
    const recurrenceId = search?.get('on');
    return { kind: 'event', id, accountId: search?.get('account') ?? undefined, login: search?.get('login') ?? undefined, ...(recurrenceId ? { recurrenceId } : {}) };
  }

  if ((CALENDAR_VIEWS as string[]).includes(first)) {
    return {
      kind: 'view',
      view: first as CalendarViewMode,
      date: second ? parseLinkDate(second) : null,
    };
  }

  // A bare date with no view (`/calendar/2026-08-06`) keeps the user's view.
  const date = parseLinkDate(first);
  if (date) return { kind: 'view', view: 'month', date };

  return null;
}

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------

export type ContactDeepLink =
  | { kind: 'contact'; id: string; edit: boolean; fromEmail: boolean }
  | { kind: 'create'; email?: string; name?: string; fromEmail: boolean };

export interface ContactLinkState {
  contactId: string | null;
  editing?: boolean;
}

export function buildContactsPath(state: ContactLinkState): string {
  if (!state.contactId) return '/contacts';
  const path = `/contacts/${encodeSegment(state.contactId)}`;
  return state.editing ? `${path}/edit` : path;
}

/**
 * Parses `/contacts/<id>[/edit]` plus the legacy query form the email viewer
 * used to build (`?contactId=`, `?addEmail=`, `?addName=`, `?from=email`).
 * Both are still emitted by plugins and bookmarks, so both are supported.
 */
export function parseContactsPath(
  segments: string[] = [],
  search?: URLSearchParams,
): ContactDeepLink | null {
  const fromEmail = search?.get('from') === 'email';
  const [first, second] = segments;

  if (first === 'new') {
    return {
      kind: 'create',
      email: search?.get('email') ?? search?.get('addEmail') ?? undefined,
      name: search?.get('name') ?? search?.get('addName') ?? undefined,
      fromEmail,
    };
  }

  if (first) {
    const id = decodeSegment(first);
    if (id) return { kind: 'contact', id, edit: second === 'edit', fromEmail };
  }

  const legacyId = search?.get('contactId');
  if (legacyId) {
    return { kind: 'contact', id: legacyId, edit: search?.get('view') === 'edit', fromEmail };
  }

  const addEmail = search?.get('addEmail');
  const addName = search?.get('addName');
  if (addEmail || addName) {
    return { kind: 'create', email: addEmail ?? undefined, name: addName ?? undefined, fromEmail };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export interface FilesDeepLink {
  /** Absolute folder path inside the drive, always leading-slashed. */
  path: string;
  /** File name to preview once the folder has loaded, if the link named one. */
  preview?: string;
  /**
   * A node of a drive shared with the user, or a page of such a drive, by the
   * id the Files store lists it under ("<owner>:<id>"). It has no path under
   * the user's own root; the Files app opens where it is listed instead.
   */
  shared?: string;
  /**
   * The login whose drive the link is into, in the Pro shell, which shows one
   * of several there: the same path or id is another file in every other login.
   */
  login?: string;
}

/** Adds the login to a Files address (see FilesDeepLink.login). */
export function withFilesLogin(path: string, login: string | null | undefined): string {
  if (!login) return path;
  return `${path}${path.includes('?') ? '&' : '?'}login=${encodeURIComponent(login)}`;
}

export function buildFilesPath(currentPath: string, preview?: string | null): string {
  const parts = currentPath.split('/').filter(Boolean).map(encodeSegment);
  const base = parts.length > 0 ? `/files/${parts.join('/')}` : '/files';
  return preview ? `${base}?preview=${encodeURIComponent(preview)}` : base;
}

/** The query of a link into a shared drive (see FilesDeepLink.shared), leading `?` included. */
export function sharedFilesSearch(id: string, preview?: string | null): string {
  const query = `?shared=${encodeURIComponent(id)}`;
  return preview ? `${query}&preview=${encodeURIComponent(preview)}` : query;
}

export function buildSharedFilesPath(id: string, preview?: string | null): string {
  return `/files${sharedFilesSearch(id, preview)}`;
}

export function parseFilesPath(
  segments: string[] = [],
  search?: URLSearchParams,
): FilesDeepLink | null {
  const parts = segments.map(decodeSegment).filter(Boolean);
  const preview = search?.get('preview') ?? undefined;
  const shared = search?.get('shared') || undefined;
  const login = search?.get('login') || undefined;
  if (parts.length === 0 && !preview && !shared && !login) return null;
  return { path: `/${parts.join('/')}`, preview, ...(shared ? { shared } : {}), ...(login ? { login } : {}) };
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** `/settings/<tab>`, or `/settings/<tab>/<section>` to land on one section of the page. */
export function buildSettingsPath(tabId: string | null | undefined, section?: string | null): string {
  if (!tabId) return '/settings';
  const base = `/settings/${encodeSegment(tabId)}`;
  return section ? `${base}/${encodeSegment(section)}` : base;
}

/**
 * The tab id from `/settings/<tab>[/<section>]`. Validation against the real
 * tab registry is the settings page's job - it owns the list and the
 * legacy-id migration.
 */
export function parseSettingsPath(segments: string[] = []): string | null {
  const [tab] = segments;
  return tab ? decodeSegment(tab) : null;
}

/** The section id from `/settings/<tab>/<section>`, if the link names one. */
export function parseSettingsSection(segments: string[] = []): string | null {
  const [, section] = segments;
  return section ? decodeSegment(section) : null;
}

// ---------------------------------------------------------------------------
// Surface routing (shared by the Pro shell and the login round-trip)
// ---------------------------------------------------------------------------

export type AppSurface = 'mail' | 'calendar' | 'tasks' | 'contacts' | 'files' | 'settings';

/**
 * Which surface an app-relative path belongs to, plus the segments after it.
 * `/` and `/mail` both mean mail; anything unrecognised returns null.
 */
export function matchSurface(
  path: string,
): { surface: AppSurface; segments: string[] } | null {
  let clean = path.split('?')[0].split('#')[0];

  // Accepts both app-relative paths and raw `window.location.pathname`, which
  // carries the mount prefix on subpath deployments.
  const prefix = getPathPrefix();
  if (prefix && (clean === prefix || clean.startsWith(`${prefix}/`))) {
    clean = clean.slice(prefix.length) || '/';
  }

  const parts = clean.split('/').filter(Boolean);

  // Drop a leading locale segment so this works under every prefix mode.
  if (parts.length > 0 && (routing.locales as readonly string[]).includes(parts[0])) {
    parts.shift();
  }

  if (parts.length === 0) return { surface: 'mail', segments: [] };

  const [head, ...rest] = parts;
  if (head === 'mail') return { surface: 'mail', segments: rest };
  if (head === 'calendar') return { surface: 'calendar', segments: rest };
  if (head === 'tasks') return { surface: 'tasks', segments: rest };
  if (head === 'contacts') return { surface: 'contacts', segments: rest };
  if (head === 'files') return { surface: 'files', segments: rest };
  if (head === 'settings') return { surface: 'settings', segments: rest };
  return null;
}

/** Re-exported for callers that need to spot a virtual folder alias. */
export { UNIFIED_ROLE_BY_ID, CROSS_VIEW_BY_ID };

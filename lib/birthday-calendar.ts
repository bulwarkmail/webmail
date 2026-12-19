import type { AddressBook, ContactCard, CalendarEvent, Calendar, PartialDate, Timestamp } from '@/lib/jmap/types';
import { getContactDisplayName } from '@/stores/contact-store';
import { stripLocalAccountPrefix } from '@/lib/cross-account-ids';
import { generateAccountId } from '@/lib/account-utils';
import { eachYearOfInterval, parseISO } from 'date-fns';
import { BIRTHDAY_CALENDAR_ID, BIRTHDAY_CALENDAR_COLOR } from './birthday-calendar-id';
export { BIRTHDAY_CALENDAR_ID, BIRTHDAY_CALENDAR_COLOR };

/**
 * Per-login address book overrides for the birthday calendar:
 * login (AccountEntry.id) -> address book id within that login -> included.
 * Omitted books are included. (`isSubscribed` is no guide: Stalwart creates every
 * address book but the default one with `isSubscribed: false`.)
 */
export type BirthdayAddressBookChoices = Record<string, Record<string, boolean>>;

/** Resolve the login id used to key `birthdayAddressBooks` for unprefixed books. */
export function resolveBirthdayLogin(
  activeAccountId: string | null | undefined,
  client?: { getUsername?: () => string; getServerUrl?: () => string } | null,
): string | null {
  if (activeAccountId) return activeAccountId;
  try {
    const username = client?.getUsername?.();
    const serverUrl = client?.getServerUrl?.();
    return username && serverUrl ? generateAccountId(username, serverUrl) : null;
  } catch {
    return null;
  }
}

export interface BirthdayEventOptions {
  addressBooks?: AddressBook[];
  choices?: BirthdayAddressBookChoices;
  activeLogin?: string | null;
}

type AddressBookRef = Pick<AddressBook, 'id'> & Partial<Pick<AddressBook, 'localAccountId'>>;

function birthdayBookKeyOf(book: Pick<AddressBook, 'id'> & Partial<Pick<AddressBook, 'localAccountId'>>, activeLogin?: string | null): { login: string; key: string } | null {
  const owner = book.localAccountId ?? activeLogin ?? null;
  if (!owner) return null;
  return { login: owner, key: stripLocalAccountPrefix(book.id, book.localAccountId) };
}

/** Whether `book` feeds the birthday calendar: the user's choice, else included. */
export function isAddressBookIncludedInBirthdays(
  book: AddressBookRef,
  choices?: BirthdayAddressBookChoices,
  activeLogin?: string | null,
): boolean {
  const at = choices ? birthdayBookKeyOf(book, activeLogin) : null;
  const explicit = at ? choices?.[at.login]?.[at.key] : undefined;
  return explicit !== false;
}

/** `choices` with `book` explicitly included or excluded from the birthday calendar. */
export function withBirthdayAddressBookChoice(
  choices: BirthdayAddressBookChoices,
  book: Pick<AddressBook, 'id'> & Partial<Pick<AddressBook, 'localAccountId'>>,
  activeLogin: string | null,
  included: boolean,
): BirthdayAddressBookChoices {
  const at = birthdayBookKeyOf(book, activeLogin);
  if (!at || choices[at.login]?.[at.key] === included) return choices;
  return { ...choices, [at.login]: { ...choices[at.login], [at.key]: included } };
}

/** Drop malformed entries from a stored or synced `birthdayAddressBooks` map. */
export function sanitizeBirthdayAddressBookChoices(value: unknown): BirthdayAddressBookChoices {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: BirthdayAddressBookChoices = {};
  for (const [login, books] of Object.entries(value as Record<string, unknown>)) {
    if (!books || typeof books !== 'object' || Array.isArray(books)) continue;
    const clean: Record<string, boolean> = {};
    for (const [bookId, included] of Object.entries(books as Record<string, unknown>)) {
      if (typeof included === 'boolean') clean[bookId] = included;
    }
    if (Object.keys(clean).length > 0) result[login] = clean;
  }
  return result;
}

/**
 * Keep contacts that belong to at least one included address book.
 * Contacts with no `addressBookIds` or when `addressBooks` is empty are kept.
 */
export function filterBirthdayContacts(
  contacts: ContactCard[],
  addressBooks?: AddressBook[],
  choices?: BirthdayAddressBookChoices,
  activeLogin?: string | null,
): ContactCard[] {
  if (!addressBooks || addressBooks.length === 0) return contacts;
  const excludedIds = new Set<string>();
  for (const book of addressBooks) {
    if (!isAddressBookIncludedInBirthdays(book, choices, activeLogin)) {
      excludedIds.add(book.id);
    }
  }
  if (excludedIds.size === 0) return contacts;
  return contacts.filter((contact) => {
    const activeBookIds = Object.entries(contact.addressBookIds ?? {})
      .filter(([, member]) => member)
      .map(([id]) => id);
    if (activeBookIds.length === 0) return true;
    return activeBookIds.some((id) => !excludedIds.has(id));
  });
}

/**
 * Virtual calendar object for the contact birthday calendar.
 */
export function createBirthdayCalendar(name?: string, color?: string): Calendar {
  return {
    id: BIRTHDAY_CALENDAR_ID,
    name: name || 'Birthdays',
    description: null,
    color: color || BIRTHDAY_CALENDAR_COLOR,
    sortOrder: 999,
    isSubscribed: true,
    isVisible: true,
    isDefault: false,
    includeInAvailability: 'none',
    defaultAlertsWithTime: null,
    defaultAlertsWithoutTime: null,
    timeZone: null,
    shareWith: null,
    myRights: {
      mayReadFreeBusy: true,
      mayReadItems: true,
      mayWriteAll: false,
      mayWriteOwn: false,
      mayUpdatePrivate: false,
      mayRSVP: false,
      mayShare: false,
      mayDelete: false,
    },
  };
}

/**
 * Extract month and day from an AnniversaryDate.
 * Returns null if the date cannot be parsed into month/day.
 */
function parseBirthdayDate(date: string | PartialDate | Timestamp): { month: number; day: number; year?: number } | null {
  if (typeof date === 'string') {
    // Could be ISO date string like "1990-05-15" or partial "--05-15"
    if (date.startsWith('--')) {
      // Partial date: --MM-DD
      const match = date.match(/^--(\d{2})-(\d{2})$/);
      if (match) {
        return { month: parseInt(match[1], 10), day: parseInt(match[2], 10) };
      }
      return null;
    }
    try {
      const parsed = parseISO(date);
      if (!isNaN(parsed.getTime())) {
        return {
          month: parsed.getMonth() + 1,
          day: parsed.getDate(),
          year: parsed.getFullYear(),
        };
      }
    } catch {
      return null;
    }
    return null;
  }

  if ('utc' in date && date['@type'] === 'Timestamp') {
    // Timestamp type. Its date is the UTC one: read in local time, a birthday
    // stored as midnight UTC lands on the day before anywhere west of UTC.
    try {
      const parsed = parseISO(date.utc);
      if (!isNaN(parsed.getTime())) {
        return {
          month: parsed.getUTCMonth() + 1,
          day: parsed.getUTCDate(),
          year: parsed.getUTCFullYear(),
        };
      }
    } catch {
      return null;
    }
    return null;
  }

  // PartialDate type
  const partial = date as PartialDate;
  if (partial.month && partial.day) {
    return {
      month: partial.month,
      day: partial.day,
      year: partial.year || undefined,
    };
  }

  return null;
}

/**
 * Generate virtual CalendarEvent objects from contacts that have birthday anniversaries.
 * Events are generated for each year in the given date range.
 */
export function generateBirthdayEvents(
  contacts: ContactCard[],
  rangeStart: string,
  rangeEnd: string,
  options?: BirthdayEventOptions,
): CalendarEvent[] {
  const events: CalendarEvent[] = [];
  const start = parseISO(rangeStart);
  const end = parseISO(rangeEnd);

  if (isNaN(start.getTime()) || isNaN(end.getTime())) {
    return events;
  }

  const eligibleContacts = options?.addressBooks
    ? filterBirthdayContacts(contacts, options.addressBooks, options.choices, options.activeLogin)
    : contacts;

  const years = eachYearOfInterval({ start, end });
  // Also include the end date's year if not already covered
  const endYear = end.getFullYear();
  if (!years.some(y => y.getFullYear() === endYear)) {
    years.push(new Date(endYear, 0, 1));
  }

  for (const contact of eligibleContacts) {
    if (!contact.anniversaries) continue;

    for (const [key, anniversary] of Object.entries(contact.anniversaries)) {
      if (anniversary.kind !== 'birth') continue;

      const parsed = parseBirthdayDate(anniversary.date);
      if (!parsed) continue;

      const displayName = getContactDisplayName(contact);
      if (!displayName) continue;

      for (const yearDate of years) {
        const year = yearDate.getFullYear();
        // Handle Feb 29 in non-leap years: JS silently rolls over to Mar 1,
        // but the ISO eventStart string would be invalid. Clamp to Feb 28.
        let occMonth = parsed.month;
        let occDay = parsed.day;
        const occurrenceDate = new Date(year, occMonth - 1, occDay);
        if (occurrenceDate.getMonth() !== occMonth - 1) {
          occurrenceDate.setDate(0); // last day of previous month
          occMonth = occurrenceDate.getMonth() + 1;
          occDay = occurrenceDate.getDate();
        }
        if (occurrenceDate < start || occurrenceDate > end) continue;

        const monthStr = String(occMonth).padStart(2, '0');
        const dayStr = String(occDay).padStart(2, '0');
        const eventStart = `${year}-${monthStr}-${dayStr}T00:00:00`;

        const age = parsed.year ? year - parsed.year : undefined;
        const ageText = age && age > 0 ? ` (${age})` : '';

        const event: CalendarEvent = {
          id: `birthday-${contact.id}-${key}-${year}`,
          calendarIds: { [BIRTHDAY_CALENDAR_ID]: true },
          isDraft: false,
          isOrigin: false,
          utcStart: null,
          utcEnd: null,
          '@type': 'Event',
          uid: `birthday-${contact.id}-${key}`,
          title: `🎂 ${displayName}${ageText}`,
          description: '',
          descriptionContentType: 'text/plain',
          created: null,
          updated: '',
          sequence: 0,
          start: eventStart,
          duration: 'P1D',
          timeZone: null,
          showWithoutTime: true,
          status: 'confirmed',
          freeBusyStatus: 'free',
          privacy: 'public',
          color: null,
          keywords: null,
          categories: null,
          locale: null,
          replyTo: null,
          organizerCalendarAddress: null,
          participants: null,
          mayInviteSelf: false,
          mayInviteOthers: false,
          hideAttendees: false,
          recurrenceId: null,
          recurrenceIdTimeZone: null,
          recurrenceRules: null,
          recurrenceOverrides: null,
          excludedRecurrenceRules: null,
          useDefaultAlerts: false,
          alerts: null,
          locations: null,
          virtualLocations: null,
          links: null,
          relatedTo: null,
        };

        events.push(event);
      }
    }
  }

  return events;
}

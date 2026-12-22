import type { AddressBook } from '@/lib/jmap/types';
import { stripLocalAccountPrefix } from '@/lib/cross-account-ids';
import { generateAccountId } from '@/lib/account-utils';

// Which address books feed the birthday calendar. Apart from birthday-calendar.ts,
// which reads the contact store: the settings store imports this file.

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

type AddressBookRef = Pick<AddressBook, 'id'> & Partial<Pick<AddressBook, 'localAccountId'>>;

function birthdayBookKeyOf(book: AddressBookRef, activeLogin?: string | null): { login: string; key: string } | null {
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
  book: AddressBookRef,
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

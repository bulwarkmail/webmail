import type { AddressBook } from '@/lib/jmap/types';
import { generateAccountId } from '@/lib/account-utils';
import { loginChoiceOf, type LoginChoices } from '@/lib/login-choices';

// Which address books feed the birthday calendar. Apart from birthday-calendar.ts,
// which reads the contact store.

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

/**
 * Whether `book` feeds the birthday calendar: the user's choice, else included.
 * (`isSubscribed` is no guide: Stalwart creates every address book but the
 * default one with `isSubscribed: false`.)
 */
export function isAddressBookIncludedInBirthdays(
  book: Pick<AddressBook, 'id'> & Partial<Pick<AddressBook, 'localAccountId'>>,
  choices: LoginChoices = {},
  activeLogin?: string | null,
): boolean {
  return loginChoiceOf(choices, book, activeLogin) !== false;
}

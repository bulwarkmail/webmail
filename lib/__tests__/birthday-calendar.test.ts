import { describe, it, expect, afterEach } from 'vitest';
import type { AddressBook, ContactCard } from '@/lib/jmap/types';
import {
  generateBirthdayEvents,
  filterBirthdayContacts,
  BIRTHDAY_CALENDAR_ID,
} from '@/lib/birthday-calendar';
import {
  isAddressBookIncludedInBirthdays,
  resolveBirthdayLogin,
} from '@/lib/birthday-address-books';
import { useAccountStore } from '@/stores/account-store';
import { sanitizeLoginChoices, withLoginChoice } from '@/lib/login-choices';

const addressBook = (id: string, over: Partial<AddressBook> = {}): AddressBook =>
  ({
    id,
    name: id,
    description: null,
    sortOrder: 0,
    isDefault: false,
    isSubscribed: true,
    shareWith: null,
    myRights: { mayRead: true, mayWrite: true, mayAdmin: false, mayDelete: false },
    ...over,
  } as AddressBook);

const contact = (over: Record<string, unknown> = {}): ContactCard =>
  ({
    id: 'c1',
    '@type': 'Card',
    name: { full: 'Alice Smith' },
    anniversaries: { b1: { '@type': 'Anniversary', kind: 'birth', date: '1990-05-15' } },
    ...over,
  } as unknown as ContactCard);

it('finds the login of an account renamed on the server when none is active', () => {
  useAccountStore.setState({ accounts: [{ id: 'alice@x.test@mail.x.test', username: 'alice.new@x.test', serverUrl: 'https://mail.x.test' }] as never });
  const client = { getUsername: () => 'alice.new@x.test', getServerUrl: () => 'https://mail.x.test' };
  expect(resolveBirthdayLogin(null, client)).toBe('alice@x.test@mail.x.test');
  useAccountStore.setState({ accounts: [] });
});

describe('generateBirthdayEvents', () => {
  it('emits one event per year in range, with age and stable ids', () => {
    const events = generateBirthdayEvents([contact()], '2020-01-01', '2022-12-31');
    expect(events.map((e) => e.id)).toEqual([
      'birthday-c1-b1-2020',
      'birthday-c1-b1-2021',
      'birthday-c1-b1-2022',
    ]);
    expect(events[0]).toMatchObject({
      uid: 'birthday-c1-b1',
      title: '🎂 Alice Smith (30)',
      start: '2020-05-15T00:00:00',
      calendarIds: { [BIRTHDAY_CALENDAR_ID]: true },
      showWithoutTime: true,
    });
  });

  it('omits the age when the birthday has no year (partial date)', () => {
    const c = contact({ anniversaries: { b1: { '@type': 'Anniversary', kind: 'birth', date: '--05-15' } } });
    const events = generateBirthdayEvents([c], '2021-01-01', '2021-12-31');
    expect(events).toHaveLength(1);
    expect(events[0].title).toBe('🎂 Alice Smith');
  });

  it('parses a Timestamp anniversary date', () => {
    const c = contact({ anniversaries: { b1: { '@type': 'Anniversary', kind: 'birth', date: { '@type': 'Timestamp', utc: '1985-03-10T00:00:00Z' } } } });
    const events = generateBirthdayEvents([c], '2021-01-01', '2021-12-31');
    expect(events[0].start).toBe('2021-03-10T00:00:00');
  });

  describe('a Timestamp date, in the time zone of the person looking', () => {
    const originalTZ = process.env.TZ;
    afterEach(() => { process.env.TZ = originalTZ; });

    it.each(['America/Toronto', 'America/Los_Angeles', 'Pacific/Auckland'])('keeps its UTC day in %s', (tz) => {
      process.env.TZ = tz;
      const c = contact({ anniversaries: { b1: { '@type': 'Anniversary', kind: 'birth', date: { '@type': 'Timestamp', utc: '1985-03-10T00:00:00Z' } } } });
      const events = generateBirthdayEvents([c], '2021-01-01', '2021-12-31');
      expect(events[0].start).toBe('2021-03-10T00:00:00');
    });

    it('keeps New Year\'s Day in the year it was given', () => {
      process.env.TZ = 'America/Toronto';
      const c = contact({ anniversaries: { b1: { '@type': 'Anniversary', kind: 'birth', date: { '@type': 'Timestamp', utc: '1990-01-01T00:00:00Z' } } } });
      const events = generateBirthdayEvents([c], '2021-01-01', '2021-12-31');
      expect(events.map((e) => e.start)).toEqual(['2021-01-01T00:00:00']);
      expect(events[0].title).toContain('(31)');
    });
  });

  it('parses a PartialDate anniversary date', () => {
    const c = contact({ anniversaries: { b1: { '@type': 'Anniversary', kind: 'birth', date: { month: 7, day: 4 } } } });
    const events = generateBirthdayEvents([c], '2021-01-01', '2021-12-31');
    expect(events[0].start).toBe('2021-07-04T00:00:00');
  });

  it('clamps Feb 29 to Feb 28 in a non-leap year', () => {
    const c = contact({ anniversaries: { b1: { '@type': 'Anniversary', kind: 'birth', date: '2000-02-29' } } });
    const events = generateBirthdayEvents([c], '2021-01-01', '2021-12-31');
    expect(events[0].start).toBe('2021-02-28T00:00:00');
  });

  it('excludes occurrences outside the range', () => {
    expect(generateBirthdayEvents([contact()], '2021-01-01', '2021-02-28')).toEqual([]); // May birthday
  });

  it('returns [] for an invalid range', () => {
    expect(generateBirthdayEvents([contact()], 'not-a-date', '2021-12-31')).toEqual([]);
  });

  it('skips non-birth anniversaries', () => {
    const c = contact({ anniversaries: { w1: { '@type': 'Anniversary', kind: 'wedding', date: '2010-06-01' } } });
    expect(generateBirthdayEvents([c], '2021-01-01', '2021-12-31')).toEqual([]);
  });

  it('includes every address book the user has not excluded, whatever isSubscribed says', () => {
    const books = [
      addressBook('contacts', { isDefault: true, isSubscribed: true }),
      addressBook('archive', { isSubscribed: false }),
    ];
    const inMain = contact({ id: 'c-main', addressBookIds: { contacts: true } });
    const inArchive = contact({ id: 'c-arch', addressBookIds: { archive: true } });
    const inBoth = contact({ id: 'c-both', addressBookIds: { contacts: true, archive: true } });

    const events = generateBirthdayEvents(
      [inMain, inArchive, inBoth],
      '2021-01-01',
      '2021-12-31',
      { addressBooks: books },
    );
    expect(events.map((e) => e.id)).toEqual([
      'birthday-c-main-b1-2021',
      'birthday-c-arch-b1-2021',
      'birthday-c-both-b1-2021',
    ]);
  });

  it('respects explicit per-address-book choices', () => {
    const books = [
      addressBook('contacts', { isSubscribed: true }),
      addressBook('archive', { isSubscribed: false }),
    ];
    let choices = withLoginChoice({}, books[0], 'acc-1', false);
    choices = withLoginChoice(choices, books[1], 'acc-1', true);

    const inMain = contact({ id: 'c-main', addressBookIds: { contacts: true } });
    const inArchive = contact({ id: 'c-arch', addressBookIds: { archive: true } });

    const events = generateBirthdayEvents(
      [inMain, inArchive],
      '2021-01-01',
      '2021-12-31',
      { addressBooks: books, choices, activeLogin: 'acc-1' },
    );
    expect(events.map((e) => e.id)).toEqual(['birthday-c-arch-b1-2021']);
  });
});

describe('filterBirthdayContacts & address book choices', () => {
  it('includes a book without a choice, subscribed or not, and keeps contacts when addressBooks is empty', () => {
    expect(isAddressBookIncludedInBirthdays(addressBook('b1', { isSubscribed: false }))).toBe(true);
    expect(isAddressBookIncludedInBirthdays(addressBook('b2', { isSubscribed: undefined as unknown as boolean }))).toBe(true);

    const c = contact({ id: 'c1', addressBookIds: { archive: true } });
    expect(filterBirthdayContacts([c], [])).toEqual([c]);
  });

  it('matches multi-account prefixed address books using localAccountId and stripped key', () => {
    const book = addressBook('login-b::ab-1', {
      localAccountId: 'login-b',
      originalId: 'ab-1',
      isSubscribed: true,
    });
    const choices = withLoginChoice({}, book, 'login-a', false);
    expect(choices).toEqual({ 'login-b': { 'ab-1': false } });
    expect(isAddressBookIncludedInBirthdays(book, choices, 'login-a')).toBe(false);

    const c = contact({ id: 'login-b::c1', localAccountId: 'login-b', addressBookIds: { 'login-b::ab-1': true } });
    expect(filterBirthdayContacts([c], [book], choices, 'login-a')).toEqual([]);
  });

  it('sanitizes malformed birthdayAddressBooks values', () => {
    expect(sanitizeLoginChoices(null)).toEqual({});
    expect(sanitizeLoginChoices({
      'acc-1': { ok: true, off: false, bad: 'yes', empty: null },
      broken: 'nope',
    })).toEqual({
      'acc-1': { ok: true, off: false },
    });
  });

  it('drops a login called __proto__ instead of making it the prototype', () => {
    const choices = sanitizeLoginChoices(JSON.parse('{"__proto__": {"b1": false}, "acc-1": {"b1": true}}'));
    expect(Object.getPrototypeOf(choices)).toBe(Object.prototype);
    expect(choices).toEqual({ 'acc-1': { b1: true } });
  });
});

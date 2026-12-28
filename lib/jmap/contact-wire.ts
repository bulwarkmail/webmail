import type { AddressComponent, ContactAddress, ContactCard } from './types';

/**
 * Translation between the ContactCard shape the UI works with and the RFC 9553
 * card the server stores.
 *
 * ContactCard/set rejects a whole card over a single property it does not
 * know ("Invalid property."), so client-side fields must never reach it, and
 * the UI's flat conveniences are written as their JSContact equivalents.
 */

/** Fields the client adds to cards it lists; not part of RFC 9553. */
const CLIENT_ONLY_KEYS = [
  'originalId', 'accountId', 'accountName', 'isShared', 'localAccountId',
] as const;

/** vCard CALURI / FBURL / CALADRURI, kept flat in the UI. */
const URI_KEYS = ['calendarUri', 'freeBusyUri', 'schedulingUri', 'source'] as const;

/**
 * Properties an update never clears. A null `id` fails the whole update ("The
 * id property is immutable.") and so does a null `addressBookIds` ("Invalid
 * patch operation for addressBookIds."). A null `uid` is refused by Stalwart
 * 1.0 ("You cannot change the UID of a contact.") and on 0.16 silently
 * deletes the card's UID.
 */
const NEVER_CLEARED_KEYS = ['id', 'uid', 'addressBookIds'] as const;

const LEGACY_ADDRESS_FIELDS: Array<[keyof ContactAddress, AddressComponent['kind']]> = [
  ['street', 'name'],
  ['locality', 'locality'],
  ['region', 'region'],
  ['postcode', 'postcode'],
  ['country', 'country'],
];

/** vCard imports store flat fields; RFC 9553 wants `components`. */
function addressToWire(address: ContactAddress): Record<string, unknown> {
  const { street: _s, locality: _l, region: _r, postcode: _p, country: _c, fullAddress, ...rest } = address;
  const out: Record<string, unknown> = { ...rest };
  if (!address.components?.length) {
    const components = LEGACY_ADDRESS_FIELDS
      .map(([field, kind]) => ({ kind, value: (address[field] as string | undefined)?.trim() ?? '' }))
      .filter(c => c.value);
    if (components.length) {
      out.components = components;
      out.isOrdered = true;
      out.defaultSeparator = ', ';
    }
  }
  if (fullAddress && !address.full) out.full = fullAddress;
  return out;
}

type Entry = { kind?: string; uri?: string };
type Entries = Record<string, Entry>;

// Which entry of a property a flat field shows: the first of these.
const isCalendar = (entry: Entry) => entry?.kind === 'calendar';
const isFreeBusy = (entry: Entry) => entry?.kind === 'freeBusy';
const isScheduling = () => true;
const isSource = (entry: Entry) => entry?.kind === 'entry';

const shownUri = (entries: Entries | undefined, isShown: (entry: Entry) => boolean): string | undefined =>
  Object.values(entries ?? {}).find(isShown)?.uri;

/** `entries` with the shown one's address set to `uri`, added when there is none, or removed without a `uri`. */
function withShownUri(
  entries: Entries,
  isShown: (entry: Entry) => boolean,
  uri: string | undefined,
  newKey: string,
  newEntry: Entry & { '@type': string },
): Entries {
  const shown = Object.keys(entries).find((key) => isShown(entries[key]));
  if (uri) {
    let key = shown ?? newKey;
    while (shown === undefined && key in entries) key += '1';
    return { ...entries, [key]: { ...(shown === undefined ? newEntry : entries[shown]), uri } };
  }
  return Object.fromEntries(Object.entries(entries).filter(([key]) => key !== shown));
}

type Mode = 'create' | 'update';

/**
 * The card as ContactCard/set expects it. On `update`, a key that is present
 * with the value `undefined` means "the user cleared it" and is sent as
 * `null`: JSON drops undefined, and an omitted property keeps its old value.
 * `id`, `uid` and `addressBookIds` without a value are left out instead.
 */
export function contactToWire(card: Partial<ContactCard>, mode: Mode): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(card)) {
    if ((CLIENT_ONLY_KEYS as readonly string[]).includes(key)) continue;
    if ((URI_KEYS as readonly string[]).includes(key)) continue;
    if (mode === 'update' && value == null && (NEVER_CLEARED_KEYS as readonly string[]).includes(key)) continue;
    if (value === undefined) {
      if (mode === 'update') out[key] = null;
      continue;
    }
    out[key] = value;
  }

  if (card.addresses) {
    out.addresses = Object.fromEntries(
      Object.entries(card.addresses).map(([id, a]) => [id, addressToWire(a)]),
    );
  }

  // Only the entry the flat field shows changes, and only when the caller
  // names that field; the card's other entries stay as they are.
  const setShown = (property: string, entries: Entries) => {
    if (Object.keys(entries).length) out[property] = entries;
    else if (mode === 'update') out[property] = null;
    else delete out[property];
  };
  if ('calendarUri' in card || 'freeBusyUri' in card) {
    let calendars = (card.calendars ?? {}) as Entries;
    if ('calendarUri' in card) calendars = withShownUri(calendars, isCalendar, card.calendarUri, 'cal', { '@type': 'Calendar', kind: 'calendar' });
    if ('freeBusyUri' in card) calendars = withShownUri(calendars, isFreeBusy, card.freeBusyUri, 'fb', { '@type': 'Calendar', kind: 'freeBusy' });
    setShown('calendars', calendars);
  }
  if ('schedulingUri' in card) {
    setShown('schedulingAddresses', withShownUri(
      (card.schedulingAddresses ?? {}) as Entries, isScheduling, card.schedulingUri, 'sched', { '@type': 'SchedulingAddress' }));
  }
  if (card.source) {
    // vCard SOURCE is a JSContact directory entry (RFC 9553 §2.6.2).
    out.directories = withShownUri(
      (card.directories ?? {}) as Entries, isSource, card.source, 'source', { '@type': 'Directory', kind: 'entry' });
  }
  return out;
}

/** Fill the UI's flat URI fields from the RFC 9553 properties. */
export function contactFromWire<T extends ContactCard>(card: T): T {
  const calendarUri = card.calendarUri ?? shownUri(card.calendars, isCalendar);
  const freeBusyUri = card.freeBusyUri ?? shownUri(card.calendars, isFreeBusy);
  const schedulingUri = card.schedulingUri ?? shownUri(card.schedulingAddresses, isScheduling);
  const source = card.source ?? shownUri(card.directories, isSource);
  if (!calendarUri && !freeBusyUri && !schedulingUri && !source) return card;
  return {
    ...card,
    ...(calendarUri ? { calendarUri } : {}),
    ...(freeBusyUri ? { freeBusyUri } : {}),
    ...(schedulingUri ? { schedulingUri } : {}),
    ...(source ? { source } : {}),
  };
}

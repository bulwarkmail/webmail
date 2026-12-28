import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { ContactCard } from '@/lib/jmap/types';
import { generateVCard } from '@/lib/vcard/generate';
import { useAuthStore } from '@/stores/auth-store';
import { getContactDisplayName, getContactNameOnly, useContactStore } from '@/stores/contact-store';
import { addAddressToContacts } from '../add-from-address';
import { cardNameFromText, completeCardName, hasStandInName, standInCardName } from '../card-name';
import { findDuplicateGroups, planMerge } from '../merge';
import { mergeLocalTrustedSenders } from '../trusted-senders-book';

// A card without FN or N is refused by strict CardDAV servers (#2578).
const nameless = (id: string, address: string, extra: Partial<ContactCard> = {}): ContactCard =>
  ({ id, addressBookIds: {}, emails: { email: { address } }, name: standInCardName(address), ...extra });

const created: Array<Partial<ContactCard>> = [];
const client = {
  supportsContacts: () => true,
  createContact: vi.fn(async (card: Partial<ContactCard>) => {
    created.push(card);
    return { id: `c${created.length}`, addressBookIds: {}, ...card } as ContactCard;
  }),
} as unknown as IJMAPClient;

beforeEach(() => {
  created.length = 0;
  useContactStore.getState().clearContacts();
  useContactStore.setState({ supportsSync: true });
  useAuthStore.setState({ client: client as never });
});

describe('names of cards made from an address', () => {
  it.each([undefined, '', '  '])('names a saved address without a name (%j) after the address', async (name) => {
    expect(await addAddressToContacts('info@example.com', name)).toBe(true);

    expect(created[0].name).toEqual({ components: [{ kind: 'given', value: 'info@example.com' }], isOrdered: true, full: 'info@example.com' });
    const vcard = generateVCard([created[0] as ContactCard]);
    expect(vcard).toContain('FN:info@example.com');
    expect(vcard).toContain('N:;info@example.com;;;');
  });

  it('keeps the name a saved address comes with', async () => {
    await addAddressToContacts('nora@example.com', 'Nora van Neu');

    expect(created[0].name).toEqual(cardNameFromText('Nora van Neu'));
    expect(created[0].name?.components?.map((part) => part.value)).toEqual(['Nora', 'van Neu']);
  });

  it('names every trusted sender card, filed from the device or added', async () => {
    await mergeLocalTrustedSenders(client, 'book', [], [], ['news@example.com']);
    useContactStore.setState({ trustedSendersBookId: 'book', trustedSenderEmails: [] });
    await useContactStore.getState().addToTrustedSendersBook(client, 'shop@example.com');
    await useContactStore.getState().addToTrustedSendersBook(client, 'Nora Neu <nora@example.com>');

    expect(created.map((card) => card.name)).toEqual([
      standInCardName('news@example.com'), standInCardName('shop@example.com'), cardNameFromText('Nora Neu'),
    ]);
  });
});

describe('an address standing in for the name', () => {
  it('is not taken for a name, nor for a duplicate of another info@ card', () => {
    const one = nameless('1', 'info@one.example');
    expect(hasStandInName(one)).toBe(true);
    expect(hasStandInName({ ...one, name: cardNameFromText('Nora') })).toBe(false);
    expect(getContactNameOnly(one)).toBe('');
    expect(findDuplicateGroups([one, nameless('2', 'info@two.example')])).toEqual([]);
  });

  it('gives way to a real name when cards are merged', () => {
    const newer = nameless('1', 'nora@example.com', { updated: '2026-12-02T00:00:00Z' });
    const older = nameless('2', 'nora@example.com', { name: cardNameFromText('Nora Neu'), updated: '2026-12-01T00:00:00Z' });
    expect(planMerge([newer, older]).result.name?.full).toBe('Nora Neu');
    expect(planMerge([older, newer]).keep.id).toBe('1');
  });
});

describe('the name a new card is sent with', () => {
  it.each<[string, Partial<ContactCard>, ContactCard['name']]>([
    ['an address', { emails: { e: { address: 'info@example.com' } } }, standInCardName('info@example.com')],
    ['an organization before the address', { organizations: { o: { name: 'Acme Corp' } }, emails: { e: { address: 'info@example.com' } } }, standInCardName('Acme Corp')],
    ['a number', { phones: { p: { number: '+49 30 1' } } }, standInCardName('+49 30 1')],
    ['a display name', { name: { full: 'Nora Neu' } }, cardNameFromText('Nora Neu')],
    ['the display name of a group', { kind: 'group', name: { full: 'Book club' } }, standInCardName('Book club')],
  ])('is made from %s', (_from, card, name) => {
    expect(completeCardName(card)).toEqual(name);
  });

  it('is left alone when it has parts', () => {
    const name: ContactCard['name'] = { components: [{ kind: 'surname', value: 'Neu' }] };
    expect(completeCardName({ name })).toBe(name);
  });
});

describe('a card whose address stands in for the name', () => {
  it('is shown by its nickname when it has one', () => {
    expect(getContactDisplayName(nameless('1', 'nora@example.com', { nicknames: { n: { name: 'Nori' } } }))).toBe('Nori');
  });

  it('is suggested once, by its address', () => {
    useContactStore.setState({ contacts: [nameless('1', 'nora@example.com')] });
    const suggestions = useContactStore.getState().getAutocomplete('nora');
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].email).toBe('nora@example.com');
    expect(['', 'nora@example.com']).toContain(suggestions[0].name);
  });
});

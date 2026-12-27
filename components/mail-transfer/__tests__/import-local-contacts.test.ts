import { expect, it, vi } from 'vitest';
import { importLocalContacts } from '../local-import-job';
import { useAuthStore } from '@/stores/auth-store';
import { ContactsNotLoadedError, useContactStore } from '@/stores/contact-store';
import type { ContactCard } from '@/lib/jmap/types';

const card = (name: string) => ['BEGIN:VCARD', 'VERSION:3.0', `FN:${name}`, `EMAIL:${name}@example.org`, 'END:VCARD'].join('\r\n');

it('tells how many Thunderbird contacts are missing, and the next import adds only those', async () => {
  const createContact = vi.fn(async (c: Partial<ContactCard>) => ({ ...c, id: `new-${createContact.mock.calls.length}` }) as ContactCard);
  const client = {
    supportsContacts: () => true, createContact,
    getAllContacts: vi.fn(async () => useContactStore.getState().contacts),
  };
  useAuthStore.setState({ client: client as never });
  useContactStore.setState({ contacts: [], contactsLoaded: true, supportsSync: true, error: null });
  const vcards = ['ada', 'ben', 'cleo'].map(card);
  const left = vi.fn();

  createContact.mockImplementationOnce(async (c) => ({ ...c, id: 'new-1' }) as ContactCard)
    .mockRejectedValueOnce(new TypeError('Failed to fetch')).mockRejectedValueOnce(new TypeError('Failed to fetch'));
  expect(await importLocalContacts(vcards, left)).toBe(1);
  expect(left).toHaveBeenCalledExactlyOnceWith({ count: 2 });

  expect(await importLocalContacts(vcards, left)).toBe(2);
  expect(useContactStore.getState().contacts.map((c) => Object.values(c.emails ?? {})[0].address)).toEqual(['ada@example.org', 'ben@example.org', 'cleo@example.org']);
});

it('loads the contacts first when they are not there yet, and adds nothing when that fails', async () => {
  const createContact = vi.fn(async (c: Partial<ContactCard>) => ({ ...c, id: 'new' }) as ContactCard);
  const there = { id: 'c-ada', addressBookIds: {}, emails: { e0: { address: 'ada@example.org' } } } as ContactCard;
  const getAllContacts = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue([there]);
  useAuthStore.setState({ client: { supportsContacts: () => true, createContact, getAllContacts } as never });
  useContactStore.setState({ contacts: [], contactsLoaded: false, supportsSync: true, error: null });
  await expect(importLocalContacts(['ada', 'ben'].map(card))).rejects.toThrow(ContactsNotLoadedError);
  expect(createContact).not.toHaveBeenCalled();
  expect(await importLocalContacts(['ada', 'ben'].map(card))).toBe(1);
  expect(Object.values(createContact.mock.calls[0][0].emails ?? {})[0].address).toBe('ben@example.org');
});

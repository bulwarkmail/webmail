import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useContactStore } from '../contact-store';
import { setClientLookup } from '../client-registry';
import type { ContactCard } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// With several logins the contacts list holds every login's cards under
// `<login>::<id>`, and card ids repeat across logins. Renaming a category
// changes each card through its own login, like adding or removing one.

function makeClient() {
  return { updateContact: vi.fn(async () => {}) };
}

const card = (login: string, id: string) => ({
  id: `${login}::${id}`, originalId: id, localAccountId: login, uid: `urn:uuid:${login}-${id}`, kind: 'individual',
  name: { full: id }, addressBookIds: { [`${login}::b`]: true }, keywords: { clients: true },
}) as unknown as ContactCard;

const initial = useContactStore.getState();

describe('renaming a contact category in a list of several logins', () => {
  let a: ReturnType<typeof makeClient>;
  let b: ReturnType<typeof makeClient>;

  beforeEach(() => {
    a = makeClient();
    b = makeClient();
    setClientLookup((id) => (id === 'login-a' ? a : id === 'login-b' ? b : undefined) as unknown as IJMAPClient);
    useContactStore.setState({
      supportsSync: true,
      contacts: [card('login-a', 'c1'), card('login-b', 'c1')],
    } as never);
  });

  afterEach(() => {
    useContactStore.setState(initial);
    setClientLookup(() => undefined);
  });

  it('changes each card through its own login', async () => {
    await useContactStore.getState().renameKeyword(a as unknown as IJMAPClient, 'clients', 'customers');

    expect(a.updateContact).toHaveBeenCalledTimes(1);
    expect(a.updateContact).toHaveBeenCalledWith('c1', { keywords: { customers: true } }, undefined);
    expect(b.updateContact).toHaveBeenCalledTimes(1);
    expect(b.updateContact).toHaveBeenCalledWith('c1', { keywords: { customers: true } }, undefined);
    expect(useContactStore.getState().contacts.map((c) => c.keywords)).toEqual([{ customers: true }, { customers: true }]);
  });

  it('changes nothing of a login that is signed out', async () => {
    setClientLookup((id) => (id === 'login-a' ? a : undefined) as unknown as IJMAPClient);
    await expect(useContactStore.getState().renameKeyword(a as unknown as IJMAPClient, 'clients', 'customers')).rejects.toThrow();
    expect(a.updateContact).toHaveBeenCalledTimes(1);
    expect(useContactStore.getState().contacts[1].keywords).toEqual({ clients: true });
  });

  it('renames the cards of connected logins when a card of a signed-out login comes first', async () => {
    setClientLookup((id) => (id === 'login-a' ? a : undefined) as unknown as IJMAPClient);
    useContactStore.setState({ contacts: [card('login-b', 'c1'), card('login-a', 'c1')] } as never);
    await expect(useContactStore.getState().renameKeyword(a as unknown as IJMAPClient, 'clients', 'customers')).rejects.toThrow();
    expect(a.updateContact).toHaveBeenCalledWith('c1', { keywords: { customers: true } }, undefined);
    expect(useContactStore.getState().contacts.map((c) => c.keywords)).toEqual([{ clients: true }, { customers: true }]);
  });
});

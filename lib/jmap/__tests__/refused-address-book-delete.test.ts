/**
 * Deleting an address book the server refuses as a whole (a method error,
 * not a refused book) fails: it used to resolve, and the book looked deleted
 * until the next refresh brought it back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../client';
import { installFakeServer, SERVER, type FakeServer } from './fake-jmap-server';

let server: FakeServer;
let client: JMAPClient;

beforeEach(async () => {
  server = installFakeServer();
  client = new JMAPClient(SERVER, 'me@example.test', 'secret');
  await client.connect();
});

afterEach(() => {
  client.disconnect();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('deleteAddressBook', () => {
  it('fails when the server refuses the AddressBook/set', async () => {
    server.mode = 'error';
    await expect(client.deleteAddressBook('book-1')).rejects.toThrow('AddressBook/set refused');
  });

  it('still fails with the refused book', async () => {
    server.mode = 'notset';
    await expect(client.deleteAddressBook('book-1')).rejects.toThrow('AddressBook/set refused');
  });

  it('fails when no answer comes back', async () => {
    server.mode = 'missing';
    await expect(client.deleteAddressBook('book-1')).rejects.toThrow('Failed to delete address book');
  });

  it('resolves when the book is gone', async () => {
    await expect(client.deleteAddressBook('book-1')).resolves.toBeUndefined();
  });
});

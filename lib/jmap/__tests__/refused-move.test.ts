/**
 * A move the server refuses as a whole (a method error, not a refused
 * message) fails: it used to resolve, and the message looked moved until the
 * next refresh put it back.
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

describe('moveEmail', () => {
  it('fails when the server refuses the Email/set', async () => {
    server.mode = 'error';
    await expect(client.moveEmail('e1', 'mb-archive')).rejects.toThrow('Email/set refused');
  });

  it('still fails with the refused message', async () => {
    server.mode = 'notset';
    await expect(client.moveEmail('e1', 'mb-archive')).rejects.toThrow('Failed to move email: forbidden');
  });

  it('fails when no answer comes back', async () => {
    server.mode = 'missing';
    await expect(client.moveEmail('e1', 'mb-archive')).rejects.toThrow('Failed to move email: no response');
  });

  it('resolves when the server moved it', async () => {
    await expect(client.moveEmail('e1', 'mb-archive')).resolves.toBeUndefined();
  });
});

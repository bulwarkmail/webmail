/**
 * Submitting an imported message (the S/MIME send) that the server refuses
 * as a whole fails: it used to resolve, and a message that never left
 * looked sent.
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

describe('submitEmail', () => {
  it('fails when the server refuses the EmailSubmission/set', async () => {
    server.mode = 'error';
    await expect(client.submitEmail('e1', 'id-1')).rejects.toThrow('EmailSubmission/set refused');
  });

  it('still fails with the refused submission', async () => {
    server.mode = 'notset';
    await expect(client.submitEmail('e1', 'id-1')).rejects.toThrow('EmailSubmission/set refused');
  });

  it('fails when no answer comes back', async () => {
    server.mode = 'missing';
    await expect(client.submitEmail('e1', 'id-1')).rejects.toThrow('Failed to submit email: no response');
  });

  it('resolves when the submission was created', async () => {
    await expect(client.submitEmail('e1', 'id-1')).resolves.toBeUndefined();
  });
});

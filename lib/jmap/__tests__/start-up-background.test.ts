import { afterEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../client';
import { cachedPrincipals } from '../principal-cache';
import { loadPrincipalDirectory } from '../principal-directory';

// The loads a sign-in starts for pages not on screen go as background work:
// a click in the first seconds is the next request on the wire, not the last
// in a queue behind the address book, the calendars and the vacation reply.

const SERVER = 'https://mail.example.test';
const CAPS = [
  'urn:ietf:params:jmap:core',
  'urn:ietf:params:jmap:mail',
  'urn:ietf:params:jmap:contacts',
  'urn:ietf:params:jmap:calendars',
  'urn:ietf:params:jmap:vacationresponse',
  'urn:ietf:params:jmap:principals',
  'urn:ietf:params:jmap:sieve',
];

function server(limit: number) {
  const sent: string[] = [];
  const held: Array<() => void> = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.endsWith('/api')) {
      if (url.startsWith(`${SERVER}/d/`)) {
        sent.push('blob:download');
        await new Promise<void>((resolve) => held.push(resolve));
        return new Response('require ["fileinto"];', { status: 200, headers: { 'Content-Type': 'application/sieve' } });
      }
      const capabilities = Object.fromEntries(CAPS.map((c) => [c, c.endsWith('core') ? { maxConcurrentRequests: limit, maxCallsInRequest: 16, maxObjectsInGet: 500, maxObjectsInSet: 500, maxSizeUpload: 1 } : {}]));
      return new Response(JSON.stringify({
        apiUrl: `${SERVER}/api`, downloadUrl: `${SERVER}/d/{accountId}/{blobId}/{name}`, uploadUrl: `${SERVER}/u/{accountId}`,
        eventSourceUrl: `${SERVER}/events`, username: 'me@example.test', state: 's',
        accounts: { a1: { name: 'me', isPersonal: true, isReadOnly: false, accountCapabilities: Object.fromEntries(CAPS.map((c) => [c, {}])) } },
        primaryAccounts: Object.fromEntries(CAPS.map((c) => [c, 'a1'])), capabilities,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    const { methodCalls } = JSON.parse(String(init?.body)) as { methodCalls: Array<[string, unknown, string]> };
    sent.push(methodCalls[0][0]);
    await new Promise<void>((resolve) => held.push(resolve));
    const methodResponses = methodCalls.map(([name, , id]) => [name, { list: [], ids: [], notFound: [], total: 0 }, id]);
    return new Response(JSON.stringify({ methodResponses, sessionState: 's' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
  return {
    sent,
    settle,
    /** Answers the oldest request still on the wire. */
    async answerOne() {
      held.shift()?.();
      await settle();
    },
    hasHeld() {
      return held.length > 0;
    },
    async answerAll() {
      for (let i = 0; i < 100 && held.length; i++) await this.answerOne();
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the start-up burst', () => {
  it('lets a click to open a message go next on the wire', async () => {
    const wire = server(2);
    const client = new JMAPClient(SERVER, 'me@example.test', 'secret');
    await client.connect();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // The first screen's own request, then what a sign-in starts for other pages.
    const mailboxes = client.getMailboxes().catch(() => null);
    const burst = [
      client.getAllAddressBooks({ background: true }),
      client.getAllContacts({ background: true }),
      client.getAllCalendarsWithFailures({ background: true }),
      client.getVacationResponse(undefined, { background: true }),
      client.ping({ background: true }),
    ].map((p) => p.catch(() => null));
    await wire.settle();
    expect(wire.sent[0]).toBe('Mailbox/get');
    expect(wire.sent).toHaveLength(2);
    expect(['AddressBook/get', 'VacationResponse/get']).toContain(wire.sent[1]);
    const click = client.getEmail('e1').catch(() => null);
    await wire.settle();
    await wire.answerOne();
    expect(wire.sent[2]).toBe('Email/get');
    await wire.answerAll();
    const settled = Promise.all([mailboxes, click, ...burst]);
    let allDone = false;
    void settled.finally(() => { allDone = true; });
    while (!allDone) {
      if (wire.hasHeld()) await wire.answerOne();
      else await new Promise((r) => setTimeout(r, 10));
    }
    await settled;
    client.disconnect();
  });

  it('queues background directory and Sieve filter loads behind a user click (#2180)', async () => {
    const wire = server(2);
    const client = new JMAPClient(SERVER, 'me@example.test', 'secret');
    await client.connect();
    vi.spyOn(console, 'error').mockImplementation(() => {});

    // With limit = 2, background work may hold at most L - 1 = 1 slot so one
    // slot always stays free for a user click. Before #2180, Principal/query
    // and SieveScript/get counted as user requests and filled both slots.
    const dir = loadPrincipalDirectory(client, { background: true });
    const scripts = client.getSieveScripts(undefined, { background: true }).catch(() => null);
    const scriptBody = client.getSieveScriptContent('b1', undefined, { background: true }).catch(() => null);
    await wire.settle();
    expect(wire.sent).toHaveLength(1);
    expect(['Principal/query', 'SieveScript/get', 'blob:download']).toContain(wire.sent[0]);

    // A user click takes the reserved slot immediately without waiting for the
    // background request to finish.
    const click = client.getEmail('e1').catch(() => null);
    await wire.settle();
    expect(wire.sent).toHaveLength(2);
    expect(wire.sent[1]).toBe('Email/get');

    // A second user click jumps ahead of the queued background Sieve/directory
    // work once the first request completes.
    const secondClick = client.getEmail('e2').catch(() => null);
    await wire.settle();
    await wire.answerOne();
    expect(wire.sent[2]).toBe('Email/get');

    const principals = cachedPrincipals(client, { background: true });
    const settled = Promise.all([dir, principals, scripts, scriptBody, click, secondClick]);
    let allDone = false;
    void settled.finally(() => { allDone = true; });
    while (!allDone) {
      if (wire.hasHeld()) await wire.answerOne();
      else await new Promise((r) => setTimeout(r, 10));
    }
    await settled;
    client.disconnect();
  });

  it('keeps interactive directory and Sieve filter calls in the foreground (#2180)', async () => {
    const wire = server(2);
    const client = new JMAPClient(SERVER, 'me@example.test', 'secret');
    await client.connect();
    vi.spyOn(console, 'error').mockImplementation(() => {});

    // Two foreground requests can occupy both slots immediately.
    const dir = loadPrincipalDirectory(client);
    const scripts = client.getSieveScripts().catch(() => null);
    await wire.settle();
    expect(wire.sent).toHaveLength(2);
    expect(wire.sent).toEqual(expect.arrayContaining(['Principal/query', 'SieveScript/get']));

    const settled = Promise.all([dir, scripts]);
    let allDone = false;
    void settled.finally(() => { allDone = true; });
    while (!allDone) {
      if (wire.hasHeld()) await wire.answerOne();
      else await new Promise((r) => setTimeout(r, 10));
    }
    await settled;
    client.disconnect();
  });
});

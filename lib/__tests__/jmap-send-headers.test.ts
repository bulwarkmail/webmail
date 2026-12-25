import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { JMAPClient, clientHostOf } from '../jmap/client';
import type { CalendarEvent } from '../jmap/types';
import { messagePriorityFromHeaders, messagePriorityHeaders, type MessagePriority } from '../message-priority';
import { SubmissionSteps } from '../jmap/submission';

// What sendEmail and createDraft write on the Email/set create, besides the
// message itself: headers, the From address and Message-ID, and the filing.

// Every block sets up its own stubs; none outlives its test.
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('classification labels', () => {
  // The client writes a classification label's headers on send (over any
  // plugin header of the same name) and keeps the pick in a draft.

  function createClient(): JMAPClient {
    const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
    Object.assign(client, { apiUrl: 'https://jmap.example.com/api', accountId: 'account-1', username: 'user@example.com' });
    return client;
  }

  type Call = [string, Record<string, unknown>, string];

  function mockServer() {
    const captured: Call[][] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const calls = (JSON.parse((init as { body: string }).body) as { methodCalls: Call[] }).methodCalls;
      captured.push(calls);
      const name = calls[0][0];
      let responses: unknown[];
      if (name === 'Mailbox/get') responses = [['Mailbox/get', { list: [{ id: 'mb-drafts', role: 'drafts' }, { id: 'mb-sent', role: 'sent' }] }, '0']];
      else if (name === 'Identity/get') responses = [['Identity/get', { list: [{ id: 'identity-1', email: 'user@example.com' }] }, '0']];
      else if (name === 'Email/set' && calls[0][1].create) {
        const id = Object.keys(calls[0][1].create as object)[0];
        responses = [['Email/set', { created: { [id]: { id: 'new-1' } } }, '0'], ['EmailSubmission/set', { created: { '1': { id: 'sub-1' } } }, '1']];
      } else responses = calls.map(([method, , id]) => [method, {}, id]);
      const payload = { methodResponses: responses };
      return { ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(payload)), json: () => Promise.resolve(payload) } as Response;
    });
    return captured;
  }

  function created(captured: Call[][]): Record<string, unknown> {
    for (const calls of captured) {
      const set = calls.find(([name, args]) => name === 'Email/set' && args.create);
      if (set) return Object.values(set[1].create as Record<string, Record<string, unknown>>)[0];
    }
    throw new Error('no create');
  }

  describe('label headers', () => {
    beforeEach(() => vi.restoreAllMocks());

    it('are written on send, and win over a plugin header of the same name', async () => {
      const captured = mockServer();
      await createClient().sendEmail(
        ['bob@example.org'], '[Confidential] x', 'body', undefined, undefined, 'identity-1', 'user@example.com',
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        {
          headers: { Sensitivity: 'Personal', 'X-Other': 'kept', From: 'boss@example.com' },
          labelHeaders: { 'header:SIO-Label:asRaw': ' marking="CONFIDENTIAL"', 'header:Sensitivity:asText': 'Company-Confidential' },
        },
      );
      const email = created(captured);
      expect(email['header:SIO-Label:asRaw']).toBe(' marking="CONFIDENTIAL"');
      expect(email['header:Sensitivity:asText']).toBe('Company-Confidential');
      expect(email['header:X-Other:asText']).toBe('kept');
      expect(email['header:From:asText']).toBeUndefined();
      expect(Object.keys(email).filter((k) => k.toLowerCase().startsWith('header:sensitivity'))).toHaveLength(1);
    });

    it('are kept in a draft as the pick', async () => {
      const captured = mockServer();
      await createClient().createDraft(['bob@example.org'], 'x', 'body', undefined, undefined, 'identity-1', 'user@example.com',
        undefined, undefined, undefined, undefined, undefined, undefined, { classification: 'confidential' });
      expect(created(captured)['header:X-Bulwark-Label:asText']).toBe('confidential');
      const again = mockServer();
      await createClient().createDraft(['bob@example.org'], 'x', 'body', undefined, undefined, 'identity-1', 'user@example.com',
        undefined, undefined, undefined, undefined, undefined, undefined, { classification: null });
      expect(created(again)['header:X-Bulwark-Label:asText']).toBe('none');
    });
  });
});

describe('iMIP Message-ID', () => {
  // iMIP mail is created with its own Email/set; without a messageId the server
  // synthesizes one from its hostname, which on a multi-domain server names
  // another domain. It gets the same sender-domain Message-ID as other mail.

  type MethodCall = [string, Record<string, unknown>, string];

  function createClient(): JMAPClient {
    const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
    Object.assign(client, {
      apiUrl: 'https://jmap.example.com/api',
      accountId: 'account-1',
      username: 'user@example.com',
    });
    return client;
  }

  /** Answers the requests the iMIP senders make and records each created Email. */
  function mockServer() {
    const emails: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const { methodCalls } = JSON.parse((init as { body: string }).body) as { methodCalls: MethodCall[] };
      const methodResponses = methodCalls.map(([name, args, callId]) => {
        if (name === 'Mailbox/get') {
          return [name, { list: [{ id: 'mb-drafts', name: 'Drafts', role: 'drafts' }, { id: 'mb-sent', name: 'Sent', role: 'sent' }] }, callId];
        }
        if (name === 'Identity/get') {
          return [name, { list: [{ id: 'identity-1', email: 'organizer@example.org' }, { id: 'identity-2', email: 'guest@example.net' }] }, callId];
        }
        if (name === 'Email/set') {
          const create = (args.create ?? {}) as Record<string, Record<string, unknown>>;
          emails.push(...Object.values(create));
          return [name, { created: Object.fromEntries(Object.keys(create).map((id) => [id, { id: 'email-1' }])) }, callId];
        }
        if (name === 'EmailSubmission/set') {
          const created = Object.keys((args.create ?? {}) as object);
          return [name, { created: Object.fromEntries(created.map((id) => [id, { id: 'sub-1' }])) }, callId];
        }
        return ['error', { type: 'unknownMethod' }, callId];
      });
      const payload = { methodResponses };
      return {
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify(payload)),
        json: () => Promise.resolve(payload),
      } as Response;
    });
    return emails;
  }

  const EVENT = {
    id: 'event-1',
    uid: 'uid-1@example.org',
    title: 'Meet',
    start: '2026-10-20T10:00:00',
    duration: 'PT1H',
    timeZone: 'Europe/London',
    participants: {
      o: { email: 'organizer@example.org', name: 'Organizer', roles: { owner: true, attendee: true } },
      g: { email: 'guest@example.net', name: 'Guest', roles: { attendee: true } },
    },
  } as unknown as CalendarEvent;

  function expectMessageIdIn(email: Record<string, unknown> | undefined, domain: string) {
    const ids = email?.messageId as string[] | undefined;
    expect(ids).toHaveLength(1);
    expect(ids![0]).toMatch(new RegExp(`^[^<>@\\s]+@${domain.replace(/\./g, '\\.')}$`));
  }

  describe('iMIP Message-ID', () => {
    beforeEach(() => {
      vi.restoreAllMocks();
    });

    it('sets it in the organizer\'s domain on invitations', async () => {
      const emails = mockServer();
      await createClient().sendImipInvitation(EVENT);
      expect(emails).toHaveLength(1);
      expectMessageIdIn(emails[0], 'example.org');
    });

    it('sets it in the organizer\'s domain on cancellations', async () => {
      const emails = mockServer();
      await createClient().sendImipCancellation({ ...EVENT, status: 'cancelled' } as CalendarEvent);
      expect(emails).toHaveLength(1);
      expectMessageIdIn(emails[0], 'example.org');
    });

    it('sets it in the attendee\'s domain on replies', async () => {
      const emails = mockServer();
      await createClient().sendImipReply({
        organizerEmail: 'organizer@example.org',
        attendeeEmail: 'guest@example.net',
        uid: 'uid-1@example.org',
        summary: 'Meet',
        dtStart: '2026-10-20T10:00:00',
        status: 'ACCEPTED',
      });
      expect(emails).toHaveLength(1);
      expectMessageIdIn(emails[0], 'example.net');
    });
  });
});

describe('phishing reports', () => {
  // The client pieces of a phishing report: a send that leaves no copy in
  // Sent (onSuccessDestroyEmail instead of the move to Sent), and the move
  // to Junk and back with $phishing in the same patch.

  function createClient(): JMAPClient {
    const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
    Object.assign(client, { apiUrl: 'https://jmap.example.com/api', accountId: 'account-1', username: 'user@example.com' });
    return client;
  }

  type Call = [string, Record<string, unknown>, string];

  function mockServer(answer: (calls: Call[]) => unknown[]) {
    const captured: Call[][] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse((init as { body: string }).body) as { methodCalls: Call[] };
      captured.push(body.methodCalls);
      const payload = { methodResponses: answer(body.methodCalls) };
      return { ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(payload)), json: () => Promise.resolve(payload) } as Response;
    });
    return captured;
  }

  function sendAnswers(calls: Call[]): unknown[] {
    const name = calls[0][0];
    if (name === 'Mailbox/get') {
      return [['Mailbox/get', { list: [{ id: 'mb-drafts', role: 'drafts' }, { id: 'mb-sent', role: 'sent' }, { id: 'mb-junk', role: 'junk' }] }, '0']];
    }
    if (name === 'Identity/get') return [['Identity/get', { list: [{ id: 'identity-1', email: 'user@example.com' }] }, '0']];
    if (name === 'Email/set' && calls[0][1].create) {
      const id = Object.keys(calls[0][1].create as object)[0];
      return [
        ['Email/set', { created: { [id]: { id: 'copy-1' } } }, '0'],
        ['EmailSubmission/set', { created: { '1': { id: 'sub-1' } } }, '1'],
      ];
    }
    return calls.map(([method, , id]) => [method, { updated: {}, list: [], destroyed: [] }, id]);
  }

  function submission(captured: Call[][]): Record<string, unknown> {
    for (const calls of captured) {
      const found = calls.find(([name]) => name === 'EmailSubmission/set');
      if (found) return found[1];
    }
    throw new Error('no EmailSubmission/set');
  }

  describe('sendEmail without a Sent copy', () => {
    beforeEach(() => vi.restoreAllMocks());

    it('files a normal send in Sent', async () => {
      const captured = mockServer(sendAnswers);
      await createClient().sendEmail(['soc@example.org'], 'Phishing: x', 'body', undefined, undefined, 'identity-1', 'user@example.com');
      const sub = submission(captured);
      expect(sub.onSuccessUpdateEmail).toBeTruthy();
      expect(sub.onSuccessDestroyEmail).toBeUndefined();
    });

    it('destroys the copy once submitted with noSentCopy', async () => {
      const captured = mockServer(sendAnswers);
      await createClient().sendEmail(
        ['soc@example.org'], 'Phishing: x', 'body', undefined, undefined, 'identity-1', 'user@example.com',
        undefined, undefined, undefined, [{ blobId: 'orig', name: 'x.eml', type: 'message/rfc822', size: 10, disposition: 'attachment' }],
        undefined, undefined, undefined, undefined, { noSentCopy: true },
      );
      const sub = submission(captured);
      expect(sub.onSuccessDestroyEmail).toEqual(['#1']);
      expect(sub.onSuccessUpdateEmail).toBeUndefined();
    });
  });

  describe('markAsSpam and undoSpam with more keywords', () => {
    beforeEach(() => vi.restoreAllMocks());

    it('sets $phishing with the move to Junk, and clears it with the move back', async () => {
      const client = createClient();
      vi.spyOn(client, 'getMailboxes').mockResolvedValue([{ id: 'mb-junk', role: 'junk', isShared: false }] as never);
      const captured = mockServer((calls) => calls.map(([method, args, id]) => [method, { updated: Object.fromEntries(Object.keys((args.update as object) ?? {}).map((k) => [k, null])) }, id]));
      await client.markAsSpam('e1', undefined, true, ['$phishing']);
      const patch = (captured[0][0][1].update as Record<string, Record<string, unknown>>).e1;
      expect(patch).toMatchObject({ mailboxIds: { 'mb-junk': true }, 'keywords/$junk': true, 'keywords/$seen': true, 'keywords/$phishing': true });
      await client.undoSpam('e1', 'mb-inbox', undefined, ['$phishing']);
      const back = (captured[1][0][1].update as Record<string, Record<string, unknown>>).e1;
      expect(back).toMatchObject({ mailboxIds: { 'mb-inbox': true }, 'keywords/$junk': null, 'keywords/$notjunk': true, 'keywords/$phishing': null });
    });
  });
});

describe('priority', () => {
  /**
   * #970: the composer's priority goes out as Importance + X-Priority headers
   * on the Email/set create, for sends and for drafts, and normal writes none.
   */

  function createClient(): JMAPClient {
    const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
    Object.assign(client, {
      apiUrl: 'https://jmap.example.com/api',
      accountId: 'account-1',
      username: 'user@example.com',
    });
    return client;
  }

  interface CapturedRequest { methodCalls: Array<[string, Record<string, unknown>, string]> }

  function mockFlow() {
    const captured: CapturedRequest[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse((init as { body: string }).body) as CapturedRequest;
      captured.push(body);
      const methodResponses: unknown[] = [];
      for (const [method, args, callId] of body.methodCalls) {
        if (method === 'Mailbox/get') {
          methodResponses.push(['Mailbox/get', {
            list: [
              { id: 'mb-drafts', name: 'Drafts', role: 'drafts' },
              { id: 'mb-sent', name: 'Sent', role: 'sent' },
            ],
          }, callId]);
        } else if (method === 'Identity/get') {
          methodResponses.push(['Identity/get', { list: [{ id: 'identity-1', email: 'user@example.com' }] }, callId]);
        } else if (method === 'Email/set') {
          const key = Object.keys((args.create ?? {}) as Record<string, unknown>)[0];
          methodResponses.push(['Email/set', key ? { created: { [key]: { id: 'email-new-1' } } } : {}, callId]);
        } else if (method === 'EmailSubmission/set') {
          methodResponses.push(['EmailSubmission/set', { created: { '1': { id: 'sub-1' } } }, callId]);
        }
      }
      const payload = { methodResponses };
      return {
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify(payload)),
        json: () => Promise.resolve(payload),
      } as Response;
    });
    return captured;
  }

  function createdEmail(captured: CapturedRequest[]): Record<string, unknown> {
    const call = captured.flatMap(r => r.methodCalls).find(c => c[0] === 'Email/set' && c[1].create);
    expect(call).toBeDefined();
    return Object.values(call![1].create as Record<string, Record<string, unknown>>)[0];
  }

  function priorityProps(email: Record<string, unknown>) {
    return Object.fromEntries(Object.entries(email).filter(([k]) => /^header:(X-Priority|Importance|Priority):/i.test(k)));
  }

  const expected: Record<MessagePriority, Record<string, string>> = {
    high: { 'header:X-Priority:asText': '1 (Highest)', 'header:Importance:asText': 'high' },
    normal: {},
    low: { 'header:X-Priority:asText': '5 (Lowest)', 'header:Importance:asText': 'low' },
  };

  describe('message priority headers (#970)', () => {
    beforeEach(() => {
      vi.restoreAllMocks();
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    it.each(['high', 'normal', 'low'] as const)('sendEmail writes the %s priority headers', async (priority) => {
      const client = createClient();
      const captured = mockFlow();
      await client.sendEmail(
        ['to@example.com'], 'Subject', 'body',
        undefined, undefined, 'identity-1', 'user@example.com',
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        { priority },
      );
      expect(priorityProps(createdEmail(captured))).toEqual(expected[priority]);
    });

    it.each(['high', 'normal', 'low'] as const)('createDraft writes the %s priority headers', async (priority) => {
      const client = createClient();
      const captured = mockFlow();
      await client.createDraft(
        ['to@example.com'], 'Subject', 'body',
        undefined, undefined, 'identity-1', 'user@example.com',
        undefined, undefined, undefined, undefined, undefined, undefined,
        { priority },
      );
      expect(priorityProps(createdEmail(captured))).toEqual(expected[priority]);
    });

    it('reads the priority back from a draft\'s headers', () => {
      // The draft round trip: what was written comes back as the same level.
      for (const level of ['high', 'low'] as const) {
        const headers = Object.fromEntries(
          Object.entries(messagePriorityHeaders(level)).map(([k, v]) => [k.split(':')[1], ` ${v}`]),
        );
        expect(messagePriorityFromHeaders(headers)).toBe(level);
      }
      expect(messagePriorityFromHeaders({ 'x-priority': '2 (High)' })).toBe('high');
      expect(messagePriorityFromHeaders({ 'X-Priority': '3 (Normal)', Importance: 'high' })).toBe('normal');
      expect(messagePriorityFromHeaders({ Importance: 'Low' })).toBe('low');
      expect(messagePriorityFromHeaders({ Subject: 'x' })).toBe('normal');
      expect(messagePriorityFromHeaders(undefined)).toBe('normal');
    });
  });
});

describe('sender address', () => {
  // #1377: a composer that lost its identities (a short outage) sends no From
  // address, and an OAuth login has no username to fall back on. The message
  // went out with an empty From and an @localhost Message-ID, and the server
  // refused it only after it was saved and submitted.

  type MethodCall = [string, Record<string, unknown>, string];

  function createClient(username: string): JMAPClient {
    const client = new JMAPClient('https://jmap.example.com', username, 'pass');
    Object.assign(client, { apiUrl: 'https://jmap.example.com/api', accountId: 'account-1' });
    return client;
  }

  function mockServer(identities: Array<{ id: string; email: string; name?: string }>) {
    const calls: string[] = [];
    const created: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const { methodCalls } = JSON.parse((init as { body: string }).body) as { methodCalls: MethodCall[] };
      const methodResponses = methodCalls.map(([name, args, callId]) => {
        calls.push(name);
        if (name === 'Mailbox/get') {
          return [name, { list: [{ id: 'mb-drafts', role: 'drafts' }, { id: 'mb-sent', role: 'sent' }] }, callId];
        }
        if (name === 'Identity/get') return [name, { list: identities }, callId];
        if (name === 'Email/set') {
          const create = (args.create ?? {}) as Record<string, Record<string, unknown>>;
          created.push(...Object.values(create));
          return [name, { created: Object.fromEntries(Object.keys(create).map((id) => [id, { id: 'email-9' }])) }, callId];
        }
        if (name === 'EmailSubmission/set') return [name, { created: { '1': { id: 'sub-1' } } }, callId];
        return ['error', { type: 'unknownMethod' }, callId];
      });
      const payload = { methodResponses };
      return { ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(payload)), json: () => Promise.resolve(payload) } as Response;
    });
    return { calls, created };
  }

  const send = (client: JMAPClient) => client.sendEmail(['friend@example.org'], 'Hi', 'Hello');

  describe('sendEmail without a From address from the composer (#1377)', () => {
    beforeEach(() => {
      vi.restoreAllMocks();
    });

    it('sends from the identity the server lists when the login has no username', async () => {
      const client = createClient('');
      const { created } = mockServer([{ id: 'identity-1', email: 'admin@kisaanu.org', name: 'Kisaanu Admin' }]);

      await send(client);

      expect(created[0].from).toEqual([{ name: 'Kisaanu Admin', email: 'admin@kisaanu.org' }]);
      expect((created[0].messageId as string[])[0]).toMatch(/@kisaanu\.org$/);
    });

    it('saves and submits nothing when no address can be found', async () => {
      const client = createClient('');
      const { calls } = mockServer([]);

      await expect(send(client)).rejects.toThrow(/sender address/);
      expect(calls).not.toContain('Email/set');
      expect(calls).not.toContain('EmailSubmission/set');
    });

    it('keeps the address the composer passed', async () => {
      const client = createClient('');
      const { created } = mockServer([
        { id: 'identity-1', email: 'admin@kisaanu.org' },
        { id: 'identity-2', email: 'sales@kisaanu.org' },
      ]);

      await client.sendEmail(['friend@example.org'], 'Hi', 'Hello', undefined, undefined, 'identity-2', 'sales@kisaanu.org', undefined, 'Sales');

      expect(created[0].from).toEqual([{ name: 'Sales', email: 'sales@kisaanu.org' }]);
    });
  });

  describe('sendEmail names the account the sent message lies in', () => {
    beforeEach(() => {
      vi.restoreAllMocks();
    });

    it('the own account, or the group account a group identity sends from', async () => {
      const client = createClient('me@example.com');
      mockServer([{ id: 'identity-1', email: 'me@example.com' }]);
      expect(await send(client)).toMatchObject({ emailId: 'email-9', emailAccountId: 'account-1' });

      // sendEmail's own step: stubbed on a submission module over this client.
      const steps = new SubmissionSteps(clientHostOf(client));
      vi.spyOn(steps, 'resolveSendAccountId').mockResolvedValue('group-1');
      expect(await steps.sendEmail(['friend@example.org'], 'Hi', 'Hello')).toMatchObject({ emailId: 'email-9', emailAccountId: 'group-1' });
    });
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { JMAPClient, clientHostOf } from '../jmap/client';
import { messagePriorityFromHeaders, messagePriorityHeaders, type MessagePriority } from '../message-priority';
import { SubmissionSteps } from '../jmap/submission';
import { createClient } from './helpers/jmap-client';
import { jsonResponse } from './helpers/jmap-server';

// What sendEmail and createDraft write on the Email/set create, besides the
// message itself: headers, the From address and Message-ID, and the filing.

// Every block sets up its own stubs; none outlives its test.
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type MethodCall = [string, Record<string, unknown>, string];

/** A server with these identities; `calls` is every method call it got, `created` every message made. */
function mockServer(identities: Array<{ id: string; email: string; name?: string }> = [{ id: 'identity-1', email: 'user@example.com' }]) {
  const calls: MethodCall[] = [];
  const created: Array<Record<string, unknown>> = [];
  const give = (ids: unknown, value: (id: string) => unknown) => Object.fromEntries(Object.keys(ids ?? {}).map((id) => [id, value(id)]));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const { methodCalls } = JSON.parse((init as { body: string }).body) as { methodCalls: MethodCall[] };
    calls.push(...methodCalls);
    return jsonResponse({ methodResponses: methodCalls.map(([name, args, callId]) => {
      if (name === 'Mailbox/get') {
        return [name, { list: [{ id: 'mb-drafts', role: 'drafts' }, { id: 'mb-sent', role: 'sent' }] }, callId];
      }
      if (name === 'Identity/get') return [name, { list: identities }, callId];
      if (name === 'Email/set') {
        created.push(...Object.values((args.create ?? {}) as Record<string, Record<string, unknown>>));
        return [name, { created: give(args.create, () => ({ id: 'email-9' })), updated: give(args.update, () => null) }, callId];
      }
      if (name === 'EmailSubmission/set') return [name, { created: give(args.create, () => ({ id: 'sub-1' })) }, callId];
      return ['error', { type: 'unknownMethod' }, callId];
    }) });
  });
  return { calls, created };
}

describe('classification labels', () => {
  // The client writes a classification label's headers on send (over any
  // plugin header of the same name) and keeps the pick in a draft.

  describe('label headers', () => {
    it('are written on send, and win over a plugin header of the same name', async () => {
      const { created } = mockServer();
      await createClient().sendEmail(
        ['bob@example.org'], '[Confidential] x', 'body', undefined, undefined, 'identity-1', 'user@example.com',
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        {
          headers: { Sensitivity: 'Personal', 'X-Other': 'kept', From: 'boss@example.com' },
          labelHeaders: { 'header:SIO-Label:asRaw': ' marking="CONFIDENTIAL"', 'header:Sensitivity:asText': 'Company-Confidential' },
        },
      );
      const email = created[0];
      expect(email['header:SIO-Label:asRaw']).toBe(' marking="CONFIDENTIAL"');
      expect(email['header:Sensitivity:asText']).toBe('Company-Confidential');
      expect(email['header:X-Other:asText']).toBe('kept');
      expect(email['header:From:asText']).toBeUndefined();
      expect(Object.keys(email).filter((k) => k.toLowerCase().startsWith('header:sensitivity'))).toHaveLength(1);
    });

    it('are kept in a draft as the pick', async () => {
      const { created } = mockServer();
      await createClient().createDraft(['bob@example.org'], 'x', 'body', undefined, undefined, 'identity-1', 'user@example.com',
        undefined, undefined, undefined, undefined, undefined, undefined, { classification: 'confidential' });
      expect(created[0]['header:X-Bulwark-Label:asText']).toBe('confidential');
      const { created: again } = mockServer();
      await createClient().createDraft(['bob@example.org'], 'x', 'body', undefined, undefined, 'identity-1', 'user@example.com',
        undefined, undefined, undefined, undefined, undefined, undefined, { classification: null });
      expect(again[0]['header:X-Bulwark-Label:asText']).toBe('none');
    });
  });
});

describe('phishing reports', () => {
  // The client pieces of a phishing report: a send that leaves no copy in
  // Sent (onSuccessDestroyEmail instead of the move to Sent), and the move
  // to Junk and back with $phishing in the same patch.

  function submission(calls: MethodCall[]): Record<string, unknown> {
    const found = calls.find(([name]) => name === 'EmailSubmission/set');
    if (!found) throw new Error('no EmailSubmission/set');
    return found[1];
  }

  describe('sendEmail without a Sent copy', () => {
    it('files a normal send in Sent', async () => {
      const { calls } = mockServer();
      await createClient().sendEmail(['soc@example.org'], 'Phishing: x', 'body', undefined, undefined, 'identity-1', 'user@example.com');
      const sub = submission(calls);
      expect(sub.onSuccessUpdateEmail).toBeTruthy();
      expect(sub.onSuccessDestroyEmail).toBeUndefined();
    });

    it('destroys the copy once submitted with noSentCopy', async () => {
      const { calls } = mockServer();
      await createClient().sendEmail(
        ['soc@example.org'], 'Phishing: x', 'body', undefined, undefined, 'identity-1', 'user@example.com',
        undefined, undefined, undefined, [{ blobId: 'orig', name: 'x.eml', type: 'message/rfc822', size: 10, disposition: 'attachment' }],
        undefined, undefined, undefined, undefined, { noSentCopy: true },
      );
      const sub = submission(calls);
      expect(sub.onSuccessDestroyEmail).toEqual(['#1']);
      expect(sub.onSuccessUpdateEmail).toBeUndefined();
    });
  });

  describe('markAsSpam and undoSpam with more keywords', () => {
    it('sets $phishing with the move to Junk, and clears it with the move back', async () => {
      const client = createClient();
      vi.spyOn(client, 'getMailboxes').mockResolvedValue([{ id: 'mb-junk', role: 'junk', isShared: false }] as never);
      const { calls } = mockServer();
      const updates = () => calls.filter(([name]) => name === 'Email/set').map(([, args]) => args.update as Record<string, Record<string, unknown>>);
      await client.markAsSpam('e1', undefined, true, ['$phishing']);
      const patch = updates()[0].e1;
      expect(patch).toMatchObject({ mailboxIds: { 'mb-junk': true }, 'keywords/$junk': true, 'keywords/$seen': true, 'keywords/$phishing': true });
      await client.undoSpam('e1', 'mb-inbox', undefined, ['$phishing']);
      const back = updates()[1].e1;
      expect(back).toMatchObject({ mailboxIds: { 'mb-inbox': true }, 'keywords/$junk': null, 'keywords/$notjunk': true, 'keywords/$phishing': null });
    });
  });
});

describe('priority', () => {
  /**
   * #970: the composer's priority goes out as Importance + X-Priority headers
   * on the Email/set create, for sends and for drafts, and normal writes none.
   */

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
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    it.each(['high', 'normal', 'low'] as const)('sendEmail writes the %s priority headers', async (priority) => {
      const client = createClient();
      const { created } = mockServer();
      await client.sendEmail(
        ['to@example.com'], 'Subject', 'body',
        undefined, undefined, 'identity-1', 'user@example.com',
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        { priority },
      );
      expect(priorityProps(created[0])).toEqual(expected[priority]);
    });

    it.each(['high', 'normal', 'low'] as const)('createDraft writes the %s priority headers', async (priority) => {
      const client = createClient();
      const { created } = mockServer();
      await client.createDraft(
        ['to@example.com'], 'Subject', 'body',
        undefined, undefined, 'identity-1', 'user@example.com',
        undefined, undefined, undefined, undefined, undefined, undefined,
        { priority },
      );
      expect(priorityProps(created[0])).toEqual(expected[priority]);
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

  function createClient(username: string): JMAPClient {
    const client = new JMAPClient('https://jmap.example.com', username, 'pass');
    Object.assign(client, { apiUrl: 'https://jmap.example.com/api', accountId: 'account-1' });
    return client;
  }

  const send = (client: JMAPClient) => client.sendEmail(['friend@example.org'], 'Hi', 'Hello');

  describe('sendEmail without a From address from the composer (#1377)', () => {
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
      const names = calls.map(([name]) => name);
      expect(names).not.toContain('Email/set');
      expect(names).not.toContain('EmailSubmission/set');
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

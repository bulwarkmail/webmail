import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '../jmap/client-interface';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useEmailStore } from '@/stores/email-store';
import { useIdentityStore } from '@/stores/identity-store';
import { resetPluginRateLimits } from '../plugin-sandbox/host-api-input';
import { clearAllHooks, emailHooks } from '../plugin-hooks';
import { pluginErrorTracker } from '../plugin-hook-bus';
import { beginComposeTakeover, endComposeTakeover, resetComposeTakeovers } from '../outgoing/compose-takeover';
import { noteUnconfirmedRawSend, reconcileRawSend, resetUnconfirmedRawSends } from '../outgoing/unconfirmed-raw-sends';

// A crypto plugin's raw send that completes a send of the composer goes out
// with the Reply-To, read receipt request and priority the composer's own
// send would have written: api.jmap.sendRaw and api.jmap.submitRaw add them
// to the top-level header block.

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('@/stores/toast-store', () => ({ toast }));

import { dispatchApiCall } from '../plugin-sandbox/host-api';
import { makePlugin } from './helpers/plugin';

const SMIME = makePlugin('smime', ['email:raw-send']);
const RAW = 'From: ann@example.com\r\nTo: bob@example.org\r\nSubject: Hi\r\nContent-Type: application/pkcs7-mime; smime-type=enveloped-data\r\n\r\nMIIB\r\n';
const bytes = () => new TextEncoder().encode(RAW);
const OPTIONS = { replyTo: [{ name: 'Team', email: 'team@example.org' }], readReceiptTo: 'ann@example.com', priority: 'high' as const };
const ADDED = ['Reply-To: Team <team@example.org>', 'Disposition-Notification-To: ann@example.com', 'X-Priority: 1 (Highest)', 'Importance: high'];

describe('the composer\'s header options on a plugin\'s raw send', () => {
  let sendRawEmail: ReturnType<typeof vi.fn>;
  let submitRawEmail: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetPluginRateLimits();
    pluginErrorTracker.resetAll();
    submitRawEmail = vi.fn(async () => ({ scheduled: false }));
    sendRawEmail = vi.fn(async () => ({ scheduled: false }));
    const client = { getAccountId: vi.fn(() => 'own'), getMailboxes: vi.fn(async () => []), hasDelayedSend: vi.fn(() => false), submitRawEmail };
    useAuthStore.setState({ client: client as unknown as IJMAPClient });
    useAccountStore.setState({ activeAccountId: 'acct-1' });
    useEmailStore.setState({ sendRawEmail, emails: [], selectedEmail: null, mailboxes: [] } as never);
    useIdentityStore.setState({ identities: [{ id: 'id-a', name: 'Ann', email: 'ann@example.com' }] as never, preferredPrimaryId: 'id-a' });
  });
  afterEach(() => {
    clearAllHooks();
    resetComposeTakeovers();
    useAuthStore.setState({ client: null });
    vi.clearAllMocks();
  });

  /** Runs `method` from the plugin's onComposeSend handler, as a takeover does. */
  async function duringTakeover(method: string, identityId = 'id-a'): Promise<void> {
    emailHooks.onComposeSend.register('smime', async () => {
      await dispatchApiCall(SMIME, method, [bytes(), identityId, {}], { privileged: true });
      return false;
    });
    await emailHooks.onComposeSend.takeOver({} as never);
    clearAllHooks();
  }
  const sentHead = async (blob: Blob) => (await blob.text()).split('\r\n\r\n')[0].split('\r\n');

  it.each(['jmap.sendRaw', 'jmap.submitRaw'])('keeps an uncertain %s outcome after the plugin throws', async method => {
    const { SendUnconfirmedError } = await import('../jmap/email-submission');
    const keepsCopy = method === 'jmap.sendRaw';
    (keepsCopy ? sendRawEmail : submitRawEmail).mockRejectedValueOnce(new SendUnconfirmedError());
    const token = beginComposeTakeover('id-a', OPTIONS);
    await duringTakeover(method);
    expect(() => endComposeTakeover(token)).toThrow(expect.objectContaining({ name: 'SendUnconfirmedError', keepsCopy }));
  });

  it.each(['jmap.sendRaw', 'jmap.submitRaw'])('refuses every %s while the plugin may still work on a message the composer gave up on', async method => {
    let finish = () => {};
    const send = () => dispatchApiCall(SMIME, method, [bytes(), 'id-a', {}], { privileged: true });
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      emailHooks.onComposeSend.register('smime', () => new Promise((resolve) => { finish = () => resolve(false); }));
      const token = beginComposeTakeover('id-a', { requireTls: true });
      const taken = emailHooks.onComposeSend.takeOver({ identityId: 'id-a' } as never);
      await vi.advanceTimersByTimeAsync(10 * 60_000 + 100);
      expect(await taken).toBe('failed');
      endComposeTakeover(token);
    } finally {
      vi.useRealTimers();
    }
    // Nothing tells the late message from the next one, so neither goes.
    await expect(send()).rejects.toThrow('Not sent');
    await expect(send()).rejects.toThrow('Not sent');
    expect(sendRawEmail).not.toHaveBeenCalled();
    expect(submitRawEmail).not.toHaveBeenCalled();
    // Not for good: once the handler is done, the next one goes.
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await expect(send()).resolves.toBeDefined();
  });

  // A plugin that catches the unconfirmed error and sends again would deliver
  // the message twice.
  it.each(['jmap.sendRaw', 'jmap.submitRaw'])('sends nothing more in a takeover whose %s is unconfirmed', async method => {
    const { SendUnconfirmedError } = await import('../jmap/email-submission');
    const keepsCopy = method === 'jmap.sendRaw';
    const send = keepsCopy ? sendRawEmail : submitRawEmail;
    send.mockRejectedValueOnce(new SendUnconfirmedError());
    const outcomes: unknown[] = [];
    const token = beginComposeTakeover('id-a', OPTIONS);
    emailHooks.onComposeSend.register('smime', async () => {
      for (let i = 0; i < 2; i++) {
        outcomes.push(await dispatchApiCall(SMIME, method, [bytes(), 'id-a', {}], { privileged: true }).catch((e: unknown) => e));
      }
      return false;
    });
    await emailHooks.onComposeSend.takeOver({} as never);
    clearAllHooks();
    expect(send).toHaveBeenCalledTimes(1);
    expect(outcomes).toEqual([
      expect.objectContaining({ name: 'SendUnconfirmedError', keepsCopy }),
      expect.objectContaining({ name: 'SendUnconfirmedError', keepsCopy }),
    ]);
    expect(() => endComposeTakeover(token)).toThrow(expect.objectContaining({ name: 'SendUnconfirmedError' }));
  });

  // The sandbox stops waiting for an api call after a while; the host's send
  // goes on and may still deliver the message.
  it('ends a takeover as unconfirmed while its raw send is still running', async () => {
    let finish: (value: unknown) => void = () => {};
    sendRawEmail.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const token = beginComposeTakeover('id-a', OPTIONS);
    emailHooks.onComposeSend.register('smime', async () => {
      void dispatchApiCall(SMIME, 'jmap.sendRaw', [bytes(), 'id-a', {}], { privileged: true });
      // Its api call timed out: the plugin gives up on it.
      await new Promise(resolve => setTimeout(resolve, 0));
      return false;
    });
    await emailHooks.onComposeSend.takeOver({} as never);
    clearAllHooks();
    expect(sendRawEmail).toHaveBeenCalledTimes(1);
    expect(() => endComposeTakeover(token)).toThrow(expect.objectContaining({ name: 'SendUnconfirmedError', keepsCopy: true }));
    finish({ scheduled: false });
  });

  it('adds them to sendRaw', async () => {
    const token = beginComposeTakeover('id-a', OPTIONS);
    await duringTakeover('jmap.sendRaw');
    endComposeTakeover(token);
    expect(await sentHead(sendRawEmail.mock.calls[0][1] as Blob)).toEqual([...RAW.split('\r\n\r\n')[0].split('\r\n'), ...ADDED]);
    expect(await (sendRawEmail.mock.calls[0][1] as Blob).text()).toContain('\r\n\r\nMIIB\r\n');
  });

  it('adds them to submitRaw', async () => {
    const token = beginComposeTakeover('id-a', OPTIONS);
    await duringTakeover('jmap.submitRaw');
    endComposeTakeover(token);
    expect(await sentHead(submitRawEmail.mock.calls[0][0] as Blob)).toEqual([...RAW.split('\r\n\r\n')[0].split('\r\n'), ...ADDED]);
  });

  it('adds nothing for a takeover without options', async () => {
    const token = beginComposeTakeover('id-a');
    await duringTakeover('jmap.sendRaw');
    endComposeTakeover(token);
    expect(await (sendRawEmail.mock.calls[0][1] as Blob).text()).toBe(RAW);
  });

  it('adds nothing to a raw send for another identity', async () => {
    const token = beginComposeTakeover('id-b', OPTIONS);
    await duringTakeover('jmap.sendRaw');
    endComposeTakeover(token);
    expect(await (sendRawEmail.mock.calls[0][1] as Blob).text()).toBe(RAW);
  });

  it('adds nothing to a raw send outside a takeover', async () => {
    const token = beginComposeTakeover('id-a', OPTIONS);
    await dispatchApiCall(SMIME, 'jmap.sendRaw', [bytes(), 'id-a', {}], { privileged: true });
    endComposeTakeover(token);
    expect(await (sendRawEmail.mock.calls[0][1] as Blob).text()).toBe(RAW);
  });

  it.each(['jmap.sendRaw', 'jmap.submitRaw'])('refuses %s while two open sends of the identity want different options', async method => {
    const first = beginComposeTakeover('id-a', { requireTls: true });
    const second = beginComposeTakeover('id-a');
    await duringTakeover(method);
    expect(sendRawEmail).not.toHaveBeenCalled();
    expect(submitRawEmail).not.toHaveBeenCalled();
    // Nothing went out, so the second goes once the first is over.
    endComposeTakeover(first);
    await duringTakeover(method);
    endComposeTakeover(second);
    expect(sendRawEmail.mock.calls.length + submitRawEmail.mock.calls.length).toBe(1);
  });

  it('hands delivery notifications and required TLS on with sendRaw', async () => {
    const token = beginComposeTakeover('id-a', { requestDsn: true, requireTls: true });
    await duringTakeover('jmap.sendRaw');
    endComposeTakeover(token);
    expect(sendRawEmail.mock.calls[0][5]).toEqual({ outbox: true, submission: { requestDsn: true, requireTls: true } });
    expect(await (sendRawEmail.mock.calls[0][1] as Blob).text()).toBe(RAW);
  });

  it('hands them on with submitRaw', async () => {
    const token = beginComposeTakeover('id-a', { requestDsn: true });
    await duringTakeover('jmap.submitRaw');
    endComposeTakeover(token);
    expect(submitRawEmail.mock.calls[0].slice(1)).toEqual(['id-a', undefined, undefined, undefined, { requestDsn: true }]);
  });

  it('asks the server for nothing more when the composer set neither', async () => {
    const token = beginComposeTakeover('id-a', OPTIONS);
    await duringTakeover('jmap.sendRaw');
    await duringTakeover('jmap.submitRaw');
    endComposeTakeover(token);
    expect(sendRawEmail.mock.calls[0][5]).toEqual({ outbox: true });
    expect(submitRawEmail.mock.calls[0][5]).toBeUndefined();
  });
});

// A plugin's own raw send (outside a takeover) that came back unconfirmed: a
// second send of the same message waits for the server to show it didn't
// arrive, the way the offline outbox asks it (lib/store/outbox/dedupe.ts).
describe('a second raw send of a message whose first one is unconfirmed', () => {
  const WITH_ID = 'From: ann@example.com\r\nTo: bob@example.org\r\nMessage-ID: <m1@example.com>\r\nSubject: Hi\r\n\r\nHello\r\n';
  let sendRawEmail: ReturnType<typeof vi.fn>;
  let found: Array<{ id: string; messageId: string[]; mailboxIds: Record<string, boolean>; keywords: Record<string, boolean> }>;

  beforeEach(async () => {
    const { SendUnconfirmedError } = await import('../jmap/email-submission');
    resetPluginRateLimits();
    resetUnconfirmedRawSends();
    vi.useFakeTimers({ toFake: ['Date'] });
    found = [];
    sendRawEmail = vi.fn().mockRejectedValueOnce(new SendUnconfirmedError()).mockResolvedValue({ scheduled: false });
    const requestNetworkOnly = vi.fn(async (calls: Array<[string, Record<string, unknown>, string]>) => ({
      methodResponses: calls.map(([name, , id]) => {
        if (name === 'Mailbox/get') return [name, { list: [{ id: 'mb-drafts', role: 'drafts' }, { id: 'mb-sent', role: 'sent' }] }, id];
        if (name === 'Email/query') return [name, { ids: found.map(email => email.id) }, id];
        if (name === 'Email/get') return [name, { list: found }, id];
        return [name, { list: [] }, id];
      }),
    }));
    const client = { getAccountId: vi.fn(() => 'own'), submissionAccountFor: vi.fn(() => 'own'), requestNetworkOnly, getMailboxes: vi.fn(async () => []), hasDelayedSend: vi.fn(() => false) };
    useAuthStore.setState({ client: client as unknown as IJMAPClient });
    useAccountStore.setState({ activeAccountId: 'acct-1' });
    useEmailStore.setState({ sendRawEmail, emails: [], selectedEmail: null, mailboxes: [] } as never);
    useIdentityStore.setState({ identities: [{ id: 'id-a', name: 'Ann', email: 'ann@example.com' }] as never, preferredPrimaryId: 'id-a' });
  });
  afterEach(() => {
    vi.useRealTimers();
    resetUnconfirmedRawSends();
    useAuthStore.setState({ client: null });
    vi.clearAllMocks();
  });

  const sendRaw = () => dispatchApiCall(SMIME, 'jmap.sendRaw', [new TextEncoder().encode(WITH_ID), 'id-a', {}], { privileged: true }).catch((e: unknown) => e);

  it('is refused right away', async () => {
    expect(await sendRaw()).toMatchObject({ name: 'SendUnconfirmedError' });
    expect(await sendRaw()).toMatchObject({ name: 'SendUnconfirmedError' });
    expect(sendRawEmail).toHaveBeenCalledTimes(1);
  });

  it('goes once the server shows the first did not arrive', async () => {
    await sendRaw();
    vi.setSystemTime(Date.now() + 31_000);
    expect(await sendRaw()).toEqual({ scheduled: false });
    expect(sendRawEmail).toHaveBeenCalledTimes(2);
  });

  it('stays refused when the server has it in Sent', async () => {
    await sendRaw();
    found = [{ id: 'e1', messageId: ['m1@example.com'], mailboxIds: { 'mb-sent': true }, keywords: {} }];
    vi.setSystemTime(Date.now() + 31_000);
    expect(await sendRaw()).toMatchObject({ name: 'SendUnconfirmedError' });
    expect(await sendRaw()).toMatchObject({ name: 'SendUnconfirmedError' });
    expect(sendRawEmail).toHaveBeenCalledTimes(1);
  });

  // Refused for good, the plugin could never send the message again in this
  // tab although the error says "check Sent before sending again".
  it('is refused once more and then goes when the first left only a copy in Drafts', async () => {
    await sendRaw();
    found = [{ id: 'e1', messageId: ['m1@example.com'], mailboxIds: { 'mb-drafts': true }, keywords: { $draft: true } }];
    vi.setSystemTime(Date.now() + 31_000);
    expect(await sendRaw()).toMatchObject({ name: 'SendUnconfirmedError' });
    expect(sendRawEmail).toHaveBeenCalledTimes(1);
    expect(await sendRaw()).toEqual({ scheduled: false });
    expect(sendRawEmail).toHaveBeenCalledTimes(2);
  });

  it('lets a send that keeps no copy go after one more refusal', async () => {
    const client = useAuthStore.getState().client!;
    noteUnconfirmedRawSend('acct-1', 'm1@example.com');
    vi.setSystemTime(Date.now() + 31_000);
    await expect(reconcileRawSend(client, 'acct-1', 'm1@example.com', false)).rejects.toMatchObject({ name: 'SendUnconfirmedError' });
    await expect(reconcileRawSend(client, 'acct-1', 'm1@example.com', false)).resolves.toBeUndefined();
  });

  it('keeps refusing while the lookup itself fails', async () => {
    const client = useAuthStore.getState().client as unknown as { requestNetworkOnly: ReturnType<typeof vi.fn> };
    const answer = client.requestNetworkOnly.getMockImplementation()!;
    await sendRaw();
    vi.setSystemTime(Date.now() + 31_000);
    client.requestNetworkOnly.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await sendRaw()).toMatchObject({ name: 'SendUnconfirmedError' });
    expect(await sendRaw()).toMatchObject({ name: 'SendUnconfirmedError' });
    expect(sendRawEmail).toHaveBeenCalledTimes(1);
    client.requestNetworkOnly.mockImplementation(answer);
    expect(await sendRaw()).toEqual({ scheduled: false });
  });

  it('remembers 200 messages at most and none for longer than a day', async () => {
    const client = useAuthStore.getState().client!;
    noteUnconfirmedRawSend('acct-1', 'first@example.com');
    for (let i = 0; i < 200; i++) noteUnconfirmedRawSend('acct-1', `m${i}@example.com`);
    await expect(reconcileRawSend(client, 'acct-1', 'first@example.com', true)).resolves.toBeUndefined();
    await expect(reconcileRawSend(client, 'acct-1', 'm199@example.com', true)).rejects.toMatchObject({ name: 'SendUnconfirmedError' });

    vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
    noteUnconfirmedRawSend('acct-1', 'later@example.com');
    found = [{ id: 'e1', messageId: ['m199@example.com'], mailboxIds: { 'mb-sent': true }, keywords: {} }];
    await expect(reconcileRawSend(client, 'acct-1', 'm199@example.com', true)).resolves.toBeUndefined();
  });
});

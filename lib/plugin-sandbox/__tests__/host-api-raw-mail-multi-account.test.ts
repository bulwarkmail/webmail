import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '@/lib/plugin-types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useEmailStore } from '@/stores/email-store';
import { useIdentityStore } from '@/stores/identity-store';
import { setOutboxHooks, type OutboxHooks } from '@/lib/offline/outbox-hooks';
import { resetPluginRateLimits } from '../host-api-input';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { beginComposeTakeover, endComposeTakeover, resetComposeTakeovers } from '@/lib/outgoing/compose-takeover';
import { beginLabelTakeover, endLabelTakeover, resetLabelTakeovers } from '@/lib/outgoing/classification-raw';
import { resetUnconfirmedRawSends } from '@/lib/outgoing/unconfirmed-raw-sends';
import { dispatchApiCall } from '../host-api';

const SMIME: InstalledPlugin = {
  id: 'smime',
  name: 'S/MIME',
  version: '1.6.0',
  author: 'test',
  description: '',
  type: 'ui-extension',
  permissions: ['email:raw-send'],
  grantedPermissions: ['email:raw-send'],
  entrypoint: 'index.js',
  enabled: true,
  status: 'running',
  settings: {},
};

const RAW = 'From: ann@example.com\r\nTo: bob@example.org\r\nSubject: Re: External\r\nMessage-ID: <reply-1@example.com>\r\n\r\nSigned body\r\n';
const bytes = () => new TextEncoder().encode(RAW);

function makeClient(accountId: string) {
  return {
    getAccountId: vi.fn(() => accountId),
    getMailboxes: vi.fn(async () => [
      { id: `${accountId}-sent`, role: 'sent' },
      { id: `${accountId}-drafts`, role: 'drafts' },
    ]),
    hasDelayedSend: vi.fn(() => false),
    sendRawEmail: vi.fn(async (..._args: unknown[]) => ({ scheduled: false, emailId: `${accountId}-email`, isSmime: true })),
    submitRawEmail: vi.fn(async (..._args: unknown[]) => ({ scheduled: false, isSmime: true })),
    pruneEmailSubmissions: vi.fn(async () => undefined),
  };
}

describe('host-api-raw-mail multi-account identity resolution (plugins#67)', () => {
  let primaryClient: ReturnType<typeof makeClient>;
  let secondaryClient: ReturnType<typeof makeClient>;
  let sendRawEmailSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetPluginRateLimits();
    resetComposeTakeovers();
    resetLabelTakeovers();
    resetUnconfirmedRawSends();
    clearAllHooks();

    primaryClient = makeClient('jmap-primary');
    secondaryClient = makeClient('jmap-secondary');

    sendRawEmailSpy = vi.fn(async () => ({ scheduled: false, emailId: 'sent-1', isSmime: true }));

    useAuthStore.setState({
      client: primaryClient as unknown as IJMAPClient,
      activeAccountId: 'acc-primary',
      getClientForAccount: ((id: string) => {
        if (id === 'acc-primary') return primaryClient;
        if (id === 'acc-secondary') return secondaryClient;
        return undefined;
      }) as never,
    });
    useAccountStore.setState({ activeAccountId: 'acc-primary' });
    useEmailStore.setState({ sendRawEmail: sendRawEmailSpy, emails: [], selectedEmail: null, mailboxes: [] } as never);
    useIdentityStore.setState({
      identities: [{ id: 'id-1', name: 'Ann', email: 'ann@example.com' }] as never,
      preferredPrimaryId: 'id-1',
    });
  });

  afterEach(() => {
    clearAllHooks();
    resetComposeTakeovers();
    resetLabelTakeovers();
    resetUnconfirmedRawSends();
    setOutboxHooks(null);
    useAuthStore.setState({ client: null, activeAccountId: null });
    vi.clearAllMocks();
  });

  it('keeps single-account unprefixed identityId on active client for sendRaw and submitRaw', async () => {
    await dispatchApiCall(SMIME, 'jmap.sendRaw', [bytes(), 'id-1', {}], { privileged: true });
    expect(sendRawEmailSpy).toHaveBeenCalledTimes(1);
    expect(sendRawEmailSpy.mock.calls[0][0]).toBe(primaryClient);
    expect(sendRawEmailSpy.mock.calls[0][2]).toBe('id-1');

    await dispatchApiCall(SMIME, 'jmap.submitRaw', [bytes(), 'id-1', {}], { privileged: true });
    expect(secondaryClient.submitRawEmail).not.toHaveBeenCalled();
    expect(primaryClient.submitRawEmail).toHaveBeenCalledTimes(1);
    expect(primaryClient.submitRawEmail.mock.calls[0][1]).toBe('id-1');
  });

  it('strips cross-account prefix for multi-account primary identity on sendRaw and submitRaw', async () => {
    await dispatchApiCall(SMIME, 'jmap.sendRaw', [bytes(), 'acc-primary::id-1', {}], { privileged: true });
    expect(sendRawEmailSpy).toHaveBeenCalledTimes(1);
    expect(sendRawEmailSpy.mock.calls[0][0]).toBe(primaryClient);
    expect(sendRawEmailSpy.mock.calls[0][2]).toBe('id-1');
    expect(sendRawEmailSpy.mock.calls[0][5]).toMatchObject({ localAccountId: 'acc-primary' });

    await dispatchApiCall(SMIME, 'jmap.submitRaw', [bytes(), 'acc-primary::id-1', {}], { privileged: true });
    expect(primaryClient.submitRawEmail).toHaveBeenCalledTimes(1);
    expect(primaryClient.submitRawEmail.mock.calls[0][1]).toBe('id-1');
    expect(secondaryClient.submitRawEmail).not.toHaveBeenCalled();
  });

  it('routes multi-account secondary identity to secondary client with stripped rawId', async () => {
    await dispatchApiCall(SMIME, 'jmap.sendRaw', [bytes(), 'acc-secondary::id-2', {}], { privileged: true });
    expect(sendRawEmailSpy).toHaveBeenCalledTimes(1);
    expect(sendRawEmailSpy.mock.calls[0][0]).toBe(secondaryClient);
    expect(sendRawEmailSpy.mock.calls[0][2]).toBe('id-2');
    expect(sendRawEmailSpy.mock.calls[0][5]).toMatchObject({ localAccountId: 'acc-secondary' });

    await dispatchApiCall(SMIME, 'jmap.submitRaw', [bytes(), 'acc-secondary::id-2', {}], { privileged: true });
    expect(secondaryClient.submitRawEmail).toHaveBeenCalledTimes(1);
    expect(secondaryClient.submitRawEmail.mock.calls[0][1]).toBe('id-2');
    expect(primaryClient.submitRawEmail).not.toHaveBeenCalled();
  });

  it('matches composer takeover headers, label takeover, and offline outbox with prefixed identityId', async () => {
    const label = {
      id: 'conf',
      name: 'Confidential',
      description: '',
      color: '#cc0000',
      marking: 'CONFIDENTIAL',
      subjectTag: '[CONFIDENTIAL]',
      subjectPrefix: '[CONFIDENTIAL]',
      sensitivity: '' as const,
      extraHeaderValue: 'CONFIDENTIAL',
      requireEncryption: false,
      rank: 1,
    };
    const labelToken = beginLabelTakeover(
      {
        list: [label],
        required: false,
        defaultId: '',
        extraHeader: 'X-Classification',
      },
      label,
      'acc-secondary::id-2',
    );
    const composeToken = beginComposeTakeover('acc-secondary::id-2', {
      priority: 'high',
      requestDsn: true,
    });

    emailHooks.onComposeSend.register('smime', async () => {
      await dispatchApiCall(SMIME, 'jmap.sendRaw', [bytes(), 'acc-secondary::id-2', { labelToken: labelToken ?? undefined }], { privileged: true });
      return false;
    });
    await emailHooks.onComposeSend.takeOver({} as never);
    endLabelTakeover(labelToken);
    endComposeTakeover(composeToken);

    expect(sendRawEmailSpy).toHaveBeenCalledTimes(1);
    expect(sendRawEmailSpy.mock.calls[0][0]).toBe(secondaryClient);
    expect(sendRawEmailSpy.mock.calls[0][2]).toBe('id-2');
    expect(sendRawEmailSpy.mock.calls[0][5]).toEqual({
      outbox: true,
      submission: { requestDsn: true },
      localAccountId: 'acc-secondary',
    });
    const sentText = await (sendRawEmailSpy.mock.calls[0][1] as Blob).text();
    expect(sentText).toContain('X-Priority: 1 (Highest)');
    expect(sentText).toContain('X-Classification: CONFIDENTIAL');
  });

  it('queues submitRaw to offline outbox with secondary client and raw identityId', async () => {
    const queueRaw = vi.fn(async (..._args: unknown[]) => ({ scheduled: false, queued: true }));
    setOutboxHooks({
      shouldQueue: vi.fn(() => true),
      queueEmail: vi.fn(),
      queueRaw,
      resolveHeldAttachments: vi.fn(),
    } as unknown as OutboxHooks);

    const composeToken = beginComposeTakeover('acc-secondary::id-2', { requireTls: true });
    emailHooks.onComposeSend.register('smime', async () => {
      await dispatchApiCall(SMIME, 'jmap.submitRaw', [bytes(), 'acc-secondary::id-2', {}], { privileged: true });
      return false;
    });
    await emailHooks.onComposeSend.takeOver({} as never);
    endComposeTakeover(composeToken);

    expect(queueRaw).toHaveBeenCalledTimes(1);
    expect(queueRaw.mock.calls[0][0]).toBe(secondaryClient);
    expect(queueRaw.mock.calls[0][2]).toMatchObject({
      identityId: 'id-2',
      submitOnly: true,
      submission: { requireTls: true },
    });
  });

  it('rejects when prefixed localAccountId has no connected client', async () => {
    await expect(
      dispatchApiCall(SMIME, 'jmap.sendRaw', [bytes(), 'acc-missing::id-9', {}], { privileged: true }),
    ).rejects.toThrow(/no active session/i);
  });
});

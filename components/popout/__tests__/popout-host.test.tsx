import { draftMethods } from '@/lib/__tests__/helpers/draft-methods';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DISCARDED_KEEP_MS } from '@/lib/popout/discarded-undo';
import { FakeBroadcastChannel } from '@/lib/__tests__/fixtures/fake-broadcast-channel';
import { setLockedHere } from '@/lib/app-lock/state';
import { announceMovedToMainWindow, openPopoutChannel, requestWindowSession, watchMainWindow, askRescuedDraft, type PopoutMessage, type PopoutMovedNotice, type RescuedDraft } from '@/lib/popout/channel';
import { clearUndoHistory, undoHistory, undoLatest } from '@/lib/undo-history';
import { takeRescuedDraft } from '@/lib/popout/rescued-drafts';
import { onDraftsDeleted, type DeletedDrafts } from '@/lib/compose/deleted-drafts';
import { takeReturnedComposer } from '@/lib/popout/return-to-main';
import { createSessionOpener, credentialFingerprint } from '@/lib/popout/sealed';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useToastStore } from '@/stores/toast-store';
import { useOfflineStore } from '@/lib/offline/state';
import { emailHooks } from '@/lib/plugin-hooks';
import { PopoutHost } from '../popout-host';

// The main window's side of pop-outs. The next-intl mock returns the key.

const DRAFT: RescuedDraft = {
  localAccountId: 'alice',
  to: ['a@example.test'], subject: 'Closing', body: 'text', cc: [], bcc: [], draftId: 'old', attachments: [],
  state: { subject: 'Closing' } as never,
};

const original = { auth: useAuthStore.getState(), email: useEmailStore.getState(), accounts: useAccountStore.getState() };
let heard: PopoutMessage[];
let popout: NonNullable<ReturnType<typeof openPopoutChannel>>;
let client: { createDraft: ReturnType<typeof vi.fn>; deleteEmail: ReturnType<typeof vi.fn>; moveEmail: ReturnType<typeof vi.fn>; getEmail: ReturnType<typeof vi.fn>; getAllMailboxes: ReturnType<typeof vi.fn>; getAuthHeader: () => string; isOfflineOnly: () => boolean };
let lockRequests: string[];

// Rounds, not one long wait: a message and its answer are two hops, and a busy
// machine can run a single timer before the second hop is even queued. On
// fake time the rounds move the clock on instead.
const settle = async (ms = 10) => {
  for (let round = 0; round < 5; round++) {
    await act(async () => {
      if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(ms);
      else await new Promise((resolve) => setTimeout(resolve, ms));
    });
  }
};

/** Fake time, for the tests that wait out a hold or a debounce; none of them seals a session. */
const fakeTime = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });

/** Web Locks with one holder per name, as a browser has. */
function stubLocks() {
  const held = new Set<string>();
  lockRequests = [];
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request(name: string, options: { ifAvailable?: boolean }, callback: (lock: unknown) => Promise<unknown>) {
        lockRequests.push(name);
        if (options.ifAvailable && held.has(name)) return Promise.resolve(callback(null));
        held.add(name);
        return Promise.resolve(callback({}));
      },
    },
  });
}

beforeEach(() => {
  FakeBroadcastChannel.reset();
  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
  // The bridge makes pop-outs available without stubbing the display mode.
  window.bulwarkDesktop = { version: 1, platform: 'win32', windows: {} };
  stubLocks();
  sessionStorage.clear();
  heard = [];
  popout = openPopoutChannel((message) => heard.push(message))!;
  const deleteEmail = vi.fn(async () => {});
  client = {
    ...draftMethods(deleteEmail), resolveSendAccountId: async () => 'acc',
    createDraft: vi.fn(async () => 'new'), deleteEmail, getAuthHeader: () => 'Bearer main', getServerUrl: () => 'https://mail.example.test', isOfflineOnly: () => false,
    moveEmail: vi.fn(async () => {}), getEmail: vi.fn(async (id: string) => ({ id, mailboxIds: { 'trash-box': true } })), getAccountId: () => 'acc',
    getAllMailboxes: vi.fn(async () => [{ id: 'trash-box', role: 'trash' }, { id: 'drafts-box', role: 'drafts' }]),
  } as never;
  useAccountStore.setState({
    accounts: [{ id: 'alice', serverUrl: 'https://mail.example.test', username: 'alice', authMode: 'oauth', cookieSlot: 0 } as never],
    activeAccountId: 'alice',
  });
  useAuthStore.setState({
    isAuthenticated: true,
    isDemoMode: false,
    activeAccountId: 'alice',
    client: client as never,
    getAllConnectedClients: () => new Map([['alice', client]]) as never,
    getClientForAccount: (id: string) => (id === 'alice' ? client : undefined) as never,
  });
  useEmailStore.setState({ refreshCurrentMailbox: vi.fn(async () => {}) as never, fetchMailboxes: vi.fn(async () => {}) as never, pendingUndoSend: null });
  useToastStore.getState().clearToasts();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  popout.close();
  delete window.bulwarkDesktop;
  useAuthStore.setState(original.auth);
  useEmailStore.setState(original.email);
  useAccountStore.setState(original.accounts);
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
});

const answers = () => heard.filter((message) => message.type === 'session-answer');

/** A browser tab: not installed, with or without a mouse. */
function stubTab(fine: boolean) {
  delete window.bulwarkDesktop;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('pointer: fine') ? fine : false,
    addEventListener() {},
    removeEventListener() {},
  }));
  window.matchMedia = globalThis.matchMedia;
}

describe('in a browser tab on a phone or tablet', () => {
  it('runs nothing: no channel and no lock', async () => {
    stubTab(false);
    const opened = FakeBroadcastChannel.open.size;
    render(<PopoutHost />);
    await settle();
    expect(FakeBroadcastChannel.open.size).toBe(opened);
    expect(lockRequests).toEqual([]);
    popout.post({ type: 'main-ping' });
    await settle();
    expect(heard).toEqual([]);
  });
});

describe('in a browser tab on a computer', () => {
  it('lends its session to a composer popped out of it', async () => {
    stubTab(true);
    render(<PopoutHost />);
    await settle();
    await expect(requestWindowSession({}, 2000)).resolves.toMatchObject({
      activeAccountId: 'alice',
      sessions: [{ accountId: 'alice', authMode: 'oauth' }],
    });
  });
});

describe('PopoutHost', () => {
  it('holds no lock while idle, which would keep the page out of the back/forward cache', async () => {
    render(<PopoutHost />);
    await settle();
    expect(lockRequests).toEqual([]);
  });

  it('lends the session to a pop-out that asks, sealed', async () => {
    render(<PopoutHost />);
    await settle();
    await expect(requestWindowSession({}, 2000)).resolves.toMatchObject({
      activeAccountId: 'alice',
      sessions: [{ accountId: 'alice', authHeader: 'Bearer main', authMode: 'oauth' }],
    });
    expect(JSON.stringify(heard)).not.toContain('Bearer main');
  });

  it('names the server its client is signed in at, also when the list has another one on that host', async () => {
    Object.assign(client, { getServerUrl: () => 'https://mail.example.test/second' });
    render(<PopoutHost />);
    await settle();
    await expect(requestWindowSession({}, 2000)).resolves.toMatchObject({ sessions: [{ serverUrl: 'https://mail.example.test/second' }] });
  });

  it('answers nothing, and throws nothing, to a request whose key seals nothing', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      render(<PopoutHost />);
      await settle();
      const opener = await createSessionOpener();
      const { offers: _offers, ...p256 } = opener.publicKey;
      popout.post({ type: 'session-request', requestId: 'bad', publicKey: { ...p256, x: 'not a coordinate' } });
      await settle();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(answers()).toEqual([]);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('gives no credentials while the app is locked, to a pop-out that never heard of the lock', async () => {
    render(<PopoutHost />);
    await settle();
    setLockedHere(true);
    const opener = await createSessionOpener();
    popout.post({ type: 'session-request', requestId: 'r1', publicKey: opener.publicKey });
    await settle();
    expect(answers()).toEqual([]);
    setLockedHere(false);
    popout.post({ type: 'session-request', requestId: 'r2', publicKey: opener.publicKey });
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers().map((message) => (message as { requestId: string }).requestId)).toEqual(['r2']);
  });

  it('renews no token for a pop-out while the app is locked', async () => {
    const refresh = vi.fn(async () => 'next');
    useAuthStore.setState({ refreshAccessToken: refresh as never });
    render(<PopoutHost />);
    await settle();
    setLockedHere(true);
    try {
      const opener = await createSessionOpener();
      const rejectedFingerprint = await credentialFingerprint('Bearer main');
      popout.post({ type: 'session-request', requestId: 'r1', publicKey: opener.publicKey, accountId: 'alice', rejectedFingerprint });
      await settle(40);
      expect(refresh).not.toHaveBeenCalled();
      expect(answers()).toEqual([]);
    } finally {
      setLockedHere(false);
    }
  });

  it('answers nothing when the lock comes during the renewal', async () => {
    const refresh = vi.fn(async () => {
      setLockedHere(true);
      return 'next';
    });
    useAuthStore.setState({ refreshAccessToken: refresh as never });
    render(<PopoutHost />);
    await settle();
    try {
      const opener = await createSessionOpener();
      const rejectedFingerprint = await credentialFingerprint('Bearer main');
      popout.post({ type: 'session-request', requestId: 'r1', publicKey: opener.publicKey, accountId: 'alice', rejectedFingerprint });
      await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
      await settle(40);
      expect(answers()).toEqual([]);
    } finally {
      setLockedHere(false);
    }
  });

  it('a locked pop-out doesn\'t ask for a session', async () => {
    setLockedHere(true);
    await expect(requestWindowSession({}, 100)).resolves.toBeNull();
    setLockedHere(false);
    expect(heard.filter((message) => message.type === 'session-request')).toEqual([]);
  });

  it('a locked pop-out takes no session from the cookies either, and asks nobody', async () => {
    const fetched = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetched);
    setLockedHere(true);
    try {
      await expect(useAuthStore.getState().startSharedSession({ accountId: 'alice' })).resolves.toBe('no-session');
    } finally {
      setLockedHere(false);
    }
    expect(fetched).not.toHaveBeenCalled();
    expect(useAuthStore.getState().client).not.toBeNull();
  });

  it('says nothing while it has no session to lend, so a pop-out goes on to the cookies', async () => {
    useAuthStore.setState({ isAuthenticated: false });
    render(<PopoutHost />);
    await settle();
    await expect(requestWindowSession({}, 100)).resolves.toBeNull();
  });

  it('says nothing about a login it does not hold, so the window that holds it answers first', async () => {
    render(<PopoutHost />);
    await settle();
    await expect(requestWindowSession({ accountId: 'bob' }, 100)).resolves.toBeNull();
    expect(answers()).toEqual([]);
  });

  it('renews a token the server refused, once, in this window', async () => {
    const refresh = vi.fn(async () => 'next');
    useAuthStore.setState({ refreshAccessToken: refresh as never });
    render(<PopoutHost />);
    await settle();
    await requestWindowSession({ accountId: 'alice', rejectedAuthHeader: 'Bearer main' }, 2000);
    expect(refresh).toHaveBeenCalledWith({ accountId: 'alice' });
    refresh.mockClear();
    await requestWindowSession({ accountId: 'alice', rejectedAuthHeader: 'Bearer older' }, 2000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('saves a closing window\'s draft, replacing its version', async () => {
    render(<PopoutHost />);
    await settle();
    popout.post({ type: 'draft-rescue', draft: DRAFT });
    await settle();
    expect(client.createDraft).toHaveBeenCalledTimes(1);
    expect(client.createDraft.mock.calls[0].slice(0, 2)).toEqual([['a@example.test'], 'Closing']);
    expect(client.createDraft.mock.calls[0][7]).toBe('old');
  });

  it('keeps a closing window’s text for Continue draft when a handler declines', async () => {
    const hook = emailHooks.onPrepareDraftSave.register('prepare', () => false);
    try {
      render(<PopoutHost />);
      await settle();
      popout.post({ type: 'draft-rescue', draft: DRAFT });
      await settle();
      expect(client.createDraft).not.toHaveBeenCalled();
      expect(takeRescuedDraft()).toMatchObject({ subject: 'Closing', unsaved: true });
      expect(useToastStore.getState().toasts.map(item => item.title)).toEqual(['email_composer.plugin_save_failed']);
    } finally {
      hook.dispose();
    }
  });

  it('copies new parts of a rescued draft to its shared mailbox', async () => {
    const part = { name: 'part', type: 'application/octet-stream', size: 12, blobId: 'b' };
    const hook = emailHooks.onPrepareDraftSave.register('prepare', draft => ({ ...draft, attachments: [part] }));
    Object.assign(client, { resolveSendAccountId: async () => 'group', copyBlobs: async () => ({ b: 'copy' }) });
    try {
      render(<PopoutHost />);
      await settle();
      popout.post({ type: 'draft-rescue', draft: DRAFT });
      await settle();
      expect(client.createDraft.mock.calls[0][8]).toEqual([{ ...part, blobId: 'copy' }]);
    } finally {
      hook.dispose();
    }
  });

  it('confirms a quick reply saved for a closing message window', async () => {
    render(<PopoutHost />);
    await settle();
    popout.post({ type: 'draft-rescue', draft: { ...DRAFT, quickReply: true } });
    await settle();
    expect(useToastStore.getState().toasts.map((item) => item.title)).toEqual(['email_composer.draft_saved']);
  });

  it('saves it once with two main windows open', async () => {
    render(<><PopoutHost /><PopoutHost /></>);
    await settle();
    popout.post({ type: 'draft-rescue', draft: { ...DRAFT, rescueKey: 'k' } });
    await settle();
    expect(client.createDraft).toHaveBeenCalledTimes(1);
  });

  it('keeps the text for the "Continue draft" slot when the save fails, and says so', async () => {
    client.createDraft.mockRejectedValueOnce(new Error('Server down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<PopoutHost />);
    await settle();
    popout.post({ type: 'draft-rescue', draft: DRAFT });
    await settle();
    expect(useToastStore.getState().toasts.map((toast) => toast.type)).toEqual(['error']);
    expect(takeRescuedDraft()).toMatchObject({ subject: 'Closing', unsaved: true });
  });

  it('keeps the text too when the login is gone by then', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    useAuthStore.setState({ getClientForAccount: () => undefined });
    render(<PopoutHost />);
    await settle();
    popout.post({ type: 'draft-rescue', draft: DRAFT });
    await settle();
    expect(takeRescuedDraft()).toMatchObject({ subject: 'Closing' });
  });

  it('tells a reloaded pop-out which id its text was saved under', async () => {
    render(<PopoutHost />);
    await settle();
    popout.post({ type: 'draft-rescue', draft: { ...DRAFT, rescueKey: 'k1' } });
    await settle();
    await expect(askRescuedDraft('k1', 1000)).resolves.toEqual({ draftId: 'new', localAccountId: 'alice', accountId: 'acc', blobId: 'blob-new' });
    await expect(askRescuedDraft('nobody', 50)).resolves.toBeNull();
  });

  it('shows the offline signing notice in place of a sent toast', async () => {
    render(<PopoutHost />);
    await settle();
    popout.post({ type: 'sent', requestId: 'signed', notice: { accountId: 'alice', offlineSignedImages: true } });
    await settle();
    expect(useToastStore.getState().toasts).toEqual([expect.objectContaining({
      type: 'warning', title: 'email_composer.signature_images_offline_signed',
    })]);
  });

  it('shows the picture notice after the composer window closes', async () => {
    render(<PopoutHost />);
    await settle();
    const logo = 'https://brand.example/logo.png';
    popout.post({ type: 'sent', requestId: 'pictures', notice: { accountId: 'alice', linkedSignatureImages: [logo] } });
    await settle();
    expect(useToastStore.getState().toasts).toEqual([expect.objectContaining({ type: 'warning', message: logo })]);
  });

  it('takes over the send\'s outcome once, and offers Undo here', async () => {
    render(<><PopoutHost /><PopoutHost /></>);
    await settle();
    const pending = { submissionId: 's', sendAt: '2030-01-01T00:00:00Z', isSmime: false };
    popout.post({ type: 'sent', requestId: 'r1', notice: { accountId: 'alice', pendingUndoSend: pending } });
    await settle();
    expect(heard.filter((message) => message.type === 'sent-ack')).toHaveLength(1);
    expect(useEmailStore.getState().pendingUndoSend).toEqual(pending);
    expect(useToastStore.getState().toasts).toEqual([]);

    useEmailStore.setState({ pendingUndoSend: null });
    popout.post({ type: 'sent', requestId: 'r2', notice: { accountId: 'alice' } });
    await settle();
    expect(useToastStore.getState().toasts).toHaveLength(1);
  });

  // compose-p2-13: the Scheduled count kept a pop-out's undo-held send
  // until the page was reloaded, since nothing reports the release.
  it('asks for the Scheduled count again once a send held in a pop-out has gone', async () => {
    fakeTime();
    const refreshScheduledMetadata = vi.fn(async () => {});
    useEmailStore.setState({ refreshScheduledMetadata: refreshScheduledMetadata as never });
    render(<PopoutHost />);
    await settle();
    popout.post({ type: 'sent', requestId: 'r1', notice: { accountId: 'alice', scheduled: true, releasesAt: new Date(Date.now() + 100).toISOString() } });
    popout.post({ type: 'sent', requestId: 'r2', notice: { accountId: 'alice', scheduled: true, releasesAt: '2030-01-01T00:00:00Z' } });
    await settle();
    expect(refreshScheduledMetadata).not.toHaveBeenCalled();
    await settle(700);
    // Once, for the held one; the one scheduled for 2030 stays in the count.
    expect(refreshScheduledMetadata).toHaveBeenCalledTimes(1);
    expect(refreshScheduledMetadata).toHaveBeenCalledWith(client);
  });

  it('flags the original after a pop-out closes, except when the send was undone', async () => {
    fakeTime();
    const markEmailKeyword = vi.fn(async () => {});
    useEmailStore.setState({ markEmailKeyword, noteUndoHold: vi.fn() });
    render(<PopoutHost />);
    await settle();
    const sourceEmailSource = { clientAccountId: 'alice', accountId: 'team' };
    const notice = {
      accountId: 'alice', scheduled: true, releasesAt: new Date(Date.now() + 300).toISOString(),
      sourceEmailSource, keyword: '$forwarded' as const,
    };
    for (const id of ['one', 'two']) {
      const held = { ...notice, heldSubmissionId: id, sourceEmailId: 'original-' + id };
      popout.post({ type: 'sent', requestId: id, notice: held });
    }
    await settle();
    const undone = { type: 'mail-changed' as const, accountId: 'alice', cancelledSubmissionId: 'two' };
    popout.post(undone);
    await settle();
    popout.close();
    expect(markEmailKeyword).not.toHaveBeenCalled();
    await settle(450);
    expect(markEmailKeyword).toHaveBeenCalledTimes(1);
    expect(markEmailKeyword).toHaveBeenCalledWith(client, 'original-one', '$forwarded', sourceEmailSource);
  });

  // review-composer-2 finding 3: a main window without the sending login
  // can't write the flag, and says so in its answer.
  it('takes the answered flag on only with a client for the logins the send names', async () => {
    fakeTime();
    const markEmailKeyword = vi.fn(async () => {});
    useEmailStore.setState({ markEmailKeyword, noteUndoHold: vi.fn() });
    render(<PopoutHost />);
    await settle();
    const notice = {
      scheduled: true, releasesAt: new Date(Date.now() + 300).toISOString(),
      sourceEmailId: 'original', keyword: '$answered' as const, sourceLogin: 'alice',
    };
    popout.post({ type: 'sent', requestId: 'own', notice: { ...notice, accountId: 'alice', heldSubmissionId: 'own' } });
    popout.post({ type: 'sent', requestId: 'other', notice: { ...notice, accountId: 'bob', heldSubmissionId: 'other' } });
    await settle();
    const acks = heard.filter((message) => message.type === 'sent-ack');
    expect(acks).toEqual(expect.arrayContaining([
      { type: 'sent-ack', requestId: 'own', flagged: true },
      { type: 'sent-ack', requestId: 'other', flagged: false },
    ]));
    await settle(450);
    expect(markEmailKeyword).toHaveBeenCalledTimes(1);
  });

  // compose-p3-9: in the desktop app the count still held it minutes later.
  it('keeps a send in its Undo time in a pop-out out of Scheduled', async () => {
    const noteUndoHold = vi.fn();
    useEmailStore.setState({ noteUndoHold: noteUndoHold as never });
    render(<PopoutHost />);
    await settle();
    const releasesAt = new Date(Date.now() + 5000).toISOString();
    popout.post({ type: 'sent', requestId: 'r3', notice: { accountId: 'alice', scheduled: true, releasesAt, heldSubmissionId: 'sub-9', heldSubmissionAccountId: 'team' } });
    await settle();
    expect(noteUndoHold).toHaveBeenCalledWith(client, 'sub-9', releasesAt, 'team');
  });

  it('says once that a closed pop-out kept its draft, with Open and Discard', async () => {
    render(<><PopoutHost /><PopoutHost /></>);
    await settle();
    popout.post({ type: 'draft-kept', requestId: 'k1', notice: { draftId: 'd1', localAccountId: 'alice' } });
    await settle();
    const toasts = useToastStore.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0].title).toBe('email_composer.draft_saved');
    expect(toasts[0].action?.label).toBe('email_composer.discard');
    expect(toasts[0].secondaryAction?.label).toBe('compose_dock.open_draft');
    useOfflineStore.setState({ draftToOpen: null });
    act(() => toasts[0].secondaryAction!.onClick());
    expect(useOfflineStore.getState().draftToOpen).toEqual({ id: 'd1', jmap: '', account: 'alice' });
    useOfflineStore.setState({ draftToOpen: null });
  });

  // compose-p2-10: the window's bin.
  it('says a pop-out discarded its draft, with Undo', async () => {
    const deleted: DeletedDrafts[] = [];
    const stop = onDraftsDeleted((event) => deleted.push(event));
    render(<PopoutHost />);
    await settle();
    popout.post({ type: 'draft-kept', requestId: 'k2', notice: { draftId: 'd1', localAccountId: 'alice', discarded: true } });
    await settle();
    const toasts = useToastStore.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0].title).toBe('compose_ux.draft_discarded');
    expect(toasts[0].action?.label).toBe('compose_ux.undo');
    // Leaving the page ends the Undo: the draft is deleted then, not left behind.
    expect(client.deleteEmail).not.toHaveBeenCalled();
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    expect(client.deleteEmail).toHaveBeenCalledWith('d1', undefined);
    // The "Continue draft" bar here hears of it, so it doesn't stand for a draft that is gone.
    await settle();
    expect(deleted).toEqual([{ ids: ['d1'], accountId: undefined, localAccountId: 'alice' }]);
    stop();
  });

  it.each([
    ['it is not surely that draft', async () => false],
    ['it could not be removed', async () => { throw new Error('Server down'); }],
  ])('says that the draft stays when %s', async (_why, removeDraftVersion) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    Object.assign(client, { removeDraftVersion });
    render(<PopoutHost />);
    await settle();
    popout.post({ type: 'draft-kept', requestId: 'k9', notice: { draftId: 'd1', localAccountId: 'alice', discarded: true } });
    await settle();
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    await settle();
    expect(client.deleteEmail).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts.map((toast) => toast.title)).toContain('email_viewer.quick_reply_copy_in_drafts');
  });

  // desktop-p3-1: quick compose is used with this window in the tray, where its toast goes unseen.
  describe('in the desktop app, a composer window thrown away', () => {
    const RESTORE = {
      mode: 'compose' as const,
      initialData: { to: 'sam@example.test', cc: '', bcc: '', subject: 'Budget', body: '<p>Numbers</p>', showCc: false, showBcc: false, selectedIdentityId: null, subAddressTag: '', mode: 'compose' as const, draftId: 'd1', attachments: [{ blobId: 'b1', name: 'q3.pdf', size: 10 }] },
    };
    let notify: ReturnType<typeof vi.fn>;
    let opened: { url: string; options: Record<string, unknown> }[];

    beforeEach(() => {
      opened = [];
      notify = vi.fn(async () => ({ shown: true, playSound: false }));
      window.bulwarkDesktop = {
        version: 1,
        platform: 'win32',
        windows: { open: (url: string, options: Record<string, unknown>) => { opened.push({ url, options }); } },
        os: { notify },
      } as never;
    });

    /** The opened window asks for its draft and has it on screen, as a real one does. Returns what it got. */
    async function windowAsksForDraft() {
      const handoffId = new URL(opened[0].url, 'https://x.test').searchParams.get('handoff')!;
      const got: PopoutMessage[] = [];
      const window2 = openPopoutChannel((message) => got.push(message))!;
      window2.post({ type: 'handoff-request', handoffId });
      await settle();
      window2.post({ type: 'handoff-rendered', handoffId });
      await settle();
      window2.close();
      return got.find((message) => message.type === 'handoff-answer') as Extract<PopoutMessage, { type: 'handoff-answer' }>;
    }

    it('moves the draft to Trash now and asks the OS for "Draft discarded" with Undo; the toast here has none', async () => {
      render(<PopoutHost />);
      await settle();
      popout.post({ type: 'draft-kept', requestId: 'k3', notice: { draftId: 'd1', localAccountId: 'alice', discarded: true, restore: RESTORE } });
      await settle();
      expect(client.moveEmail).toHaveBeenCalledWith('d1', 'trash-box', undefined);
      expect(client.deleteEmail).not.toHaveBeenCalled();
      expect(notify).toHaveBeenCalledTimes(1);
      const request = notify.mock.calls[0][0] as { title: string; body: string; kind: string; actions: { id: string; label: string }[]; context: string };
      expect(request).toEqual(expect.objectContaining({ title: 'compose_ux.draft_discarded', body: 'Budget', kind: 'undo' }));
      expect(request.actions).toEqual([{ id: 'undo', label: 'compose_ux.undo' }]);
      expect(JSON.parse(request.context).discardedDraft).toEqual(expect.any(String));
      const toasts = useToastStore.getState().toasts;
      expect(toasts).toHaveLength(1);
      expect(toasts[0].title).toBe('compose_ux.draft_discarded');
      expect(toasts[0].action).toBeUndefined();
    });

    it('says it also for text never saved, and Undo opens quick compose with it, attachments included, as a new draft', async () => {
      const { reopenDiscarded } = await import('@/lib/popout/discarded-undo');
      render(<PopoutHost />);
      await settle();
      popout.post({ type: 'draft-kept', requestId: 'k4', notice: { localAccountId: 'alice', discarded: true, restore: { ...RESTORE, initialData: { ...RESTORE.initialData, draftId: null } } } });
      await settle();
      expect(client.deleteEmail).not.toHaveBeenCalled();
      expect(notify).toHaveBeenCalledTimes(1);
      const token = JSON.parse((notify.mock.calls[0][0] as { context: string }).context).discardedDraft as string;

      await act(async () => { expect(await reopenDiscarded(token)).toBe(true); });
      expect(opened).toHaveLength(1);
      expect(opened[0].url).toContain('/popout/compose?handoff=');
      expect(opened[0].options.quick).toBe(true);
      const answer = await windowAsksForDraft();
      expect(answer.payload?.initialData).toEqual(expect.objectContaining({ subject: 'Budget', body: '<p>Numbers</p>', draftId: null, unsaved: true, attachments: [{ blobId: 'b1', name: 'q3.pdf', size: 10 }] }));
    });

    it('Undo after a save moves the draft back to Drafts and opens it, attachments and all', async () => {
      const { reopenDiscarded } = await import('@/lib/popout/discarded-undo');
      render(<PopoutHost />);
      await settle();
      popout.post({ type: 'draft-kept', requestId: 'k6', notice: { draftId: 'd1', localAccountId: 'alice', discarded: true, restore: RESTORE } });
      await settle();
      const token = JSON.parse((notify.mock.calls[0][0] as { context: string }).context).discardedDraft as string;
      await act(async () => { expect(await reopenDiscarded(token)).toBe(true); });
      expect(client.moveEmail).toHaveBeenLastCalledWith('d1', 'drafts-box', undefined);
      const answer = await windowAsksForDraft();
      expect(answer.payload?.initialData).toEqual(expect.objectContaining({ subject: 'Budget', draftId: 'd1', unsaved: true, attachments: [{ blobId: 'b1', name: 'q3.pdf', size: 10 }] }));
      expect(client.deleteEmail).not.toHaveBeenCalled();
    });

    it('destroys the draft in Trash once Undo has run out, and leaves it there when the page goes first', async () => {
      render(<PopoutHost />);
      await settle();
      const timers = vi.spyOn(globalThis, 'setTimeout');
      popout.post({ type: 'draft-kept', requestId: 'k7', notice: { draftId: 'd7', localAccountId: 'alice', discarded: true, restore: RESTORE } });
      await settle();
      await act(async () => { window.dispatchEvent(new Event('pagehide')); });
      await settle();
      expect(client.deleteEmail).not.toHaveBeenCalled();
      await act(async () => { (timers.mock.calls.find(([, ms]) => ms === DISCARDED_KEEP_MS)![0] as () => void)(); });
      await settle();
      expect(client.deleteEmail).toHaveBeenCalledWith('d7', undefined);
    });

    it.each([
      ['there is no Trash', () => client.getAllMailboxes.mockResolvedValue([{ id: 'drafts-box', role: 'drafts' }]), 0],
      ['the move is refused', () => client.moveEmail.mockRejectedValue(new Error('forbidden')), 1],
    ])('leaves the draft where it is and says so when %s', async (_why, arrange, moves) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const deleted: DeletedDrafts[] = [];
      const stop = onDraftsDeleted((event) => deleted.push(event));
      arrange();
      render(<PopoutHost />);
      await settle();
      const timers = vi.spyOn(globalThis, 'setTimeout');
      popout.post({ type: 'draft-kept', requestId: `k-${moves}`, notice: { draftId: 'd9', localAccountId: 'alice', discarded: true, restore: RESTORE } });
      await settle();
      expect(client.moveEmail).toHaveBeenCalledTimes(moves);
      // That alone, with the desktop's own notice for the Undo.
      expect(useToastStore.getState().toasts.map((toast) => toast.title)).toEqual(['email_viewer.quick_reply_copy_in_drafts']);
      expect(notify).toHaveBeenCalledOnce();
      // Not when the Undo has run out either, wherever the draft lies by then.
      await act(async () => { (timers.mock.calls.find(([, ms]) => ms === DISCARDED_KEEP_MS)![0] as () => void)(); });
      await settle();
      expect(client.deleteEmail).not.toHaveBeenCalled();
      expect(deleted).toEqual([]);
      stop();
    });

    it('keeps a draft that was moved from Trash back to Drafts by hand', async () => {
      render(<PopoutHost />);
      await settle();
      const timers = vi.spyOn(globalThis, 'setTimeout');
      popout.post({ type: 'draft-kept', requestId: 'k8', notice: { draftId: 'd8', localAccountId: 'alice', discarded: true, restore: RESTORE } });
      await settle();
      client.getEmail.mockResolvedValue({ id: 'd8', mailboxIds: { 'drafts-box': true } });
      await act(async () => { (timers.mock.calls.find(([, ms]) => ms === DISCARDED_KEEP_MS)![0] as () => void)(); });
      await settle();
      expect(client.getEmail).toHaveBeenCalledWith('d8', undefined, { throwOnError: true });
      expect(client.deleteEmail).not.toHaveBeenCalled();
    });

    it('offers Undo here when the OS did not show it', async () => {
      notify.mockResolvedValue({ shown: false, reason: 'failed', playSound: false });
      render(<PopoutHost />);
      await settle();
      popout.post({ type: 'draft-kept', requestId: 'k5', notice: { draftId: 'd1', localAccountId: 'alice', discarded: true, restore: RESTORE } });
      await settle();
      const toasts = useToastStore.getState().toasts;
      expect(toasts).toHaveLength(1);
      expect(toasts[0].action?.label).toBe('compose_ux.undo');
    });
  });

  it('refreshes the list and counts when a pop-out changed mail, once for a burst', async () => {
    fakeTime();
    render(<PopoutHost />);
    await settle();
    popout.post({ type: 'mail-changed', accountId: 'alice' });
    popout.post({ type: 'mail-changed', accountId: 'alice' });
    await settle(400);
    expect(useEmailStore.getState().refreshCurrentMailbox).toHaveBeenCalledTimes(1);
    expect(useEmailStore.getState().fetchMailboxes).toHaveBeenCalledTimes(1);
  });

  it('tells pop-outs when its own list changed, since no push reports that to them', async () => {
    fakeTime();
    render(<PopoutHost />);
    await settle();
    act(() => useEmailStore.setState({ emails: [{ id: 'x' } as never] }));
    await settle(120);
    expect(heard).toContainEqual({ type: 'state-change' });
  });

  it('tells pop-outs when an account went away', async () => {
    render(<PopoutHost />);
    await settle();
    act(() => useAccountStore.setState({ accounts: [] }));
    await settle();
    expect(heard).toContainEqual({ type: 'account-removed', accountId: 'alice' });
  });
});

describe('watchMainWindow', () => {
  it('knows a main window is there, and hands it the draft', async () => {
    render(<PopoutHost />);
    await settle();
    const main = watchMainWindow();
    await settle();
    expect(main.alive()).toBe(true);
    expect(main.rescue(DRAFT)).toBe(true);
    await settle();
    expect(client.createDraft).toHaveBeenCalledTimes(1);
    main.stop();
  });

  it('won\'t hand a draft to a window that doesn\'t hold its login', async () => {
    render(<PopoutHost />);
    await settle();
    const main = watchMainWindow();
    await settle();
    expect(main.alive('alice')).toBe(true);
    expect(main.alive('bob')).toBe(false);
    expect(main.rescue({ ...DRAFT, localAccountId: 'bob' })).toBe(false);
    await settle();
    expect(client.createDraft).not.toHaveBeenCalled();
    main.stop();
  });

  it('knows at once when the last one closed, and takes nothing then', async () => {
    render(<PopoutHost />);
    await settle();
    const main = watchMainWindow();
    await settle();
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    cleanup();
    await settle();
    expect(main.alive()).toBe(false);
    expect(main.rescue(DRAFT)).toBe(false);
    expect(client.createDraft).not.toHaveBeenCalled();
    main.stop();
  });

  it('is not fooled by a closing window that still runs long enough to hear the ping', async () => {
    render(<PopoutHost />);
    await settle();
    const main = watchMainWindow();
    await settle();
    // Still mounted: the page is on its way out, its scripts haven't stopped.
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    const late = openPopoutChannel(() => {})!;
    late.post({ type: 'main-ping' });
    await settle();
    late.close();
    expect(main.alive()).toBe(false);
    expect(main.rescue(DRAFT)).toBe(false);
    main.stop();
  });

  it('takes nothing with no main window from the start', async () => {
    const main = watchMainWindow();
    await settle();
    expect(main.rescue(DRAFT)).toBe(false);
    main.stop();
  });
});

describe('sealed answers', () => {
  it('open only for the window that asked', async () => {
    render(<PopoutHost />);
    await settle();
    const other = await createSessionOpener();
    const mine = await createSessionOpener();
    popout.post({ type: 'session-request', requestId: 'r', publicKey: mine.publicKey });
    await settle();
    const [answer] = answers();
    expect(answer).toBeTruthy();
    if (answer.type !== 'session-answer') throw new Error('unreachable');
    await expect(mine.open(answer.sealed)).resolves.toMatchObject({ activeAccountId: 'alice' });
    await expect(other.open(answer.sealed)).rejects.toThrow();
  });
});

describe('a composer coming back', () => {
  const PAYLOAD = { mode: 'compose' as const, initialData: { subject: 'Back' } as never };

  afterEach(() => {
    takeReturnedComposer();
  });

  it('is taken once, and the answer goes back to the window that sent it', async () => {
    render(<PopoutHost />);
    await settle();
    popout.post({ type: 'composer-return', returnId: 'r1', accountId: 'alice', payload: PAYLOAD });
    await settle();
    const returned = takeReturnedComposer();
    expect(returned?.payload).toEqual(PAYLOAD);
    expect(lockRequests).toContain('bulwark-popout-return:r1');
    const claim = returned!.claim();
    await settle();
    expect(heard).toContainEqual({ type: 'composer-return-ready', returnId: 'r1' });
    popout.post({ type: 'composer-return-commit', returnId: 'r1' });
    await expect(claim).resolves.toBe(true);
    returned?.answer('shown');
    await settle();
    expect(heard).toContainEqual({ type: 'composer-return-answer', returnId: 'r1', status: 'shown' });
  });

  it('is left to a window holding its login', async () => {
    render(<PopoutHost />);
    await settle();
    popout.post({ type: 'composer-return', returnId: 'r1', accountId: 'bob', payload: PAYLOAD });
    await settle();
    expect(takeReturnedComposer()).toBeNull();
  });

  it('is refused while locked: nothing of it goes on screen', async () => {
    render(<PopoutHost />);
    await settle();
    setLockedHere(true);
    try {
      popout.post({ type: 'composer-return', returnId: 'r1', accountId: 'alice', payload: PAYLOAD });
      await settle();
      expect(takeReturnedComposer()).toBeNull();
    } finally {
      setLockedHere(false);
    }
  });

  it('a call-off after the mail page took it stops the page opening it', async () => {
    render(<PopoutHost />);
    await settle();
    popout.post({ type: 'composer-return', returnId: 'r1', accountId: 'alice', payload: PAYLOAD });
    await settle();
    const claim = takeReturnedComposer()!.claim();
    popout.post({ type: 'composer-return-cancel', returnId: 'r1' });
    await expect(claim).resolves.toBe(false);
  });

  it('goes when the pop-out calls it off', async () => {
    render(<PopoutHost />);
    await settle();
    popout.post({ type: 'composer-return', returnId: 'r1', accountId: 'alice', payload: PAYLOAD });
    await settle();
    popout.post({ type: 'composer-return-cancel', returnId: 'r1' });
    await settle();
    expect(takeReturnedComposer()).toBeNull();
  });
});

// mail-4: Archive or Delete in a message window closed the window and its
// toast with it, and Ctrl+Z in the main window didn't reach the move.
describe('a move a message window made', () => {
  const NOTICE: PopoutMovedNotice = {
    kind: 'archive',
    batches: [{ login: 'alice', points: [{ id: 'm1', mailboxIds: { inbox: true }, seen: true }] }],
  };

  it('gets its toast with Undo here, and Ctrl+Z puts the message back through this window\'s login', async () => {
    const restoreEmails = vi.fn(async () => {});
    Object.assign(client, { restoreEmails });
    clearUndoHistory();
    render(<PopoutHost />);
    await settle();
    let taken = false;
    await act(async () => {
      taken = await announceMovedToMainWindow(NOTICE, 2000);
    });
    expect(taken).toBe(true);
    const toasts = useToastStore.getState().toasts;
    // The main window's own word for it (mail-18).
    expect(toasts.map((toast) => toast.title)).toEqual(['mail_list_extra.archived']);
    expect(toasts[0].action?.label).toBe('notifications.undo');
    expect(undoHistory()).toHaveLength(1);
    await act(async () => {
      undoLatest();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(restoreEmails).toHaveBeenCalledWith([{ id: 'm1', mailboxIds: { inbox: true }, seen: true }], undefined);
  });

  it('is taken by one main window of two', async () => {
    clearUndoHistory();
    render(<><PopoutHost /><PopoutHost /></>);
    await settle();
    await act(async () => {
      await announceMovedToMainWindow(NOTICE, 2000);
    });
    await settle();
    expect(useToastStore.getState().toasts).toHaveLength(1);
    expect(undoHistory()).toHaveLength(1);
  });

  it('a delete for good still says so, without Undo', async () => {
    clearUndoHistory();
    render(<PopoutHost />);
    await settle();
    await act(async () => {
      await announceMovedToMainWindow({ kind: 'delete', batches: [] }, 2000);
    });
    const toasts = useToastStore.getState().toasts;
    expect(toasts.map((toast) => toast.title)).toEqual(['notifications.email_deleted']);
    expect(toasts[0].action).toBeUndefined();
    expect(undoHistory()).toHaveLength(0);
  });
});

it('cancels the same pop-out hold after the sending login reconnects', async () => {
  fakeTime();
  const markEmailKeyword = vi.fn(async () => {});
  useEmailStore.setState({ markEmailKeyword, noteUndoHold: vi.fn() });
  render(<PopoutHost />);
  await settle();
  popout.post({ type: 'sent', requestId: 'again', notice: {
    accountId: 'alice', scheduled: true, releasesAt: new Date(Date.now() + 400).toISOString(),
    heldSubmissionId: 'held', sourceEmailId: 'original', keyword: '$answered',
  } } as never);
  await settle();
  client = { ...client };
  popout.post({ type: 'mail-changed', accountId: 'alice', cancelledSubmissionId: 'held' } as never);
  await settle(600);
  expect(markEmailKeyword).not.toHaveBeenCalled();
});

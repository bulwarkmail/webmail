import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { EmailComposer, type ComposerDraftData } from '../email-composer';
import { useAuthStore } from '@/stores/auth-store';
import { UNDO_TOAST_DURATION } from '@/lib/email-action-toast';

const offlineQueue = vi.hoisted(() => ({ noteDraftReplacedElsewhere: vi.fn(async () => {}) }));
vi.mock('@/lib/offline/queue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/offline/queue')>()),
  noteDraftReplacedElsewhere: offlineQueue.noteDraftReplacedElsewhere,
}));

// ─── Heavy component mocks (mirrors composer-close-guard.test.tsx) ────────────

vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: () => React.createElement('div', { 'data-testid': 'rich-text-editor' }),
}));

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/identity/sub-address-helper', () => ({ SubAddressHelper: () => null }));
vi.mock('@/components/templates/template-picker', () => ({ TemplatePicker: () => null }));
vi.mock('@/components/templates/template-form', () => ({ TemplateForm: () => null }));
vi.mock('@/components/files/file-preview-modal', () => ({ FilePreviewModal: () => null }));
vi.mock('@/hooks/use-focus-trap', () => ({
  useFocusTrap: () => ({ current: null }),
}));
// Two logins of one user, as on the 0.16.23 and 1.0 test servers: the same
// address and the same account id `e` on both.
vi.mock('@/hooks/use-pro-multi-account-identities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-pro-multi-account-identities')>();
  const a = { id: 'login-a::id-a', email: 'me@example.org', name: 'Me', localAccountId: 'login-a' };
  const b = { id: 'login-b::id-b', email: 'me@example.org', name: 'Me', localAccountId: 'login-b' };
  const groups = [
    { localAccountId: 'login-a', accountLabel: 'A', identities: [a] },
    { localAccountId: 'login-b', accountLabel: 'B', identities: [b] },
  ];
  return { ...actual, useProMultiAccountIdentities: () => ({ enabled: true, groups, allIdentities: [a, b] }) };
});

// ─── Store mocks ──────────────────────────────────────────────────────────────

vi.mock('@/stores/auth-store', () => {
  const state = {
    client: null,
    identities: [],
    primaryIdentity: null,
    isAuthenticated: false,
    isDemoMode: false,
    activeAccountId: null,
    connectionLost: false,
    getClientForAccount: () => undefined,
    getAllConnectedClients: () => new Map(),
    syncIdentities: () => {},
    refreshIdentities: async () => {},
  };
  const hook = (sel?: (s: typeof state) => unknown) =>
    typeof sel === 'function' ? sel(state) : state;
  hook.getState = () => state;
  hook.setState = (p: Partial<typeof state>) => Object.assign(state, p);
  return { useAuthStore: hook };
});

vi.mock('@/stores/identity-store', () => {
  const state = {
    identities: [{ id: 'id-me', email: 'me@example.org', name: 'Me' }],
    defaultIdentityId: 'id-me',
  };
  const hook = (sel?: (s: typeof state) => unknown) =>
    typeof sel === 'function' ? sel(state) : state;
  hook.getState = () => state;
  hook.setState = (p: Partial<typeof state>) => Object.assign(state, p);
  return { useIdentityStore: hook, notifyIdentitySelected: () => {} };
});

vi.mock('@/stores/account-store', () => {
  const state = { accounts: [], getAccountById: () => undefined };
  const hook = (sel?: (s: typeof state) => unknown) =>
    typeof sel === 'function' ? sel(state) : state;
  hook.getState = () => state;
  hook.setState = (p: Partial<typeof state>) => Object.assign(state, p);
  return { useAccountStore: hook };
});

vi.mock('@/stores/email-store', () => {
  const state = {
    draftSaveEnabled: false,
    sendRawEmail: async () => ({ sent: true }),
  };
  const hook = (sel?: (s: typeof state) => unknown) =>
    typeof sel === 'function' ? sel(state) : state;
  hook.getState = () => state;
  hook.setState = (p: Partial<typeof state>) => Object.assign(state, p);
  return { useEmailStore: hook };
});

vi.mock('@/stores/settings-store', () => {
  const state = {
    timeFormat: '24h',
    plainTextMode: false,
    subAddressDelimiter: '+',
    autoSelectReplyIdentity: true,
    attachmentReminderEnabled: false,
    attachmentReminderKeywords: [],
    emptySubjectWarningEnabled: true,
    sendDelaySeconds: 0,
    signaturePosition: 'above_quote',
    signatureSeparatorEnabled: false,
    requestReadReceiptDefault: false,
    addTrustedSender: () => {},
    trustedSendersAddressBook: null,
    updateSetting: () => {},
  };
  const hook = (sel?: (s: typeof state) => unknown) =>
    typeof sel === 'function' ? sel(state) : state;
  hook.getState = () => state;
  hook.setState = (p: Partial<typeof state>) => Object.assign(state, p);
  return { useSettingsStore: hook };
});

vi.mock('@/stores/contact-store', () => {
  const state = {
    contacts: [],
    getAutocomplete: async () => [],
    addToTrustedSendersBook: async () => {},
  };
  const hook = (sel?: (s: typeof state) => unknown) =>
    typeof sel === 'function' ? sel(state) : state;
  hook.getState = () => state;
  hook.setState = (p: Partial<typeof state>) => Object.assign(state, p);
  return { useContactStore: hook };
});

vi.mock('@/stores/template-store', () => {
  const state = { templates: [], addTemplate: async () => {} };
  const hook = (sel?: (s: typeof state) => unknown) =>
    typeof sel === 'function' ? sel(state) : state;
  hook.getState = () => state;
  hook.setState = (p: Partial<typeof state>) => Object.assign(state, p);
  return { useTemplateStore: hook };
});

// ─── Misc dependency mocks ────────────────────────────────────────────────────

vi.mock('@/stores/toast-store', () => ({
  toast: { info: () => {}, error: () => {}, success: () => {} },
  useToastStore: { getState: () => ({ toasts: [] }) },
}));

vi.mock('@/lib/plugin-hooks', () => ({
  identityHooks: {
    onSignatureRender: { size: 0, transform: async (value: unknown) => value },
    onIdentitySelect: { size: 0, emit: async () => {} },
    onSelectReplyIdentity: { size: 0 },
  },
  templateHooks: {
    onTemplateRender: { size: 0, transform: async (value: unknown) => value },
    onTemplateApply: { size: 0, emit: async () => {} },
  },
  emailHooks: {
    onComposerOpen: { call: async () => [] },
    onRecipientChange: { call: async () => [] },
    getRecipientSuggestions: { call: async () => [] },
    onRecipientChipsChange: { transform: async (chips: unknown) => chips },
    onDraftChange: { emit: () => {} },
    onBeforeDraftAutoSave: { transform: async (draft: unknown) => draft },
    // No plugin checks sends here (size 0, as the real bus without one): the
    // message for a send check would be built otherwise, reading the other
    // login's identities from a client this test only half mocks.
    onBeforeEmailSend: { size: 0, intercept: async () => true, interceptOutcome: async () => 'allowed', interceptOutcomeTogether: async () => 'allowed' },
    onComposeSend: { intercept: async () => true, takeOver: async () => 'default' },
    onTransformOutgoingEmail: { transform: async (email: unknown) => email },
  },
  contactHooks: {
    search: { call: async () => [] },
    onProvideRecipientSuggestions: { transform: async (initial: unknown) => initial },
  },
}));

vi.mock('@/lib/email-sanitization', () => ({
  sanitizeSignatureHtml: (v: string) => v,
  sanitizeEmailHtml: (v: string) => v,
}));

vi.mock('@/lib/email-threading', () => ({
  computeReplyThreadingHeaders: () => ({ inReplyTo: [], references: [] }),
}));
vi.mock('@/lib/signature-utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/signature-utils')>()),
  appendPlainTextSignature: (body: string) => body,
  getPlainTextSignature: () => '',
  plainTextBodyHasSignature: () => false,
  plainTextBodyWithoutSignature: (body: string) => body,
}));
vi.mock('@/lib/sub-addressing', () => ({ generateSubAddress: () => '' }));
vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/components/email/quoted-html', () => ({
  buildQuotedHtmlBlock: () => '',
  serializeEditorContent: () => '',
}));
vi.mock('@/lib/template-utils', () => ({ substitutePlaceholders: (s: string) => s }));

// ─── Tests ────────────────────────────────────────────────────────────────────

/**
 * A draft is removed through the login it was saved with. Email and account
 * ids repeat across servers: the user's account is `e` on both, and a draft
 * id of one server can name an unrelated message on the other. Switching From
 * to the other login's identity doesn't move the draft until it is saved
 * again - so discarding, replacing and sending must not remove it through the
 * login of the current From.
 */
describe('a draft and the login it was saved with', () => {
  let clientA: Record<string, ReturnType<typeof vi.fn> | (() => unknown)>;
  let clientB: Record<string, ReturnType<typeof vi.fn> | (() => unknown)>;

  const makeClient = (ids: string[]) => {
    const createDraft = vi.fn();
    for (const id of ids) createDraft.mockResolvedValueOnce(id);
    return {
      createDraft,
      deleteEmail: vi.fn().mockResolvedValue(undefined),
      getEmail: vi.fn(async () => null),
      hasDelayedSend: () => false,
      getMaxDelayedSend: () => 0,
    };
  };

  beforeEach(() => {
    vi.useFakeTimers();
    clientA = makeClient(['draft-a2', 'draft-a3']);
    clientB = makeClient(['draft-b2', 'draft-b3']);
    useAuthStore.setState({
      client: clientA as never,
      activeAccountId: 'login-a' as never,
      getClientForAccount: ((id: string) => (id === 'login-a' ? clientA : id === 'login-b' ? clientB : undefined)) as never,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    useAuthStore.setState({ client: null, activeAccountId: null as never, getClientForAccount: (() => undefined) as never });
    vi.clearAllMocks();
  });

  const DRAFT: ComposerDraftData = {
    to: 'bob@example.com', cc: '', bcc: '', subject: 'Hello', body: '<p>x</p>', showCc: false, showBcc: false,
    selectedIdentityId: 'login-a::id-a', subAddressTag: '', mode: 'compose', draftId: 'draft-a1',
  };

  function open(initialData: ComposerDraftData, props: Partial<React.ComponentProps<typeof EmailComposer>> = {}) {
    const requestCloseRef = { current: null } as React.MutableRefObject<((afterClose?: () => void) => void) | null>;
    render(<EmailComposer initialData={initialData} requestCloseRef={requestCloseRef} onClose={vi.fn()} {...props} />);
    return {
      editSubject: async (from: string, to: string) => {
        fireEvent.change(screen.getByDisplayValue(from), { target: { value: to } });
        await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
      },
      switchFrom: (identityId: string) => fireEvent.change(screen.getByTestId('composer-from'), { target: { value: identityId } }),
      discard: async (onDiscardDraft: ReturnType<typeof vi.fn>) => {
        // The bin asks nothing; the draft goes once its Undo is over.
        fireEvent.click(screen.getByText('discard'));
        expect(screen.queryByRole('alertdialog')).toBeNull();
        expect(onDiscardDraft).not.toHaveBeenCalled();
        await act(async () => { await vi.advanceTimersByTimeAsync(UNDO_TOAST_DURATION); });
      },
      send: async () => {
        fireEvent.click(screen.getAllByTestId('composer-send')[0]);
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      },
    };
  }

  it('discards through the login the draft was saved with after From moved to another login', async () => {
    const onDiscardDraft = vi.fn();
    const composer = open(DRAFT, { onDiscardDraft });

    await composer.editSubject('Hello', 'Hello 2');
    expect(clientA.createDraft).toHaveBeenCalledTimes(1);
    composer.switchFrom('login-b::id-b');
    // Until the sender change autosaves, the draft still belongs to A.
    await act(async () => { await vi.advanceTimersByTimeAsync(1999); });
    await composer.discard(onDiscardDraft);

    expect(onDiscardDraft).toHaveBeenCalledWith('draft-a2', { accountId: undefined, localAccountId: 'login-a' });
  });

  it('moves a draft to the new login when only the sender changed and autosave ran', async () => {
    const onDiscardDraft = vi.fn();
    const composer = open(DRAFT, { onDiscardDraft });
    await composer.editSubject('Hello', 'Hello 2');
    composer.switchFrom('login-b::id-b');
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(clientB.createDraft).toHaveBeenCalledTimes(1);
    expect((clientB.createDraft as ReturnType<typeof vi.fn>).mock.calls[0][7]).toBeUndefined();
    expect(clientA.deleteEmail).toHaveBeenCalledWith('draft-a2', undefined);
    await composer.discard(onDiscardDraft);
    expect(onDiscardDraft).toHaveBeenCalledWith('draft-b2', { accountId: undefined, localAccountId: 'login-b' });
  });

  it('saves a new version through the new login and removes the old one through its own', async () => {
    const onDiscardDraft = vi.fn();
    const composer = open(DRAFT, { onDiscardDraft });

    await composer.editSubject('Hello', 'Hello 2');
    composer.switchFrom('login-b::id-b');
    await composer.editSubject('Hello 2', 'Hello 3');

    // Created through B with nothing for B to remove ...
    expect(clientB.createDraft).toHaveBeenCalledTimes(1);
    expect((clientB.createDraft as ReturnType<typeof vi.fn>).mock.calls[0][7]).toBeUndefined();
    expect((clientB.createDraft as ReturnType<typeof vi.fn>).mock.calls[0][13]?.previousDraftAccountId).toBeUndefined();
    // ... the version A saved goes through A, and B removes nothing.
    expect(clientA.deleteEmail).toHaveBeenCalledWith('draft-a2', undefined);
    expect(clientB.deleteEmail).not.toHaveBeenCalled();

    await composer.discard(onDiscardDraft);
    expect(onDiscardDraft).toHaveBeenCalledWith('draft-b2', { accountId: undefined, localAccountId: 'login-b' });
  });

  it('leaves the old version in its own login while the new one is only on the device', async () => {
    const composer = open(DRAFT);
    await composer.editSubject('Hello', 'Hello 2');
    (clientB.createDraft as ReturnType<typeof vi.fn>).mockReset();
    (clientB.createDraft as ReturnType<typeof vi.fn>).mockResolvedValue('local-standin');
    composer.switchFrom('login-b::id-b');
    await composer.editSubject('Hello 2', 'Hello 3');

    expect(clientB.createDraft).toHaveBeenCalledTimes(1);
    expect(clientA.deleteEmail).not.toHaveBeenCalled();
    expect(offlineQueue.noteDraftReplacedElsewhere).toHaveBeenCalledWith('login-b', 'local-standin', { login: 'login-a', jmap: undefined, id: 'draft-a2' });
  });

  it('keeps replacing versions through createDraft while the login stays the same', async () => {
    const composer = open({ ...DRAFT, draftLocalAccountId: 'login-a' });

    await composer.editSubject('Hello', 'Hello 2');
    await composer.editSubject('Hello 2', 'Hello 3');

    expect((clientA.createDraft as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[7])).toEqual(['draft-a1', 'draft-a2']);
    expect(clientA.deleteEmail).not.toHaveBeenCalled();
  });

  // A handoff can open with From already on B and the last saved version
  // still on A. No pending edit to flush before the send.
  const draftFromOtherLogin = {
    ...DRAFT, draftId: 'draft-a2', draftLocalAccountId: 'login-a', selectedIdentityId: 'login-b::id-b',
  };

  it('sends without handing the draft to the new login, then removes it through the one that saved it', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    const composer = open(draftFromOtherLogin, { onSend });
    await composer.send();

    expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ localAccountId: 'login-b', draftId: undefined, draftAccountId: undefined }), expect.anything());
    expect(clientA.deleteEmail).toHaveBeenCalledWith('draft-a2', undefined);
    expect(clientB.deleteEmail).not.toHaveBeenCalled();
  });

  it('keeps a draft whose send failed', async () => {
    const onSend = vi.fn().mockRejectedValue(new Error('Failed to send'));
    const composer = open(draftFromOtherLogin, { onSend });
    await composer.send();

    expect(onSend).toHaveBeenCalled();
    expect(clientA.deleteEmail).not.toHaveBeenCalled();
  });

  it('keeps a draft saved through another login when the host sent nothing', async () => {
    // The host has no connection and says so.
    const onSend = vi.fn().mockResolvedValue(false);
    const composer = open(draftFromOtherLogin, { onSend });
    await composer.send();

    expect(onSend).toHaveBeenCalled();
    expect(clientA.deleteEmail).not.toHaveBeenCalled();
    expect(clientB.deleteEmail).not.toHaveBeenCalled();
  });

  // Edit on A, switch From to B and send at once: the send saves the
  // pending sender change through B first, which removes A's version
  // through A, and hands the host B's version.
  describe.each([
    ['is sent', () => vi.fn().mockResolvedValue(undefined)],
    ['fails', () => vi.fn().mockRejectedValue(new Error('Failed to send'))],
    ['is not sent by the host', () => vi.fn().mockResolvedValue(false)],
  ] as const)('a message sent right after From moved to another login that %s', (_, makeSend) => {
    it('hands over the version saved through the new login and removes the old one only through its own', async () => {
      const onSend = makeSend();
      const composer = open(DRAFT, { onSend });
      await composer.editSubject('Hello', 'Hello 2');
      composer.switchFrom('login-b::id-b');
      await composer.send();

      expect(clientA.createDraft).toHaveBeenCalledTimes(1);
      expect(clientB.createDraft).toHaveBeenCalledTimes(1);
      expect((clientB.createDraft as ReturnType<typeof vi.fn>).mock.calls[0][7]).toBeUndefined();
      expect(onSend).toHaveBeenCalledTimes(1);
      expect(onSend).toHaveBeenCalledWith(
        expect.objectContaining({ localAccountId: 'login-b', draftId: 'draft-b2' }),
        expect.objectContaining({ draftId: 'draft-b2', draftLocalAccountId: 'login-b' }),
      );
      expect(clientA.deleteEmail).toHaveBeenCalledTimes(1);
      expect(clientA.deleteEmail).toHaveBeenCalledWith('draft-a2', undefined);
      expect(clientB.deleteEmail).not.toHaveBeenCalled();
    });
  });

  it('removes a draft opened from another login\'s group account through that login', async () => {
    const onDiscardDraft = vi.fn();
    // Opened from login B's unified-view row in the team account `c`; the
    // composer writes as A.
    const composer = open({ ...DRAFT, draftId: 'draft-b1', draftAccountId: 'c', draftLocalAccountId: 'login-b' }, { onDiscardDraft });

    await composer.editSubject('Hello', 'Hello 2');

    expect((clientA.createDraft as ReturnType<typeof vi.fn>).mock.calls[0][7]).toBeUndefined();
    expect(clientB.deleteEmail).toHaveBeenCalledWith('draft-b1', 'c');
    expect(clientA.deleteEmail).not.toHaveBeenCalled();

    await composer.discard(onDiscardDraft);
    expect(onDiscardDraft).toHaveBeenCalledWith('draft-a2', { accountId: undefined, localAccountId: 'login-a' });
  });

  it('discards an unsaved draft opened from another login through that login and account', async () => {
    const onDiscardDraft = vi.fn();
    const composer = open({ ...DRAFT, draftId: 'draft-b1', draftAccountId: 'c', draftLocalAccountId: 'login-b' }, { onDiscardDraft });

    fireEvent.change(screen.getByDisplayValue('Hello'), { target: { value: 'Hello 2' } });
    await composer.discard(onDiscardDraft);

    expect(onDiscardDraft).toHaveBeenCalledWith('draft-b1', { accountId: 'c', localAccountId: 'login-b' });
  });

  // The From address belongs to login B, which has no client (signed out on
  // its server, not reconnected yet). The draft is B's: it is not written
  // into login A's Drafts, on another server, and the composer says why.
  it('saves no draft through another login while the login of the From address is not connected', async () => {
    useAuthStore.setState({ getClientForAccount: ((id: string) => (id === 'login-a' ? clientA : undefined)) as never });
    const composer = open({ ...DRAFT, draftId: null, selectedIdentityId: 'login-b::id-b' });

    await composer.editSubject('Hello', 'Hello 2');

    expect(clientA.createDraft).not.toHaveBeenCalled();
    expect(clientB.createDraft).not.toHaveBeenCalled();
    expect(screen.getByText('not_connected')).toBeTruthy();
  });

  it('control: with that login connected the draft is saved through it', async () => {
    const composer = open({ ...DRAFT, draftId: null, selectedIdentityId: 'login-b::id-b' });

    await composer.editSubject('Hello', 'Hello 2');

    expect(clientB.createDraft).toHaveBeenCalledTimes(1);
    expect(clientA.createDraft).not.toHaveBeenCalled();
    expect(screen.queryByText('not_connected')).toBeNull();
  });
});

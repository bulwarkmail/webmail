import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import React from 'react';
import { EmailComposer, type ComposerDraftData } from '../email-composer';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { flushComposers, resetComposeFlushRegistry } from '@/lib/compose-flush-registry';
import { takeRescuedDraft } from '@/lib/popout/rescued-drafts';

// ─── Heavy component mocks (mirrors reply-addressing.test.tsx) ────────────────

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
vi.mock('@/hooks/use-pro-multi-account-identities', () => ({
  useProMultiAccountIdentities: () => ({ enabled: false, groups: [], allIdentities: [] }),
  stripCrossAccountIdentityPrefix: (id: string) => ({ localAccountId: null, rawId: id }),
}));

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
    identities: [{ id: 'id-me', email: 'me@example.com', name: 'Me' }],
    defaultIdentityId: 'id-me',
  };
  const hook = (sel?: (s: typeof state) => unknown) =>
    typeof sel === 'function' ? sel(state) : state;
  hook.getState = () => state;
  hook.setState = (p: Partial<typeof state>) => Object.assign(state, p);
  return { useIdentityStore: hook };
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
    sendRawEmail: async () => ({ sent: true }),
  };
  const hook = (sel?: (s: typeof state) => unknown) =>
    typeof sel === 'function' ? sel(state) : state;
  hook.getState = () => state;
  hook.setState = (p: Partial<typeof state>) => Object.assign(state, p);
  return { useEmailStore: hook };
});

const updateSetting = vi.fn();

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
    updateSetting: (...args: unknown[]) => updateSetting(...args),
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
    onBeforeEmailSend: { intercept: async () => true, interceptOutcome: async () => 'allowed', interceptOutcomeTogether: async () => 'allowed' },
    onComposeSend: { takeOver: async () => 'default' },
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
 * Before an automatic sign-out (organisation idle timeout or maximum session
 * length) every composer saves what the server doesn't have yet, through the
 * compose flush registry.
 */

const DRAFT: ComposerDraftData = {
  to: 'bob@example.com',
  cc: '',
  bcc: '',
  subject: 'Half-written',
  body: '<p>Still typing</p>',
  showCc: false,
  showBcc: false,
  selectedIdentityId: 'id-me',
  subAddressTag: '',
  mode: 'compose',
  draftId: null,
};

let createDraft: ReturnType<typeof vi.fn>;

beforeEach(() => {
  resetComposeFlushRegistry();
  createDraft = vi.fn().mockResolvedValue('draft-1');
  useAuthStore.setState({
    client: { createDraft, getEmail: vi.fn(), hasDelayedSend: () => false, getMaxDelayedSend: () => 0 } as never,
  });
});

afterEach(() => {
  useAuthStore.setState({ client: null });
});

describe('a composer that goes away with its page', () => {
  beforeEach(() => useAuthStore.setState({ isAuthenticated: true }));
  afterEach(() => useAuthStore.setState({ isAuthenticated: false }));

  it('saves the words the autosave has not stored yet, over the draft it has', async () => {
    const view = render(<EmailComposer initialData={{ ...DRAFT, draftId: 'draft-0' }} onClose={vi.fn()} onSaveState={vi.fn()} hostGone={() => true} />);
    fireEvent.change(screen.getByDisplayValue('Half-written'), { target: { value: 'Half-written more' } });
    view.unmount();

    await waitFor(() => expect(createDraft).toHaveBeenCalledTimes(1));
    expect(createDraft.mock.calls[0][1]).toBe('Half-written more');
    expect(createDraft.mock.calls[0][7]).toBe('draft-0');
  });

  it('leaves the text to a page that stays', async () => {
    const onSaveState = vi.fn();
    const view = render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} onSaveState={onSaveState} hostGone={() => false} />);
    fireEvent.change(screen.getByDisplayValue('Half-written'), { target: { value: 'Half-written more' } });
    view.unmount();
    await act(async () => { await flushComposers(5000); });

    expect(onSaveState).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Half-written more', unsaved: true }));
    expect(createDraft).not.toHaveBeenCalled();
  });

  it('saves no draft of a message nobody touched', async () => {
    const view = render(<EmailComposer onClose={vi.fn()} onSaveState={vi.fn()} hostGone={() => true} />);
    view.unmount();
    await act(async () => { await flushComposers(5000); });

    expect(createDraft).not.toHaveBeenCalled();
  });

  it('keeps the text for the mail page when the server refuses it', async () => {
    createDraft.mockRejectedValue(new Error('refused'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const view = render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} onSaveState={vi.fn()} hostGone={() => true} />);
      fireEvent.change(screen.getByDisplayValue('Half-written'), { target: { value: 'Half-written more' } });
      view.unmount();

      await waitFor(() => expect(takeRescuedDraft()).toMatchObject({ subject: 'Half-written more', unsaved: true }));
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe('a message whose own login is not here any more', () => {
  type Patch = { setState: (patch: object) => void };
  const accounts = (...ids: string[]) => (useAccountStore as unknown as Patch).setState({
    accounts: ids.map((id) => ({ id, email: id })), getAccountById: (id: string) => (ids.includes(id) ? { id, email: id } : undefined),
  });
  const OF_B = { ...DRAFT, selectedIdentityId: null, composerLogin: 'login-b', unsaved: true };
  beforeEach(() => useAuthStore.setState({ isAuthenticated: true, activeAccountId: 'login-a' }));
  afterEach(() => {
    accounts();
    useAuthStore.setState({ isAuthenticated: false, activeAccountId: null });
  });

  it('closes and waits for that login, wherever it is brought back', () => {
    accounts('login-a');
    const onClose = vi.fn();
    render(<EmailComposer initialData={OF_B} onClose={onClose} />);
    expect(onClose).toHaveBeenCalledOnce();
    expect(takeRescuedDraft()).toMatchObject({ subject: 'Half-written', composerLogin: 'login-b' });
    expect(takeRescuedDraft()).toBeNull();
    expect(createDraft).not.toHaveBeenCalled();
  });

  it('is never saved or sent through the active login, nor shown with its address', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onSend = vi.fn().mockResolvedValue(false);
    // No account list to go by: it stays open.
    render(<EmailComposer initialData={OF_B} onClose={vi.fn()} onSend={onSend} />);
    await act(async () => { await flushComposers(1000); });
    expect(createDraft).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain('me@example.com');
    fireEvent.click(screen.getAllByTestId('composer-send')[0]);
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    for (const [message] of onSend.mock.calls) expect(message.localAccountId).toBe('login-b');
    consoleError.mockRestore();
  });

  it('without a stored login is a message of the active one, as before', async () => {
    accounts('login-a');
    render(<EmailComposer initialData={{ ...DRAFT, unsaved: true }} onClose={vi.fn()} />);
    await act(async () => { await flushComposers(1000); });
    expect(createDraft).toHaveBeenCalledOnce();
  });
});

describe('composer flush before an automatic sign-out', () => {
  it('saves edits the autosave has not stored yet', async () => {
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    fireEvent.change(screen.getByDisplayValue('Half-written'), { target: { value: 'Half-written more' } });

    let result: Awaited<ReturnType<typeof flushComposers>> | undefined;
    await act(async () => { result = await flushComposers(5000); });

    expect(result).toEqual({ total: 1, settled: 1, failed: 0, timedOut: false });
    expect(createDraft).toHaveBeenCalledTimes(1);
    expect(createDraft.mock.calls[0][1]).toBe('Half-written more');
  });

  it('leaves a composer without changes alone', async () => {
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);

    await act(async () => { await flushComposers(5000); });

    expect(createDraft).not.toHaveBeenCalled();
  });

  it('saves a minimised composer opened again with its stashed edits', async () => {
    render(<EmailComposer initialData={{ ...DRAFT, unsaved: true }} onClose={vi.fn()} />);

    await act(async () => { await flushComposers(5000); });

    expect(createDraft).toHaveBeenCalledTimes(1);
    expect(createDraft.mock.calls[0][1]).toBe('Half-written');
  });

  // Closing keeps the draft without asking: the stashed edits are saved first.
  it('saves a composer opened with stashed edits before it closes', async () => {
    const onClose = vi.fn();
    const requestCloseRef: { current: ((afterClose?: () => void) => void) | null } = { current: null };
    render(<EmailComposer initialData={{ ...DRAFT, unsaved: true }} onClose={onClose} requestCloseRef={requestCloseRef} />);

    act(() => requestCloseRef.current?.());

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(createDraft).toHaveBeenCalledTimes(1);
    expect(createDraft.mock.calls[0][1]).toBe('Half-written');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('closes a composer opened with text the server already has without asking', () => {
    const onClose = vi.fn();
    const requestCloseRef: { current: ((afterClose?: () => void) => void) | null } = { current: null };
    render(<EmailComposer initialData={{ ...DRAFT, draftId: 'draft-0', unsaved: false }} onClose={onClose} requestCloseRef={requestCloseRef} />);

    act(() => requestCloseRef.current?.());

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onClose).toHaveBeenCalled();
  });

  it('autosaves a composer opened with stashed edits', async () => {
    vi.useFakeTimers();
    try {
      render(<EmailComposer initialData={{ ...DRAFT, unsaved: true }} onClose={vi.fn()} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(2500); });

      expect(createDraft).toHaveBeenCalledTimes(1);
      expect(createDraft.mock.calls[0][1]).toBe('Half-written');
    } finally {
      vi.useRealTimers();
    }
  });

  it('hands nothing back for stashed edits it did not change: the host has them', () => {
    const onSaveState = vi.fn();
    const view = render(<EmailComposer initialData={{ ...DRAFT, unsaved: true }} onClose={vi.fn()} onSaveState={onSaveState} />);
    view.unmount();

    expect(onSaveState).not.toHaveBeenCalled();
  });

  it('hands back the draft id an autosave of stashed edits got', async () => {
    const onSaveState = vi.fn();
    const view = render(<EmailComposer initialData={{ ...DRAFT, unsaved: true }} onClose={vi.fn()} onSaveState={onSaveState} />);
    await act(async () => { await flushComposers(5000); });
    view.unmount();

    expect(onSaveState).toHaveBeenCalledWith(expect.objectContaining({ draftId: 'draft-1', unsaved: false }));
  });

  it('waits for a send in flight and saves no draft of the sent message', async () => {
    let finishSend!: () => void;
    const onSend = vi.fn(() => new Promise<void>((resolve) => { finishSend = resolve; }));
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} onSend={onSend} />);
    fireEvent.change(screen.getByDisplayValue('Half-written'), { target: { value: 'Half-written more' } });
    fireEvent.click(screen.getAllByTestId('composer-send')[0]);
    await waitFor(() => expect(onSend).toHaveBeenCalled());
    const savesBeforeSignOut = createDraft.mock.calls.length;

    let done = false;
    const flushed = flushComposers(5000).then((r) => { done = true; return r; });
    await new Promise((r) => setTimeout(r, 300));
    expect(done).toBe(false);

    await act(async () => { finishSend(); });
    await expect(flushed).resolves.toMatchObject({ total: 1, failed: 0, timedOut: false });
    expect(createDraft).toHaveBeenCalledTimes(savesBeforeSignOut);
  });

  it('reports a save the server refused, so the login page can say so', async () => {
    createDraft.mockRejectedValue(new Error('refused'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
      fireEvent.change(screen.getByDisplayValue('Half-written'), { target: { value: 'Half-written more' } });

      let result: Awaited<ReturnType<typeof flushComposers>> | undefined;
      await act(async () => { result = await flushComposers(5000); });
      expect(result).toMatchObject({ total: 1, failed: 1 });
    } finally {
      consoleError.mockRestore();
    }
  });

  it('saves again what was typed while the save ran', async () => {
    const saves: Array<() => void> = [];
    createDraft.mockImplementation(() => new Promise<string>((resolve) => { saves.push(() => resolve(`draft-${saves.length}`)); }));
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    fireEvent.change(screen.getByDisplayValue('Half-written'), { target: { value: 'Half-written more' } });
    let result: Awaited<ReturnType<typeof flushComposers>> | undefined;
    void flushComposers(5000).then((r) => { result = r; });
    await waitFor(() => expect(saves).toHaveLength(1));
    fireEvent.change(screen.getByDisplayValue('Half-written more'), { target: { value: 'Half-written to the end' } });
    await act(async () => { saves[0](); });
    expect(result).toBeUndefined();
    await waitFor(() => expect(saves).toHaveLength(2));
    await act(async () => { saves[1](); });
    await waitFor(() => expect(result).toMatchObject({ failed: 0, timedOut: false }));
    expect(createDraft.mock.calls[1][1]).toBe('Half-written to the end');
  });

  it('says so when its account has no connection to save through', async () => {
    useAuthStore.setState({ client: null });
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    fireEvent.change(screen.getByDisplayValue('Half-written'), { target: { value: 'Half-written more' } });
    let result: Awaited<ReturnType<typeof flushComposers>> | undefined;
    await act(async () => { result = await flushComposers(5000); });
    expect(result).toMatchObject({ total: 1, failed: 1 });
  });

  it('hands an already-saved state back as saved', async () => {
    const onSaveState = vi.fn();
    const view = render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} onSaveState={onSaveState} />);
    fireEvent.change(screen.getByDisplayValue('Half-written'), { target: { value: 'Half-written more' } });
    await act(async () => { await flushComposers(5000); });
    view.unmount();

    expect(onSaveState).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Half-written more', unsaved: false }));
  });

  it('marks the state it hands to the host on unmount as unsaved', () => {
    const onSaveState = vi.fn();
    const view = render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} onSaveState={onSaveState} />);
    fireEvent.change(screen.getByDisplayValue('Half-written'), { target: { value: 'Half-written more' } });
    view.unmount();

    expect(onSaveState).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Half-written more', unsaved: true }));
  });

  it('unregisters when it unmounts', async () => {
    const view = render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    view.unmount();

    await expect(flushComposers(1000)).resolves.toMatchObject({ total: 0 });
  });
});

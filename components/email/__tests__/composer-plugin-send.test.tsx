import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';
import { composeTakeoverOptions } from '@/lib/outgoing/compose-takeover';
import { useIdentityStore } from '@/stores/identity-store';
import { useAuthStore } from '@/stores/auth-store';

const hoisted = vi.hoisted(() => ({
  takeOver: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(() => 'toast-1'),
  toastDismiss: vi.fn(),
  transform: vi.fn(async (email: unknown) => email),
}));

// ─── Heavy component mocks (mirrors composer-from-override-envelope.test.tsx) ─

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
    identities: [
      { id: 'id-me', email: 'me@example.com', name: 'Me' },
      { id: 'id-sales', email: 'sales@example.com', name: 'Sales' },
    ] as Array<Record<string, unknown>>,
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
    // The default position: replies/forwards get the signature appended at
    // send time rather than embedded above the quote.
    signaturePosition: 'below_quote',
    signatureSeparatorEnabled: true,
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
    collectSentRecipients: async () => {},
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
  toast: { info: () => {}, error: hoisted.toastError, success: hoisted.toastSuccess, dismiss: hoisted.toastDismiss },
}));

vi.mock('@/lib/plugin-hook-bus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/plugin-hook-bus')>()),
  pluginRunsTakeOver: () => true,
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
    onComposeSend: { takeOver: hoisted.takeOver },
    onTransformOutgoingEmail: { transform: hoisted.transform },
  },
  // Every raw send in these tests comes from the plugin running the takeover.
  contactHooks: {
    search: { call: async () => [] },
    onProvideRecipientSuggestions: { transform: async (initial: unknown) => initial },
  },
}));

vi.mock('@/lib/email-sanitization', () => ({
  sanitizeSignatureHtml: (v: string) => v,
  sanitizeSignatureHtmlForDisplay: (v: string) => v,
  sanitizeEmailHtml: (v: string) => v,
  sanitizePluginBodyHtml: (v: string) => v,
}));
vi.mock('@/lib/html-escape', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/html-escape')>()),
  escapeHtml: (v: string) => v,
}));

vi.mock('@/lib/email-threading', () => ({
  computeReplyThreadingHeaders: () => ({ inReplyTo: [], references: [] }),
}));
vi.mock('@/lib/sub-addressing', () => ({ generateSubAddress: () => '' }));
vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/components/email/quoted-html', () => ({
  buildQuotedHtmlBlock: () => '',
  serializeEditorContent: () => '',
}));
vi.mock('@/lib/template-utils', () => ({ substitutePlaceholders: (s: string) => s }));


// #1207: after a plugin (S/MIME) sent the message itself the composer stayed
// open and empty, and a plugin that failed or was cancelled still had the
// draft deleted. A throwing plugin let the message go out unsigned.

const DRAFT = {
  to: 'bob@example.com',
  cc: '',
  bcc: '',
  subject: 'Signed hello',
  body: '<p>Hi</p>',
  showCc: false,
  showBcc: false,
  selectedIdentityId: 'id-me',
  subAddressTag: '',
  mode: 'compose' as const,
  draftId: null,
};

function renderComposer() {
  const onSend = vi.fn();
  const onClose = vi.fn();
  render(<EmailComposer initialData={DRAFT} onSend={onSend} onClose={onClose} />);
  fireEvent.click(screen.getAllByTestId('composer-send')[0]);
  return { onSend, onClose };
}

describe('composer send taken over by a plugin (#1207)', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('closes after the plugin sent the message', async () => {
    hoisted.takeOver.mockResolvedValue('handled');
    const { onSend, onClose } = renderComposer();

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onSend).not.toHaveBeenCalled();
  });

  // Closed while the plugin sends: the draft goes once it has sent, and so
  // must the "Draft saved" toast with Open that the close showed (#2130).
  it('takes back the "Draft saved" toast once the plugin has sent the message', async () => {
    let finish: (outcome: string) => void = () => {};
    hoisted.takeOver.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    render(<EmailComposer initialData={{ ...DRAFT, draftId: 'draft-1' }} onSend={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(screen.getAllByTestId('composer-send')[0]);
    await waitFor(() => expect(hoisted.takeOver).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getAllByTestId('composer-close')[0]);
    await waitFor(() => expect(hoisted.toastSuccess).toHaveBeenCalledWith('draft_saved', expect.anything()));
    expect(hoisted.toastDismiss).not.toHaveBeenCalled();

    finish('handled');
    await waitFor(() => expect(hoisted.toastDismiss).toHaveBeenCalledWith('toast-1'));
  });

  // Edits while the plugin's prompt is open never reached the message it
  // sends (#2130): the message takes none until the plugin is done.
  it('locks the message while the plugin has it, and unlocks it after', async () => {
    let finish: (outcome: string) => void = () => {};
    hoisted.takeOver.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const { onClose } = renderComposer();
    const message = screen.getByTestId('composer-message');
    expect(message).not.toHaveAttribute('inert');

    await waitFor(() => expect(hoisted.takeOver).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(message).toHaveAttribute('inert'));
    expect(message).toHaveAttribute('aria-busy', 'true');
    // Close stays: the plugin still sends what it has.
    expect(screen.getAllByTestId('composer-close')[0].closest('[inert]')).toBeNull();

    finish('aborted');
    await waitFor(() => expect(message).not.toHaveAttribute('inert'));
    expect(message).not.toHaveAttribute('aria-busy');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps the message when the plugin aborts', async () => {
    hoisted.takeOver.mockResolvedValue('aborted');
    const { onSend, onClose } = renderComposer();

    await waitFor(() => expect(hoisted.takeOver).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getAllByTestId('composer-send')[0]).not.toBeDisabled());
    expect(screen.getByDisplayValue('Signed hello')).toBeInTheDocument();
    expect(onSend).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(hoisted.toastError).not.toHaveBeenCalled();
  });

  it('does not send unsigned when the plugin fails', async () => {
    hoisted.takeOver.mockResolvedValue('failed');
    const { onSend, onClose } = renderComposer();

    await waitFor(() => expect(hoisted.toastError).toHaveBeenCalledWith('send_plugin_failed'));
    expect(screen.getByDisplayValue('Signed hello')).toBeInTheDocument();
    expect(onSend).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('sends normally when no plugin takes the send', async () => {
    hoisted.takeOver.mockResolvedValue('default');
    const { onSend } = renderComposer();

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  });

  it('sends the headers a plugin added to the outgoing message', async () => {
    hoisted.takeOver.mockResolvedValue('default');
    hoisted.transform.mockImplementationOnce(async (email: unknown) => ({
      ...(email as Record<string, unknown>),
      headers: { 'X-Classification': 'Internal' },
    }));
    const { onSend } = renderComposer();

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0][0].headers).toEqual({ 'X-Classification': 'Internal' });
  });

  it('tells onTransformOutgoingEmail which composer sends, and starts with no keywords', async () => {
    hoisted.takeOver.mockResolvedValue('default');
    const { onSend } = renderComposer();

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const input = hoisted.transform.mock.calls[0][0] as { composerId?: string; keywords?: string[] };
    expect(input.composerId).toEqual(expect.any(String));
    expect(input.composerId).toBe(onSend.mock.calls[0][0].composerId);
    expect(input.keywords).toEqual([]);
    // Nothing added: nothing to set.
    expect(onSend.mock.calls[0][0].keywords).toBeUndefined();
  });

  it('tells onComposeSend which composer sends, the same id as onTransformOutgoingEmail', async () => {
    hoisted.takeOver.mockResolvedValue('default');
    const { onSend } = renderComposer();

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const request = hoisted.takeOver.mock.calls[0][0] as { composerId?: string };
    expect(request.composerId).toEqual(expect.any(String));
    expect(request.composerId).toBe(onSend.mock.calls[0][0].composerId);
  });

  it('sends the custom keywords a plugin added, without system ones', async () => {
    hoisted.takeOver.mockResolvedValue('default');
    hoisted.transform.mockImplementationOnce(async (email: unknown) => ({
      ...(email as Record<string, unknown>),
      keywords: ['akte-01/2026', '$seen', '$Draft', '$flagged', '$label:clients', 'bad keyword', 'AKTE-01/2026'],
    }));
    const { onSend } = renderComposer();

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0][0].keywords).toEqual(['akte-01/2026', '$flagged', '$label:clients']);
  });
});

// #1805: a plugin that takes the send over builds the MIME itself, so the
// host adds what the composer set to the plugin's raw send. The composer
// registers it with the takeover.
describe('send options a plugin takeover carries', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("hands the identity's Reply-To, the read receipt, the priority, DSN and required TLS to the plugin's raw send", async () => {
    const identities = useIdentityStore.getState().identities;
    useIdentityStore.setState({
      identities: identities.map((identity) => identity.id === 'id-me'
        ? { ...identity, replyTo: [{ name: 'Team', email: 'team@example.com' }] }
        : identity),
    });
    let seen: ReturnType<typeof composeTakeoverOptions> = null;
    hoisted.takeOver.mockImplementation(async () => {
      seen = composeTakeoverOptions('smime', 'id-me');
      return 'handled';
    });
    // DSN only goes out where the server offers it (#1883).
    const authState = useAuthStore.getState() as unknown as { client: unknown };
    const previousClient = authState.client;
    authState.client = new Proxy({}, {
      get: (_target, prop) => prop === 'supportsSubmissionExtension'
        ? (name: string) => name === 'DSN'
        : prop === 'then' ? undefined : () => undefined,
    });
    try {
      const onClose = vi.fn();
      render(
        <EmailComposer
          initialData={{ ...DRAFT, requestReadReceipt: true, requestDsn: true, requireTls: true, priority: 'high' }}
          onSend={vi.fn()}
          onClose={onClose}
        />,
      );
      fireEvent.click(screen.getAllByTestId('composer-send')[0]);
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    } finally {
      useIdentityStore.setState({ identities });
      authState.client = previousClient;
    }

    expect(seen).toEqual({
      replyTo: [{ name: 'Team', email: 'team@example.com' }],
      readReceiptTo: 'me@example.com',
      priority: 'high',
      requestDsn: true,
      requireTls: true,
    });
    // Closed with the send: a later raw send completes nothing.
    expect(composeTakeoverOptions('smime', 'id-me')).toBeNull();
  });
});

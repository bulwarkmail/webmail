import { render, act, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';
import { useAuthStore } from '@/stores/auth-store';
import { actedRecently, resetUserActions } from '@/lib/plugin-sandbox/user-actions';

// A plugin that handles attachments (onBeforeBlobUpload) may ask about a
// file the user attaches: Nextcloud offers to upload a large one and link it.
// On a phone its dialog covers the whole screen, which the app allows only
// right after the user acted for that plugin. Attaching the file is that act;
// a file handed to the composer from elsewhere is not.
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
    emptySubjectWarningEnabled: false,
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

vi.mock('@/stores/toast-store', () => ({
  toast: { info: () => {}, error: () => {}, success: () => {} },
}));

// The attachment handler of the plugin "cloud": notes whether the user's act
// counted for it at the moment the composer asks it.
const { seen } = vi.hoisted(() => ({ seen: { acted: [] as boolean[] } }));

vi.mock('@/lib/plugin-hooks', async () => {
  const { actedRecently: acted } = await import('@/lib/plugin-sandbox/user-actions');
  return {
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
      onBeforeAttachmentUpload: { size: 0, intercept: async () => true },
      onBeforeBlobUpload: {
        pluginIds: () => ['cloud'],
        transform: async (fileId: unknown) => { seen.acted.push(acted('cloud')); return fileId; },
      },
      onAfterAttachmentUpload: { emit: () => {} },
    },
    contactHooks: {
      search: { call: async () => [] },
      onProvideRecipientSuggestions: { transform: async (initial: unknown) => initial },
    },
    isExternalAttachmentResult: () => false,
  };
});

vi.mock('@/lib/plugin-storage', () => ({
  fileStorage: {
    saveFile: async () => {},
    getFile: async () => null,
    deleteFile: async () => {},
  },
}));

vi.mock('@/lib/upload-progress', () => ({
  onUploadProgress: () => () => {},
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

const DRAFT = {
  to: 'bob@example.com',
  cc: '',
  bcc: '',
  subject: 'Report',
  body: '<p>See the file</p>',
  showCc: false,
  showBcc: false,
  selectedIdentityId: 'id-me',
  subAddressTag: '',
  mode: 'compose' as const,
  draftId: null,
};

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe('composer: attaching a file counts as acting for the plugins that handle attachments', () => {
  afterEach(() => {
    useAuthStore.setState({ client: null });
    resetUserActions();
    seen.acted = [];
    vi.clearAllMocks();
  });

  function mockClient() {
    useAuthStore.setState({
      client: {
        uploadBlob: vi.fn().mockResolvedValue({ blobId: 'blob-1' }),
        hasDelayedSend: () => false,
        getMaxDelayedSend: () => 0,
      } as never,
    });
  }

  it('lets the handler open its dialog after the user picked a file', async () => {
    mockClient();
    render(<EmailComposer initialData={DRAFT} />);
    expect(actedRecently('cloud')).toBe(false);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(['x'], 'big.bin')] } });
    });
    await settle();
    expect(seen.acted).toEqual([true]);
  });

  it('does not for a file handed to the composer from elsewhere', async () => {
    mockClient();
    render(<EmailComposer initialData={DRAFT} initialFiles={[new File(['x'], 'shared.bin')]} />);
    await settle();
    await settle();
    expect(seen.acted).toEqual([false]);
  });
});

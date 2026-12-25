/**
 * What the composer needs around it, for `vi.mock`:
 *
 *   vi.mock('@/stores/auth-store', async () => (await import('./helpers/composer-mocks')).authStore());
 *
 * A test passes what matters to it, the rest is one identity and no plugins. Import nothing here
 * from a store or the composer: the factory would wait for itself.
 */
import React from 'react';

/** A store hook over a plain object. Changes through setState don't render again. */
export function storeHook<T extends object>(state: T) {
  const hook = (sel?: (s: T) => unknown) => (typeof sel === 'function' ? sel(state) : state);
  hook.getState = () => state;
  hook.setState = (p: Partial<T>) => Object.assign(state, p);
  hook.subscribe = () => () => {};
  return hook;
}

/** Keeps getters in `own`, which a spread would read once. */
const withOwn = (defaults: object, own: object) => storeHook(Object.defineProperties(defaults, Object.getOwnPropertyDescriptors(own)));

export const authStore = (own: object = {}) => ({
  useAuthStore: withOwn({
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
  }, own),
});

export const identityStore = (own: object = {}) => ({
  useIdentityStore: withOwn({
    identities: [{ id: 'id-me', email: 'me@example.com', name: 'Me' }],
    defaultIdentityId: 'id-me',
  }, own),
  notifyIdentitySelected: () => {},
});

export const accountStore = (own: object = {}) => ({
  useAccountStore: withOwn({ accounts: [], getAccountById: () => undefined }, own),
});

export const emailStore = (own: object = {}) => ({
  useEmailStore: withOwn({ draftSaveEnabled: false, sendRawEmail: async () => ({ sent: true }) }, own),
});

export const settingsStore = (own: object = {}) => ({
  useSettingsStore: withOwn({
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
  }, own),
});

export const contactStore = (own: object = {}) => ({
  useContactStore: withOwn({ contacts: [], getAutocomplete: async () => [], addToTrustedSendersBook: async () => {} }, own),
});

export const templateStore = () => ({
  useTemplateStore: withOwn({ templates: [], addTemplate: async () => {} }, {}),
});

/** The plugin hooks without a plugin. `emailHooks` and `identityHooks` replace single hooks. */
export function pluginHooks({ emailHooks, identityHooks, ...exports }: { emailHooks?: object; identityHooks?: object; [name: string]: unknown } = {}) {
  const pass = async (value: unknown) => value;
  return {
    identityHooks: {
      onSignatureRender: { size: 0, transform: pass },
      onIdentitySelect: { size: 0, emit: async () => {} },
      onSelectReplyIdentity: { size: 0 },
      ...identityHooks,
    },
    templateHooks: {
      onTemplateRender: { size: 0, transform: pass },
      onTemplateApply: { size: 0, emit: async () => {} },
      onTemplateCreate: { size: 0, emit: async () => {} },
    },
    emailHooks: {
      onComposerOpen: { call: async () => [] },
      onRecipientChange: { call: async () => [] },
      getRecipientSuggestions: { call: async () => [] },
      onRecipientChipsChange: { transform: pass },
      onDraftChange: { emit: () => {} },
      onBeforeDraftAutoSave: { transform: pass },
      onBeforeEmailSend: { intercept: async () => true, interceptOutcome: async () => 'allowed', interceptOutcomeTogether: async () => 'allowed' },
      onComposeSend: { takeOver: async () => 'default' },
      onTransformOutgoingEmail: { transform: pass },
      ...emailHooks,
    },
    contactHooks: {
      search: { call: async () => [] },
      onProvideRecipientSuggestions: { transform: pass },
    },
    ...exports,
  };
}

/** Only one login, for '@/hooks/use-pro-multi-account-identities'. */
export const oneLogin = () => ({
  useProMultiAccountIdentities: () => ({ enabled: false, groups: [], allIdentities: [] }),
  stripCrossAccountIdentityPrefix: (id: string) => ({ localAccountId: null, rawId: id }),
});

/** '@/lib/email-sanitization' that cleans nothing. */
export const noSanitizing = () => ({
  sanitizeSignatureHtml: (v: string) => v,
  sanitizeSignatureHtmlForDisplay: (v: string) => v,
  sanitizeEmailHtml: (v: string) => v,
  sanitizePluginBodyHtml: (v: string) => v,
});

/** '@/components/email/quoted-html' for a message without a quote. */
export const noQuotedHtml = () => ({ buildQuotedHtmlBlock: () => '', serializeEditorContent: () => '' });

/** '@/lib/html-escape' that leaves the text as it is. */
export const noEscaping = (real: object) => ({ ...real, escapeHtml: (v: string) => v });

/** '@/lib/signature-utils' that adds no signature to a plain text. */
export const noTextSignature = (real: object) => ({
  ...real,
  appendPlainTextSignature: (body: string) => body,
  getPlainTextSignature: () => '',
});

/** The same, and it finds none in a text either. */
export const noSignatureInText = (real: object) => ({
  ...noTextSignature(real),
  plainTextBodyHasSignature: () => false,
  plainTextBodyWithoutSignature: (body: string) => body,
});

/**
 * A stand-in for the TipTap editor: it hands the composer an editor object whose content is
 * whatever the composer last rendered into it, the way the real editor reports itself ready
 * from an effect after mounting. `shown.html` is that content.
 */
export const editorShowing = (shown: { html: string }) => ({
  RichTextEditor: ({ content, onChange, onEditorReady }: {
    content: string;
    onChange: (html: string) => void;
    onEditorReady?: (editor: unknown) => void;
  }) => {
    shown.html = content;
    const onChangeRef = React.useRef(onChange);
    onChangeRef.current = onChange;
    React.useEffect(() => {
      onEditorReady?.({
        isDestroyed: false,
        commands: {
          focus: () => {},
          setContent: (html: string) => {
            shown.html = html;
            onChangeRef.current(html);
          },
        },
      });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return React.createElement('div', { 'data-testid': 'rich-text-editor', 'data-html': content });
  },
});

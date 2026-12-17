import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';

// One layout in every composer: Send at the bottom end, Discard as a bin left
// of it, the formatting toolbar showing. A pop-out or quick compose window is
// narrower than a tablet, and used to get the phone's layout: Send in the
// header, Discard where Send was, the toolbar behind a button.

vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: ({ toolbarPlacement }: { toolbarPlacement?: string }) =>
    React.createElement('div', { 'data-testid': 'rich-text-editor', 'data-toolbar': toolbarPlacement ?? 'top' }),
}));

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/ui/avatar', () => ({ Avatar: () => null }));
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

vi.mock('@/stores/toast-store', () => ({
  toast: { info: () => {}, error: () => {}, success: () => {}, warning: () => {} },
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

const DATA = {
  to: 'bob@example.com',
  cc: '',
  bcc: '',
  subject: 'Lunch',
  body: '<p>Hello there</p>',
  showCc: false,
  showBcc: false,
  selectedIdentityId: 'id-me',
  subAddressTag: '',
  mode: 'compose' as const,
  draftId: null,
};

const bar = () => document.querySelector<HTMLElement>('[data-composer-bar]')!;
const header = () => document.querySelector<HTMLElement>('[data-composer-header]')!;
const follows = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('a composer in a window of its own', () => {
  it('has one Send, in the title row before Close, with Discard as a bin before it', () => {
    render(<EmailComposer initialData={DATA} ownWindow={{}} />);
    const sends = screen.getAllByTestId('composer-send');
    expect(sends).toHaveLength(1);
    expect(header()).toContainElement(sends[0]);
    expect(sends[0].className).not.toMatch(/(^|\s)hidden(\s|$)/);
    expect(follows(sends[0], screen.getByTestId('composer-close'))).toBe(true);

    const discard = screen.getByTestId('composer-discard');
    expect(discard.querySelector('svg')).not.toBeNull();
    expect(header()).toContainElement(discard);
    expect(follows(discard, sends[0])).toBe(true);
    expect(document.querySelector('[data-composer-footer]')).toBeNull();
  });

  it('has the tools under Subject, before the text, and the toolbar behind Formatting', () => {
    render(<EmailComposer initialData={DATA} ownWindow={{}} />);
    expect(follows(screen.getByTestId('composer-subject'), bar())).toBe(true);
    expect(follows(bar(), screen.getByTestId('rich-text-editor'))).toBe(true);
    expect(within(bar()).getByRole('button', { name: /^attach/ })).toBeInTheDocument();
    expect(screen.getByTestId('rich-text-editor')).toHaveAttribute('data-toolbar', 'hidden');
    expect(within(bar()).getByRole('button', { name: 'formatting' })).toBeInTheDocument();
  });

  it('keeps the close button where the main window has it', () => {
    render(<EmailComposer initialData={DATA} ownWindow={{}} />);
    expect(screen.getByTestId('composer-close').className).not.toContain('order-first');
  });
});

describe('full screen', () => {
  it('puts the composer over the whole window, and the same button puts it back', () => {
    render(<EmailComposer initialData={DATA} />);
    const root = screen.getByTestId('email-composer');
    expect(root).not.toHaveAttribute('data-maximized');

    fireEvent.click(screen.getByRole('button', { name: 'maximize' }));
    expect(root).toHaveAttribute('data-maximized');
    expect(root.className).toMatch(/(^|\s)fixed(\s|$)/);
    expect(root.className).toContain('inset-0');
    // The folder sidebar sits at z-50 (compose-p2-5): at 40 it covered the composer's left part.
    expect(root.className).toMatch(/(^|\s)z-50(\s|$)/);
    // compose-p3-16: no empty band for the desktop app's controls above the
    // header; the header is the window's top row (lib/window-controls-overlay.ts).
    expect(root.className).not.toContain('pt-[var(--titlebar-row-height)]');
    expect(root.className).toContain('top-[var(--titlebar-inset)]');

    fireEvent.click(screen.getByRole('button', { name: 'restore' }));
    expect(root).not.toHaveAttribute('data-maximized');
    expect(root.className).not.toMatch(/(^|\s)fixed(\s|$)/);
  });

  it('goes back with Escape, without closing the composer', () => {
    const onClose = vi.fn();
    render(<EmailComposer initialData={DATA} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'maximize' }));
    const root = screen.getByTestId('email-composer');

    fireEvent.keyDown(screen.getByRole('button', { name: 'restore' }), { key: 'Escape' });

    expect(root).not.toHaveAttribute('data-maximized');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('is not offered in a window of its own, which is all composer already', () => {
    render(<EmailComposer initialData={DATA} ownWindow={{}} />);
    expect(screen.queryByRole('button', { name: 'maximize' })).toBeNull();
  });
});

describe('a composer in the main window', () => {
  it('has one Send, in the title row, at every width, and the toolbar folded', () => {
    render(<EmailComposer initialData={DATA} />);
    const sends = screen.getAllByTestId('composer-send');
    expect(sends).toHaveLength(1);
    expect(header()).toContainElement(sends[0]);
    expect(sends[0].className).not.toContain('md:hidden');
    expect(screen.getByTestId('rich-text-editor')).toHaveAttribute('data-toolbar', 'hidden');
    expect(screen.getByRole('button', { name: 'formatting' })).toBeInTheDocument();
  });

  it('shows Discard as a bin too, with its name for screen readers', () => {
    render(<EmailComposer initialData={DATA} />);
    const discard = screen.getByTestId('composer-discard');
    expect(discard).toHaveAccessibleName('discard');
    expect(discard.querySelector('svg')).not.toBeNull();
    expect(within(discard).getByText('discard').className).toContain('sr-only');
  });
});

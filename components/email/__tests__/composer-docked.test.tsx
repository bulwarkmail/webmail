import { render, screen, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';
import { useSettingsStore } from '@/stores/settings-store';
import { useThemeStore } from '@/stores/theme-store';

// mail-p2-2: a reply docked under its message starts compact: no Subject
// line, no From line when there's only one address to send from, and the
// formatting bar folded behind its button. Full screen shows them again.
// inline-reply: no title row either. The kind of reply is a small menu at
// the start of the To row, and the window buttons and Close end that row.

// ─── Heavy component mocks (mirrors composer-mobile-formatting.test.tsx) ──────

const toastError = vi.hoisted(() => vi.fn());

// Shows whether the composer asked for the toolbar to be folded away.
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
    draftSaveEnabled: false,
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
    isSenderTrusted: () => false,
    trustedSendersAddressBook: null,
    updateSetting: (...args: unknown[]) => updateSetting(...args),
  };
  const hook = (sel?: (s: typeof state) => unknown) =>
    typeof sel === 'function' ? sel(state) : state;
  hook.getState = () => state;
  hook.setState = (p: Partial<typeof state>) => Object.assign(state, p);
  return { useSettingsStore: hook };
});

// The theme the light-page test switches; the real store tells plugins (mocked here).
vi.mock('@/stores/theme-store', () => {
  const state = { resolvedTheme: 'light' as 'light' | 'dark' };
  const hook = (sel?: (s: typeof state) => unknown) =>
    typeof sel === 'function' ? sel(state) : state;
  hook.getState = () => state;
  hook.setState = (p: Partial<typeof state>) => Object.assign(state, p);
  return { useThemeStore: hook };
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
  toast: { info: () => {}, error: toastError, success: () => {} },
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
vi.mock('@/lib/html-escape', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/html-escape')>()),
  escapeHtml: (v: string) => v,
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

const DATA = {
  to: 'bob@example.com',
  cc: '',
  bcc: '',
  subject: 'Re: Lunch',
  body: '<p>Hello there</p>',
  showCc: false,
  showBcc: false,
  selectedIdentityId: 'id-me',
  subAddressTag: '',
  mode: 'reply' as const,
  draftId: null,
};

const hidden = (el: Element | null) => !!el && el.className.split(/\s+/).includes('hidden');

describe('a reply docked under its message', () => {
  beforeEach(() => {
    toastError.mockClear();
    updateSetting.mockClear();
  });

  it('starts compact, with the formatting bar behind its button', () => {
    const { container } = render(<EmailComposer initialData={DATA} docked />);
    expect(hidden(container.querySelector('[data-composer-subject]'))).toBe(true);
    expect(hidden(container.querySelector('[data-composer-from]'))).toBe(true);
    const editor = screen.getByTestId('rich-text-editor');
    expect(editor).toHaveAttribute('data-toolbar', 'hidden');
    fireEvent.click(container.querySelector('[data-formatting-toggle]')!);
    expect(editor).toHaveAttribute('data-toolbar', 'top');
    fireEvent.click(container.querySelector('[data-formatting-toggle]')!);
  });

  it('shows the fields in full screen, the toolbar still behind its button', () => {
    const { container } = render(<EmailComposer initialData={DATA} docked />);
    fireEvent.click(screen.getByRole('button', { name: 'maximize' }));
    expect(hidden(container.querySelector('[data-composer-subject]'))).toBe(false);
    expect(screen.getByTestId('rich-text-editor')).toHaveAttribute('data-toolbar', 'hidden');
  });

  it('has its tools and Send in one row under To, with no title row to hold Send', () => {
    const { container } = render(<EmailComposer initialData={DATA} docked />);
    const bar = container.querySelector<HTMLElement>('[data-composer-bar]')!;
    expect(screen.getAllByTestId('composer-send')).toHaveLength(1);
    expect(bar).toContainElement(screen.getByTestId('composer-send'));
    expect(bar).toContainElement(screen.getByTestId('composer-discard'));
    // Under the fields, before the text.
    expect(screen.getByTestId('composer-to').compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bar.compareDocumentPosition(screen.getByTestId('rich-text-editor')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector('[data-composer-footer]')).toBeNull();
  });

  it('has no title row: the kind of reply, the window buttons and Close are in the To row', () => {
    const { container } = render(<EmailComposer initialData={DATA} docked />);
    expect(container.querySelector('[data-composer-header]')).toBeNull();
    const toRow = screen.getByTestId('composer-to');
    expect(within(toRow).getByTestId('composer-close')).toBeInTheDocument();
    expect(within(toRow).getByRole('button', { name: 'maximize' })).toBeInTheDocument();
    expect(within(toRow).getByTestId('composer-save-status')).toBeInTheDocument();
    // Full screen brings the title row back, and the To row is only To again.
    fireEvent.click(within(toRow).getByRole('button', { name: 'maximize' }));
    expect(container.querySelector('[data-composer-header]')).not.toBeNull();
    expect(within(screen.getByTestId('composer-to')).queryByTestId('composer-close')).toBeNull();
  });

  const ORIGINAL = {
    from: [{ email: 'bob@example.com', name: 'Bob' }],
    to: [{ email: 'me@example.com', name: 'Me' }],
    cc: [{ email: 'alice@example.com', name: 'Alice' }],
    subject: 'Lunch',
    body: 'Friday?',
    receivedAt: '2026-11-05T10:00:00Z',
  };
  const chips = () => [...document.querySelectorAll('[data-recipient-chip]')].map((el) => el.textContent ?? '');

  it('switches Reply all to Reply and back in place, keeping the text', () => {
    const onSwitchToForward = vi.fn();
    render(<EmailComposer mode="replyAll" replyTo={ORIGINAL} docked onSwitchToForward={onSwitchToForward} />);
    expect(chips().some((c) => c.includes('Alice'))).toBe(true);
    const menu = screen.getByTestId('composer-reply-type');
    expect(menu).toHaveAttribute('aria-label', 'reply_type');
    expect(menu).toHaveAttribute('data-reply-type', 'replyAll');

    fireEvent.click(menu);
    fireEvent.click(screen.getByTestId('composer-reply-type-reply'));
    expect(screen.getByTestId('composer-reply-type')).toHaveAttribute('data-reply-type', 'reply');
    expect(chips().some((c) => c.includes('Alice'))).toBe(false);
    expect(chips().some((c) => c.includes('Bob'))).toBe(true);

    fireEvent.click(screen.getByTestId('composer-reply-type'));
    fireEvent.click(screen.getByTestId('composer-reply-type-replyAll'));
    expect(chips().some((c) => c.includes('Alice'))).toBe(true);
    expect(chips().filter((c) => c.includes('Bob'))).toHaveLength(1);

    // Forward is the host's: it opens a forward of the same message.
    fireEvent.click(screen.getByTestId('composer-reply-type'));
    fireEvent.click(screen.getByTestId('composer-reply-type-forward'));
    expect(onSwitchToForward).toHaveBeenCalledTimes(1);
  });

  it('keeps From folded behind a button when there are several addresses to send from', async () => {
    const { useIdentityStore } = await import('@/stores/identity-store');
    const before = useIdentityStore.getState().identities;
    useIdentityStore.setState({ identities: [...before, { id: 'id-work', email: 'me@work.example', name: 'Me at work' }] } as never);
    try {
      const { container } = render(<EmailComposer initialData={DATA} docked />);
      const from = container.querySelector('[data-composer-from]');
      expect(hidden(from)).toBe(true);
      const button = screen.getByTestId('composer-dock-from');
      expect(button).toHaveAttribute('aria-pressed', 'false');
      fireEvent.click(button);
      expect(hidden(container.querySelector('[data-composer-from]'))).toBe(false);
    } finally {
      useIdentityStore.setState({ identities: before } as never);
    }
  });

  // The text, the signature and the quote are one page, where the focus shows
  // (app/accessibility.css), not a box round the typing part alone.
  it('keeps the editor and the signature in one writing area', () => {
    const { container } = render(<EmailComposer initialData={DATA} docked />);
    const page = container.querySelector('[data-composer-writing]');
    expect(page).not.toBeNull();
    expect(page!.contains(screen.getByTestId('rich-text-editor'))).toBe(true);
  });

  // #1521: "Always show emails in light mode" makes the writing area a light
  // page in a dark theme (app/globals.css), and only then.
  it.each([
    [true, 'dark', true],
    [false, 'dark', false],
    [true, 'light', false],
  ] as const)('light mode setting %s in a %s theme: light writing area %s', (always, theme, light) => {
    const before = useThemeStore.getState().resolvedTheme;
    useSettingsStore.setState({ emailAlwaysLightMode: always } as never);
    useThemeStore.setState({ resolvedTheme: theme });
    try {
      const { container } = render(<EmailComposer initialData={DATA} docked />);
      expect(container.querySelector('[data-composer-writing]')!.hasAttribute('data-light-paper')).toBe(light);
    } finally {
      useSettingsStore.setState({ emailAlwaysLightMode: false } as never);
      useThemeStore.setState({ resolvedTheme: before });
    }
  });

  // Beside chips the empty input wanted 120px and wrapped onto a line of its
  // own: the To row was a line taller than its addresses, on a phone under a
  // single chip. It takes no room until focused, then room for the caret,
  // and typed text the width it needs.
  const classes = (el: Element) => el.className.split(/\s+/);
  it.each([['docked', true], ['full', false]] as const)('lets the %s To input fit beside its chips', (_name, docked) => {
    render(<EmailComposer initialData={DATA} docked={docked} />);
    const input = screen.getByRole('combobox', { name: 'to:' }) as HTMLInputElement;
    expect(classes(input)).not.toContain('min-w-[120px]');
    expect(classes(input)).toEqual(expect.arrayContaining(['min-w-0', 'focus:min-w-4']));
    fireEvent.change(input, { target: { value: 'carol@exa' } });
    expect(classes(input)).toContain('min-w-4');
    expect(input.style.minWidth).toBe('min(10ch, 100%)');
  });

  it('keeps room for the placeholder in a To field without chips', () => {
    render(<EmailComposer initialData={{ ...DATA, to: '' }} />);
    const input = screen.getByRole('combobox', { name: 'to:' });
    expect(classes(input)).toContain('min-w-[120px]');
    expect((input as HTMLInputElement).style.minWidth).toBe('');
  });

  // #1758: on a wide screen the To field stops at a readable width, so
  // Contacts, Cc and Bcc come right after it instead of at the far edge.
  const capped = (el: Element | null) => !!el && el.className.split(/\s+/).includes('max-w-[40rem]');
  const toField = () => screen.getByRole('combobox', { name: 'to:' }).closest('[data-recipient-field]')!.parentElement;

  it('keeps Cc and Bcc next to the To field in the full composer', () => {
    render(<EmailComposer initialData={DATA} />);
    expect(capped(toField())).toBe(true);
    const row = screen.getByTestId('composer-to');
    const cc = within(row).getByRole('button', { name: 'Cc' });
    expect(toField()!.compareDocumentPosition(cc) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // A click in the space after the buttons still goes to the address input.
    fireEvent.click(row);
    expect(screen.getByRole('combobox', { name: 'to:' })).toHaveFocus();
  });

  it('leaves the docked To row as it was', () => {
    render(<EmailComposer initialData={DATA} docked />);
    expect(capped(toField())).toBe(false);
  });

  it('keeps every line when not docked', () => {
    const { container } = render(<EmailComposer initialData={DATA} />);
    expect(hidden(container.querySelector('[data-composer-subject]'))).toBe(false);
    expect(hidden(container.querySelector('[data-composer-from]'))).toBe(false);
  });
});

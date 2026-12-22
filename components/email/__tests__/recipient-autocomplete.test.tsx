import { render, screen, act, waitFor } from '@testing-library/react';
import { fireEvent } from '@testing-library/dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';

// ─── Heavy component mocks (mirrors recipient-chip-drag.test.tsx) ──────────────

vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: ({ onChange }: { onChange?: (html: string) => void }) => (
    // .ProseMirror and tabIndex so focusing the body can be checked.
    React.createElement('div', { 'data-testid': 'rich-text-editor', className: 'ProseMirror', tabIndex: 0, onClick: () => onChange?.('') })
  ),
}));

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/ui/avatar', () => ({ Avatar: () => null }));
vi.mock('@/components/identity/sub-address-helper', () => ({ SubAddressHelper: () => null }));
vi.mock('@/components/templates/template-picker', () => ({ TemplatePicker: () => null }));
vi.mock('@/components/templates/template-form', () => ({ TemplateForm: () => null }));
vi.mock('@/components/files/file-preview-modal', () => ({ FilePreviewModal: () => null }));
vi.mock('@/hooks/use-focus-trap', () => ({
  useFocusTrap: () => ({ ref: { current: null } }),
}));
vi.mock('@/hooks/use-pro-multi-account-identities', () => ({
  useProMultiAccountIdentities: () => ({ enabled: false, groups: [], allIdentities: [] }),
  stripCrossAccountIdentityPrefix: (id: string) => ({ localAccountId: null, rawId: id }),
}));

const { SUGGESTIONS } = vi.hoisted(() => ({
  SUGGESTIONS: [
    { name: 'User B', email: 'userb@example.org' },
    { name: 'User C', email: 'userc@example.org' },
  ],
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
  const state = { identities: [], defaultIdentityId: null };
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
    sendDelaySeconds: 0,
    signaturePosition: 'above_quote',
    signatureSeparatorEnabled: false,
    requestReadReceiptDefault: false,
    addTrustedSender: () => {},
    trustedSendersAddressBook: null,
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
    getAutocomplete: (q: string) => SUGGESTIONS.filter((s) => `${s.name} ${s.email}`.toLowerCase().includes(q.toLowerCase())),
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
    onSend: { call: async () => [] },
    beforeSend: { call: async () => [] },
    onRecipientChipsChange: { transform: async (chips: unknown) => chips },
  },
  contactHooks: {
    search: { call: async () => [] },
    onProvideRecipientSuggestions: { transform: async (list: unknown) => list },
  },
}));

vi.mock('@/lib/email-sanitization', () => ({
  sanitizeSignatureHtml: (v: string) => v,
  sanitizeEmailHtml: (v: string) => v,
}));

vi.mock('@/lib/reply-identity', () => ({
  pickAutoFrom: () => ({ kind: 'default' }),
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
vi.mock('@/lib/debug', () => ({ debug: () => {} }));
vi.mock('@/components/email/quoted-html', () => ({
  buildQuotedHtmlBlock: () => '',
  serializeEditorContent: () => '',
}));
vi.mock('@/lib/template-utils', () => ({ substitutePlaceholders: (s: string) => s }));

// ─── Shared test data ─────────────────────────────────────────────────────────

const EMPTY_DATA = {
  to: '',
  cc: '',
  bcc: '',
  subject: '',
  body: '',
  showCc: true,
  showBcc: true,
  selectedIdentityId: null,
  subAddressTag: '',
  mode: 'compose' as const,
  draftId: null,
};

/** next-intl is mocked to return the key, so the To placeholder is "to_placeholder". */
const toInput = () => screen.getByPlaceholderText('to_placeholder') as HTMLInputElement;

const type = (input: HTMLInputElement, text: string) =>
  fireEvent.change(input, { target: { value: text } });

/** Lets the 200 ms autocomplete debounce and its async merge run. */
const settle = () => act(() => vi.advanceTimersByTimeAsync(300));

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('recipient autocomplete', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('is a search field, which Bitwarden never offers to fill', () => {
    // data-bwignore only works when the user opted in to it in Bitwarden.
    render(<EmailComposer initialData={EMPTY_DATA} />);
    expect(toInput()).toHaveAttribute('type', 'search');
  });

  it('does not reopen the suggestions after a typed address was committed', async () => {
    render(<EmailComposer initialData={EMPTY_DATA} />);
    const input = toInput();
    type(input, 'userb@example.org');
    // Enter before the debounced lookup has run.
    fireEvent.keyDown(input, { key: 'Enter' });
    await settle();

    expect(screen.getByText('userb@example.org')).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('highlights the top suggestion and adds it on Enter instead of the typed text', async () => {
    render(<EmailComposer initialData={EMPTY_DATA} />);
    const input = toInput();
    type(input, 'user');
    await settle();
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(input, { key: 'Enter' });

    expect(screen.getByTitle('User B <userb@example.org>')).toBeInTheDocument();
    expect(screen.queryByText('user')).not.toBeInTheDocument();
  });

  it('adds the top suggestion on Tab', async () => {
    render(<EmailComposer initialData={EMPTY_DATA} />);
    const input = toInput();
    type(input, 'userc');
    await settle();

    fireEvent.keyDown(input, { key: 'Tab' });

    expect(screen.getByTitle('User C <userc@example.org>')).toBeInTheDocument();
  });

  it('keeps a complete typed address that no suggestion matches exactly', async () => {
    render(<EmailComposer initialData={EMPTY_DATA} />);
    const input = toInput();
    type(input, 'userb@example.or');
    await settle();
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    fireEvent.keyDown(input, { key: 'Enter' });

    expect(screen.getByText('userb@example.or')).toBeInTheDocument();
    expect(screen.queryByTitle('User B <userb@example.org>')).not.toBeInTheDocument();
  });

  it('starts the arrow keys from the highlighted suggestion', async () => {
    render(<EmailComposer initialData={EMPTY_DATA} />);
    const input = toInput();
    type(input, 'user');
    await settle();

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(screen.getByTitle('User C <userc@example.org>')).toBeInTheDocument();
  });
});

describe('Tab out of the recipient fields (#1801)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  const body = () => screen.getByTestId('rich-text-editor');
  const subjectInput = () => screen.getByLabelText('subject_label') as HTMLInputElement;
  const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));

  it('goes to the subject while it is empty', () => {
    render(<EmailComposer initialData={EMPTY_DATA} />);
    toInput().focus();
    fireEvent.keyDown(toInput(), { key: 'Tab' });
    expect(document.activeElement).toBe(subjectInput());
  });

  it('goes to the body when the subject is already filled', () => {
    render(<EmailComposer initialData={{ ...EMPTY_DATA, subject: 'Re: Plans' }} />);
    toInput().focus();
    fireEvent.keyDown(toInput(), { key: 'Tab' });
    expect(document.activeElement).toBe(body());
  });

  it('goes to the body once a subject was typed', () => {
    render(<EmailComposer initialData={EMPTY_DATA} />);
    type(subjectInput(), 'Plans');
    toInput().focus();
    fireEvent.keyDown(toInput(), { key: 'Tab' });
    expect(document.activeElement).toBe(body());
  });

  it('goes from Cc to an open Bcc, and from Bcc to the body', () => {
    render(<EmailComposer initialData={{ ...EMPTY_DATA, subject: 'Re: Plans' }} />);
    const cc = screen.getByPlaceholderText('cc_placeholder') as HTMLInputElement;
    const bcc = screen.getByPlaceholderText('bcc_placeholder') as HTMLInputElement;
    cc.focus();
    fireEvent.keyDown(cc, { key: 'Tab' });
    expect(document.activeElement).toBe(bcc);
    fireEvent.keyDown(bcc, { key: 'Tab' });
    expect(document.activeElement).toBe(body());
  });

  it('goes from Cc to the body when Bcc is closed', () => {
    render(<EmailComposer initialData={{ ...EMPTY_DATA, subject: 'Re: Plans', showBcc: false }} />);
    const cc = screen.getByPlaceholderText('cc_placeholder') as HTMLInputElement;
    cc.focus();
    fireEvent.keyDown(cc, { key: 'Tab' });
    expect(document.activeElement).toBe(body());
  });

  it('adds a typed address on Tab and then goes to the body', async () => {
    render(<EmailComposer initialData={{ ...EMPTY_DATA, subject: 'Re: Plans' }} />);
    toInput().focus();
    type(toInput(), 'someone@example.org');
    fireEvent.keyDown(toInput(), { key: 'Tab' });
    await flush();
    expect(screen.getByText('someone@example.org')).toBeInTheDocument();
    expect(document.activeElement).toBe(body());
  });

  /** Types a search and waits for the debounced lookup to highlight a row. */
  const search = async (input: HTMLInputElement, text: string) => {
    input.focus();
    type(input, text);
    await waitFor(() => expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true'));
  };

  it('stays in To after Tab takes a suggestion, then goes to the subject', async () => {
    render(<EmailComposer initialData={EMPTY_DATA} />);
    const to = toInput();
    await search(to, 'userc');
    const event = fireEvent.keyDown(to, { key: 'Tab' });
    await flush();
    expect(event).toBe(false); // the browser does not move the focus either
    expect(screen.getByTitle('User C <userc@example.org>')).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(to);

    fireEvent.keyDown(to, { key: 'Tab' });
    await flush();
    expect(document.activeElement).toBe(subjectInput());
  });

  it('stays in To after Tab takes a suggestion with a filled subject, then goes to the body', async () => {
    render(<EmailComposer initialData={{ ...EMPTY_DATA, subject: 'Re: Plans' }} />);
    const to = toInput();
    await search(to, 'userc');
    fireEvent.keyDown(to, { key: 'Tab' });
    await flush();
    expect(screen.getByTitle('User C <userc@example.org>')).toBeInTheDocument();
    expect(document.activeElement).toBe(to);

    fireEvent.keyDown(to, { key: 'Tab' });
    await flush();
    expect(document.activeElement).toBe(body());
  });

  it('stays in Cc after Tab takes a suggestion, then goes to Bcc', async () => {
    render(<EmailComposer initialData={{ ...EMPTY_DATA, subject: 'Re: Plans' }} />);
    const cc = screen.getByPlaceholderText('cc_placeholder') as HTMLInputElement;
    const bcc = screen.getByPlaceholderText('bcc_placeholder') as HTMLInputElement;
    await search(cc, 'userc');
    fireEvent.keyDown(cc, { key: 'Tab' });
    await flush();
    expect(screen.getByTitle('User C <userc@example.org>')).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(cc);

    fireEvent.keyDown(cc, { key: 'Tab' });
    await flush();
    expect(document.activeElement).toBe(bcc);
  });

  it('stays in Bcc after Tab takes a suggestion', async () => {
    render(<EmailComposer initialData={{ ...EMPTY_DATA, subject: 'Re: Plans' }} />);
    const bcc = screen.getByPlaceholderText('bcc_placeholder') as HTMLInputElement;
    await search(bcc, 'userc');
    fireEvent.keyDown(bcc, { key: 'Tab' });
    await flush();
    expect(screen.getByTitle('User C <userc@example.org>')).toBeInTheDocument();
    expect(document.activeElement).toBe(bcc);
  });

  it('leaves Shift+Tab to the browser after adding a typed address', async () => {
    render(<EmailComposer initialData={{ ...EMPTY_DATA, subject: 'Re: Plans' }} />);
    toInput().focus();
    type(toInput(), 'someone@example.org');
    const event = fireEvent.keyDown(toInput(), { key: 'Tab', shiftKey: true });
    await flush();
    expect(event).toBe(true); // default not prevented
    expect(screen.getByText('someone@example.org')).toBeInTheDocument();
    expect(document.activeElement).not.toBe(body());
    expect(document.activeElement).not.toBe(subjectInput());
  });
});

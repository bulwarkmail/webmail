import { act, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';
import { MvComposeWindow } from '../mv-compose-window';
import { useAuthStore } from '@/stores/auth-store';
import { checkActions, resetActions, setActionDispatcher, setPluginActions } from '@/lib/plugin-sandbox/actions';
import { clearOffers, lastSlotProps, offerSlots, slotProps } from '@/components/plugins/__tests__/fake-plugin-offer';
import { useSettingsStore } from '@/stores/settings-store';
import { SLOT_CATALOG } from '@/lib/plugin-slot-catalog';
import { requestPanel, resetPanelRequests } from '@/lib/plugin-sandbox/panel-requests';
import { registerShortcuts } from '@/lib/plugin-sandbox/shortcuts';
import { FRAME_ESCAPE_EVENT } from '@/lib/plugin-sandbox/frame-escape';
import { useUIStore } from '@/stores/ui-store';

// Plugin surfaces of the composer: frames above and below the message text
// (fed the draft, at most every 2 seconds), and entries in the Send and
// Attach menus.

const editorProps = vi.hoisted(() => ({ current: null as null | { extraActions?: { key: string; label: string; onClick: () => void }[] } }));
vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: (props: { extraActions?: { key: string; label: string; onClick: () => void }[] }) => {
    editorProps.current = props;
    return React.createElement('div', { 'data-testid': 'rich-text-editor' });
  },
}));
vi.mock('@/components/plugins/plugin-iframe-slot', async () => ({
  PluginIframeSlot: (await import('@/components/plugins/__tests__/fake-plugin-offer')).FakeIframeSlot,
}));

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
    onBeforeAttachmentUpload: { intercept: async () => true },
  },
  contactHooks: {
    search: { call: async () => [] },
    onProvideRecipientSuggestions: { transform: async (initial: unknown) => initial },
  },
  // The layout's own hooks, which fire when a test turns the screen into a phone or tablet.
  uiHooks: new Proxy({}, { get: () => ({ size: 0, emit: async () => {} }) }),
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

const DRAFT = {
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

const follows = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

/** Lays out a surface's folding group `room` px wide with 32 px buttons; the rest of the page has no size. */
function foldRoom(surface: string, room: number) {
  const spies = [
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('data-plugin-actions') === surface ? room : 0;
    }),
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-plugin-action-key') ? 32 : 0;
    }),
  ];
  return () => spies.forEach((spy) => spy.mockRestore());
}
const shown = (el: HTMLElement) => el.style.display !== 'none';
const draftOf = (el: HTMLElement) => slotProps(el).draft as { subject: string; to: string[]; htmlBody: string; identityId: string };

const dispatch = vi.fn().mockResolvedValue(undefined);

beforeEach(() => {
  resetActions();
  dispatch.mockClear();
  setActionDispatcher(dispatch);
  useAuthStore.setState({ client: null });
});

afterEach(() => {
  clearOffers();
  setActionDispatcher(null);
  resetPanelRequests();
  vi.useRealTimers();
});

describe('composer-above-body and composer-below-body', () => {
  it('put the frames around the message text with the draft', () => {
    offerSlots('p1', ['composer-above-body', 'composer-below-body']);
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);

    const above = screen.getByTestId('slot-composer-above-body');
    const below = screen.getByTestId('slot-composer-below-body');
    const editor = screen.getByTestId('rich-text-editor');
    expect(follows(screen.getByTestId('composer-subject'), above)).toBe(true);
    expect(follows(above, editor)).toBe(true);
    expect(follows(editor, below)).toBe(true);
    expect(draftOf(above)).toMatchObject({ subject: 'Lunch', to: ['bob@example.com'], htmlBody: '<p>Hello there</p>', identityId: 'id-me' });
    expect(draftOf(below).subject).toBe('Lunch');
  });

  it('send a changed draft only after 2 seconds without changes', () => {
    offerSlots('p1', ['composer-above-body']);
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    vi.useFakeTimers();

    fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: 'Lunch?' } });
    act(() => { vi.advanceTimersByTime(1000); });
    fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: 'Lunch at 12?' } });
    act(() => { vi.advanceTimersByTime(1900); });
    expect(draftOf(screen.getByTestId('slot-composer-above-body')).subject).toBe('Lunch');

    act(() => { vi.advanceTimersByTime(200); });
    expect(draftOf(screen.getByTestId('slot-composer-above-body')).subject).toBe('Lunch at 12?');
  });

  it('let a plugin read the selection and write over it', () => {
    useSettingsStore.setState({ plainTextMode: true });
    try {
      offerSlots('p1', ['composer-above-body']);
      const { container } = render(<EmailComposer initialData={{ ...DRAFT, body: 'Hello there' }} onClose={vi.fn()} />);
      const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
      const props = lastSlotProps('composer-above-body') as { insertText: (t: string) => boolean; getSelectedText: () => string };

      textarea.setSelectionRange(0, 5);
      expect(props.getSelectedText()).toBe('Hello');
      act(() => { expect(props.insertText('Hi')).toBe(true); });

      expect(textarea.value).toBe('Hi there');
      expect(props.insertText('x'.repeat(100_001))).toBe(false);
    } finally {
      useSettingsStore.setState({ plainTextMode: false });
    }
  });

  it('let a cloud picker put share links into the text', () => {
    offerSlots('p1', ['composer-attachment-source']);
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);

    const props = lastSlotProps('composer-attachment-source');
    expect(typeof props.onAttach).toBe('function');
    expect(typeof props.insertText).toBe('function');
  });

  it('put the attachment source in the plugin button row, where the catalogue says it is', () => {
    offerSlots('p1', ['composer-attachment-source']);
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);

    const frame = screen.getByTestId('slot-composer-attachment-source');
    expect(frame.closest('[data-composer-plugin-row]')).not.toBeNull();
    expect(SLOT_CATALOG['composer-attachment-source'].where).toMatch(/plugin row/);
  });

  it('draw nothing without a plugin', () => {
    const { container } = render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    expect(container.querySelector('[data-plugin-slot="composer-above-body"]')).toBeNull();
    expect(container.querySelector('[data-plugin-slot="composer-below-body"]')).toBeNull();
  });
});

describe('composer-send-menu', () => {
  it('turns Send into a split button for plugin entries and sends the draft on click', async () => {
    act(() => setPluginActions('p', 'Later', 'composer-send-menu', [{ id: 'later', label: 'Send with Later' }]));
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);

    // The phone and the desktop Send button are both in the DOM.
    fireEvent.click(screen.getAllByRole('button', { name: 'more_actions' })[0]);
    expect(screen.queryByRole('menuitem', { name: /schedule_send/ })).toBeNull();
    await act(async () => { fireEvent.click(screen.getAllByRole('menuitem', { name: 'Send with Later' })[0]); });

    expect(dispatch).toHaveBeenCalledTimes(1);
    const [pluginId, surface, actionId, context] = dispatch.mock.calls[0];
    expect([pluginId, surface, actionId]).toEqual(['p', 'composer-send-menu', 'later']);
    expect((context as { draft: { subject: string } }).draft).toMatchObject({ subject: 'Lunch', to: ['bob@example.com'] });
    expect(screen.queryByRole('menuitem', { name: 'Send with Later' })).toBeNull();
  });

  it('lists the entries under Schedule send when the account has it', () => {
    useAuthStore.setState({
      client: { hasDelayedSend: () => true, getMaxDelayedSend: () => 30 * 86400, createDraft: vi.fn() } as never,
    });
    act(() => setPluginActions('p', 'Later', 'composer-send-menu', [{ id: 'later', label: 'Send with Later' }]));
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);

    fireEvent.click(screen.getAllByRole('button', { name: 'schedule_send' })[0]);
    const schedule = screen.getAllByRole('menuitem', { name: /schedule_send/ })[0];
    const plugin = screen.getAllByRole('menuitem', { name: 'Send with Later' })[0];
    expect(follows(schedule, plugin)).toBe(true);
    // It opens a dialog, and shows the key that opens it from the composer.
    expect(schedule).toHaveTextContent('Ctrl + Shift + Enter');
  });

  // compose-23: a menu with "Schedule send" as its only item.
  it('opens the schedule dialog straight from the arrow when it is the only entry', async () => {
    useAuthStore.setState({
      client: { hasDelayedSend: () => true, getMaxDelayedSend: () => 30 * 86400, createDraft: vi.fn() } as never,
    });
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);

    const arrow = screen.getAllByRole('button', { name: 'schedule_send' })[0];
    expect(arrow).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(arrow);

    expect(screen.queryByRole('menuitem', { name: /schedule_send/ })).toBeNull();
    // After the send checks, which found nothing here (compose-p2-14).
    expect(await screen.findByRole('dialog')).toHaveTextContent('schedule_send_description');
  });

  // compose-p2-14: the checks opened on top of the picked time and said
  // "Send anyway" though nothing was sent then.
  it('runs the send checks before the schedule dialog, and says "Schedule anyway"', async () => {
    useAuthStore.setState({
      client: { hasDelayedSend: () => true, getMaxDelayedSend: () => 30 * 86400, createDraft: vi.fn() } as never,
    });
    render(<EmailComposer initialData={{ ...DRAFT, subject: '' }} onClose={vi.fn()} />);

    fireEvent.click(screen.getAllByRole('button', { name: 'schedule_send' })[0]);
    const warnings = await screen.findByRole('alertdialog');
    expect(screen.queryByText('schedule_send_description')).toBeNull();
    fireEvent.click(within(warnings).getByRole('button', { name: 'schedule_anyway' }));

    expect(await screen.findByText('schedule_send_description')).toBeInTheDocument();
  });

  it('keeps a plain Send button without plugin entries or scheduled send', () => {
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'more_actions' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'schedule_send' })).toBeNull();
  });
});

describe('composer-options-menu and composer-toolbar-actions', () => {
  it('lists plugin options in Options, ticked ones as check items counted in the badge', async () => {
    act(() => setPluginActions('smime', 'S/MIME', 'composer-options-menu', [
      { id: 'sign', label: 'Sign', checked: true, description: 'With your certificate' },
      { id: 'encrypt', label: 'Encrypt', checked: false },
      { id: 'zones', label: 'Insert time in other zones' },
    ]));
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);

    const options = screen.getByTestId('composer-options-menu');
    expect(options).toHaveTextContent('1');
    fireEvent.click(options);
    const sign = screen.getByRole('menuitemcheckbox', { name: /Sign/ });
    expect(sign).toHaveAttribute('aria-checked', 'true');
    expect(sign).toHaveTextContent('With your certificate');
    expect(screen.getByRole('menuitemcheckbox', { name: 'Encrypt' })).toHaveAttribute('aria-checked', 'false');

    await act(async () => { fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Encrypt' })); });
    expect(dispatch).toHaveBeenCalledWith('smime', 'composer-options-menu', 'encrypt', { composerId: expect.any(String) });
    // A check item leaves the menu open, so several options can be set.
    expect(screen.getByRole('menuitemcheckbox', { name: /Sign/ })).toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Insert time in other zones' })); });
    expect(dispatch).toHaveBeenCalledWith('smime', 'composer-options-menu', 'zones', { composerId: expect.any(String) });
  });

  it('draws plugin buttons in the tools row like Attach, with the shortcut in the tooltip', async () => {
    act(() => setPluginActions('ai', 'Assistant', 'composer-toolbar-actions', [{ id: 'ask', label: 'Assistant', icon: 'sparkles', shortcut: 'Alt+A' }]));
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Assistant' });
    expect(button).toHaveAttribute('title', 'Assistant (Alt+A)');
    expect(button).toHaveAttribute('aria-keyshortcuts', 'Alt+A');
    expect(button.className).toContain('h-9');
    let bar: HTMLElement | null = button;
    while (bar && !bar.classList.contains('@container/composer-bar')) bar = bar.parentElement;
    expect(bar).not.toBeNull();
    // Not in the plugin frame row above the bar.
    expect(button.closest('[data-composer-plugin-row]')).toBeNull();
    await act(async () => { fireEvent.click(button); });
    expect(dispatch).toHaveBeenCalledWith('ai', 'composer-toolbar-actions', 'ask', { composerId: expect.any(String) });

    // While it is in the row, the Options menu doesn't list it again.
    fireEvent.click(screen.getByTestId('composer-options-menu'));
    expect(screen.queryByRole('menuitem', { name: 'Assistant' })).toBeNull();
  });

  it("lists the tools row's buttons that don't fit at the end of the Options menu", async () => {
    const restore = foldRoom('composer-toolbar-actions', 40);
    try {
      act(() => setPluginActions('ai', 'Assistant', 'composer-toolbar-actions', [
        { id: 'ask', label: 'Assistant', icon: 'sparkles' },
        { id: 'fix', label: 'Fix grammar', icon: 'check' },
      ]));
      render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
      expect(shown(screen.getByRole('button', { name: 'Assistant' }))).toBe(true);
      expect(shown(document.querySelector('[data-plugin-action-key="ai:fix"]') as HTMLElement)).toBe(false);

      fireEvent.click(screen.getByTestId('composer-options-menu'));
      expect(screen.queryByRole('menuitem', { name: 'Assistant' })).toBeNull();
      const entry = screen.getByRole('menuitem', { name: 'Fix grammar' });
      expect(entry.closest('[role="group"]')).toHaveAttribute('aria-label', 'section');
      await act(async () => { fireEvent.click(entry); });
      expect(dispatch).toHaveBeenCalledWith('ai', 'composer-toolbar-actions', 'fix', { composerId: expect.any(String) });
    } finally { restore(); }
  });

  it('refuses odd values for checked and description', () => {
    expect(() => setPluginActions('p', 'P', 'composer-options-menu', checkActions([{ id: 'a', label: 'A', checked: 'yes' }]))).toThrow(/checked must be true or false/);
    expect(() => checkActions([{ id: 'a', label: 'A', description: 'x'.repeat(121) }])).toThrow(/description/);
  });
});

// #1936: plugin buttons in the formatting toolbar, and beside the Formatting
// button while the toolbar is folded away.
describe('composer-format-actions', () => {
  const SURFACE = 'composer-format-actions';
  // An opened toolbar stays open on the device: start each one folded.
  beforeEach(() => { localStorage.removeItem('composer-formatting-bar'); });

  it('hands the formatting toolbar the plugin buttons, with the composer in the click', async () => {
    act(() => setPluginActions('emoji', 'Emoji', SURFACE, [{ id: 'pick', label: 'Emoji', icon: 'smile' }]));
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    const actions = editorProps.current?.extraActions ?? [];
    expect(actions.map((a) => [a.key, a.label])).toEqual([['emoji:pick', 'Emoji']]);
    await act(async () => { actions[0].onClick(); });
    expect(dispatch).toHaveBeenCalledWith('emoji', SURFACE, 'pick', { composerId: expect.any(String) });
  });

  it('puts them beside Formatting in a docked reply until the toolbar is opened', async () => {
    act(() => setPluginActions('emoji', 'Emoji', SURFACE, [{ id: 'pick', label: 'Emoji', icon: 'smile' }]));
    const { container } = render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} docked />);
    const toggle = container.querySelector('[data-formatting-toggle]') as HTMLElement;
    const button = screen.getByRole('button', { name: 'Emoji' });
    // At the end of the tools row, right before Formatting.
    expect(button.closest('[data-plugin-actions]')!.parentElement!.nextElementSibling).toContainElement(toggle);
    expect(follows(button, toggle)).toBe(true);
    expect(button.className).not.toContain('md:hidden');
    // Pressing it keeps the text's selection.
    expect(fireEvent.mouseDown(button)).toBe(false);
    await act(async () => { fireEvent.click(button); });
    expect(dispatch).toHaveBeenCalledWith('emoji', SURFACE, 'pick', { composerId: expect.any(String) });

    fireEvent.click(toggle);
    expect(screen.queryByRole('button', { name: 'Emoji' })).toBeNull();
  });

  it('shows them beside Formatting at every width, in every composer', () => {
    act(() => setPluginActions('emoji', 'Emoji', SURFACE, [{ id: 'pick', label: 'Emoji' }]));
    const { container } = render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Emoji' });
    expect(button.className).not.toContain('md:hidden');
    expect(follows(button, container.querySelector('[data-formatting-toggle]')!)).toBe(true);
  });

  it('draws nothing beside Formatting without a plugin', () => {
    const { container } = render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} docked />);
    const toggle = container.querySelector('[data-formatting-toggle]') as HTMLElement;
    expect(toggle.parentElement!.querySelector('[data-plugin-action]')).toBeNull();
    expect(editorProps.current?.extraActions).toEqual([]);
  });
});

describe('composer-header-actions', () => {
  // A docked reply has no title row: its top bar's buttons end the To row (inline-reply).
  const head = () => document.querySelector('[data-composer-header], [data-mv-compose-titlebar], [data-mv-compose-inline-bar], [data-dock-window-buttons]') as HTMLElement;

  it('draws plugin icons in the top bar, before the window buttons, and hands the click the composer', async () => {
    act(() => setPluginActions('akte', 'Akte', 'composer-header-actions', [{ id: 'case', label: 'Assign a case', icon: 'folder' }]));
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    const bar = head();
    expect(bar.classList.contains('@container/composer-head')).toBe(true);
    const button = within(bar).getByRole('button', { name: 'Assign a case' });
    // An icon, the label as tooltip.
    expect(button.textContent).toBe('');
    expect(follows(button, screen.getByTestId('composer-close'))).toBe(true);
    await act(async () => { fireEvent.click(button); });
    expect(dispatch).toHaveBeenCalledWith('akte', 'composer-header-actions', 'case', { composerId: expect.any(String) });
  });

  it("lists those that don't fit at the end of the Options menu, with no second button", async () => {
    const restore = foldRoom('composer-header-actions', 40);
    try {
      act(() => setPluginActions('akte', 'Akte', 'composer-header-actions', [{ id: 'case', label: 'Assign a case', icon: 'folder' }, { id: 'print', label: 'Print the case', icon: 'printer' }]));
      render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
      expect(head().querySelector('[data-plugin-actions-overflow], [data-plugin-fold-more]')).toBeNull();
      expect(shown(within(head()).getByRole('button', { name: 'Assign a case' }))).toBe(true);
      fireEvent.click(screen.getByTestId('composer-options-menu'));
      expect(screen.queryByRole('menuitem', { name: 'Assign a case' })).toBeNull();
      const entry = screen.getByRole('menuitem', { name: 'Print the case' });
      await act(async () => { fireEvent.click(entry); });
      expect(dispatch).toHaveBeenCalledWith('akte', 'composer-header-actions', 'print', { composerId: expect.any(String) });
    } finally { restore(); }
  });

  it('hands the same composer id as the tools row', async () => {
    act(() => {
      setPluginActions('akte', 'Akte', 'composer-header-actions', [{ id: 'case', label: 'Assign a case' }]);
      setPluginActions('akte', 'Akte', 'composer-toolbar-actions', [{ id: 'bottom', label: 'Bottom' }]);
    });
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    await act(async () => { fireEvent.click(within(head()).getByRole('button', { name: 'Assign a case' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Bottom' })); });
    const [top, bottom] = dispatch.mock.calls.map((call) => (call[3] as { composerId: string }).composerId);
    expect(top).toBe(bottom);
  });

  it('shows in the docked reply, in a window of its own and in the Mountain View window', () => {
    act(() => setPluginActions('akte', 'Akte', 'composer-header-actions', [{ id: 'case', label: 'Assign a case' }]));
    const docked = render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} docked />);
    expect(within(head()).getByRole('button', { name: 'Assign a case' })).toBeTruthy();
    docked.unmount();
    const own = render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} ownWindow={{}} />);
    expect(within(head()).getByRole('button', { name: 'Assign a case' })).toBeTruthy();
    own.unmount();
    render(<MvComposeWindow><EmailComposer initialData={DRAFT} onClose={vi.fn()} /></MvComposeWindow>);
    expect(within(head()).getByRole('button', { name: 'Assign a case' })).toBeTruthy();
  });

  it('draws nothing without a plugin', () => {
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    expect(head().querySelector('[data-plugin-actions]')).toBeNull();
  });
});

describe('composer-attach-menu', () => {
  it('turns Attach into a menu for plugin entries', async () => {
    act(() => setPluginActions('p', 'Cloud', 'composer-attach-menu', [{ id: 'cloud', label: 'From the cloud' }]));
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);

    fireEvent.click(screen.getByTestId('composer-attach-menu'));
    expect(screen.getByRole('menuitem', { name: 'attach_from_device' })).toBeInTheDocument();
    expect(screen.queryByTestId('composer-attach-from-files')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'From the cloud' })); });

    expect(dispatch).toHaveBeenCalledWith('p', 'composer-attach-menu', 'cloud', { composerId: expect.any(String) });
    expect(screen.queryByRole('menuitem', { name: 'From the cloud' })).toBeNull();
  });

  it('keeps the plain Attach button without plugin entries', () => {
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    expect(screen.queryByTestId('composer-attach-menu')).toBeNull();
    expect(screen.getByRole('button', { name: 'attach' })).toBeInTheDocument();
  });
});

describe('composer-selection-menu', () => {
  const SURFACE = 'composer-selection-menu';
  const rightClick = (el: HTMLElement) => {
    const event = createEvent.contextMenu(el, { clientX: 40, clientY: 50 });
    fireEvent(el, event);
    return event;
  };

  beforeEach(() => { useSettingsStore.setState({ plainTextMode: true }); });
  afterEach(() => { useSettingsStore.setState({ plainTextMode: false }); });

  it('leaves the browser menu alone without plugin entries, and without a selection', () => {
    const { container } = render(<EmailComposer initialData={{ ...DRAFT, body: 'Hello there' }} onClose={vi.fn()} />);
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    textarea.setSelectionRange(0, 5);
    expect(rightClick(textarea).defaultPrevented).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();

    act(() => { setPluginActions('p1', 'P1', SURFACE, checkActions([{ id: 'improve', label: 'Improve' }])); });
    textarea.setSelectionRange(3, 3);
    expect(rightClick(textarea).defaultPrevented).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('offers Cut, Copy and the plugin entries on selected text, and hands the click the selection', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    try {
      act(() => { setPluginActions('p1', 'P1', SURFACE, checkActions([{ id: 'improve', label: 'Improve', icon: 'sparkles' }])); });
      const { container } = render(<EmailComposer initialData={{ ...DRAFT, body: 'Hello there' }} onClose={vi.fn()} />);
      const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
      textarea.setSelectionRange(0, 5);

      expect(rightClick(textarea).defaultPrevented).toBe(true);
      const menu = screen.getByRole('menu');
      expect(menu).toHaveTextContent('cut');
      expect(menu).toHaveTextContent('copy');
      fireEvent.click(screen.getByRole('menuitem', { name: 'Improve' }));
      await act(async () => {});
      expect(dispatch).toHaveBeenCalledWith('p1', SURFACE, 'improve', expect.objectContaining({ selection: { text: 'Hello' } }));
      expect(typeof dispatch.mock.calls[0][3].composerId).toBe('string');
      expect(screen.queryByRole('menu')).toBeNull();

      textarea.setSelectionRange(0, 5);
      rightClick(textarea);
      fireEvent.click(screen.getByTestId('composer-selection-copy'));
      expect(writeText).toHaveBeenCalledWith('Hello');
      expect(textarea.value).toBe('Hello there');

      textarea.setSelectionRange(0, 6);
      rightClick(textarea);
      fireEvent.click(screen.getByTestId('composer-selection-cut'));
      expect(writeText).toHaveBeenLastCalledWith('Hello ');
      expect(textarea.value).toBe('there');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('composer-sidebar and composer-sidebar-right', () => {
  function stubWidth(width: number) {
    class FixedWidthObserver {
      constructor(private cb: ResizeObserverCallback) {}
      observe(el: Element) {
        if ((el as HTMLElement).dataset.testid !== 'email-composer') return;
        this.cb([{ target: el, contentRect: { width, height: 700 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FixedWidthObserver);
  }
  const panel = (side: 'left' | 'right') => document.querySelector<HTMLElement>(`[data-composer-sidebar="${side}"]`)!;

  afterEach(() => {
    vi.unstubAllGlobals();
    try {
      localStorage.removeItem('composerPluginSidebarCollapsed:left');
      localStorage.removeItem('composerPluginSidebarCollapsed:right');
      localStorage.removeItem('composerPluginSidebarWidth:left');
      localStorage.removeItem('composerPluginSidebarWidth:right');
    } catch { /* ignore */ }
  });

  it('give both panels a fixed width beside a wide composer', () => {
    stubWidth(1400);
    offerSlots('p1', ['composer-sidebar', 'composer-sidebar-right']);
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);

    for (const side of ['left', 'right'] as const) {
      expect(panel(side).dataset.composerSidebarMode).toBe('docked');
      expect(panel(side).style.width).toBe('260px');
    }
    expect(panel('left')).toContainElement(screen.getByTestId('slot-composer-sidebar'));
    expect(panel('right')).toContainElement(screen.getByTestId('slot-composer-sidebar-right'));
  });

  it('let the user drag a panel wider or narrower, within limits, and remember it', () => {
    stubWidth(1400);
    offerSlots('p1', ['composer-sidebar', 'composer-sidebar-right']);
    const { unmount } = render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);

    // A mouse drag, as pointer events with the button held (the handle follows pointers).
    const drag = (handle: HTMLElement, from: number, to: number) => {
      fireEvent.pointerDown(handle, { pointerId: 1, button: 0, buttons: 1, pointerType: 'mouse', clientX: from, clientY: 10 });
      fireEvent.pointerMove(document, { pointerId: 1, buttons: 1, pointerType: 'mouse', clientX: to, clientY: 10 });
      fireEvent.pointerUp(document, { pointerId: 1, button: 0, buttons: 0, pointerType: 'mouse' });
    };
    // The right panel's handle is on its left edge: dragging left widens it.
    const right = screen.getByTestId('composer-sidebar-resize-right');
    drag(right, 1000, 900);
    expect(panel('right').style.width).toBe('360px');
    // The left panel's handle is on its right edge: dragging left narrows it, down to the minimum.
    const left = screen.getByTestId('composer-sidebar-resize-left');
    drag(left, 300, 100);
    expect(panel('left').style.width).toBe('220px');
    fireEvent.keyDown(left, { key: 'ArrowRight' });
    expect(panel('left').style.width).toBe('230px');
    fireEvent.doubleClick(left);
    expect(panel('left').style.width).toBe('260px');
    expect(localStorage.getItem('composerPluginSidebarWidth:right')).toBe('360');
    unmount();

    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    expect(panel('right').style.width).toBe('360px');
  });

  // compose-p3-4: a panel with no room lay over To, Cc and Bcc and the
  // right half of the text. With no room beside the composer either, it
  // goes over the text only, below the fields and the tools row.
  it('lays a panel with no room anywhere over the text, below the fields', () => {
    stubWidth(700);
    offerSlots('p1', ['composer-sidebar-right']);
    const rect = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 700, width: 700, height: bottom - top, x: 0, y: top, toJSON: () => ({}) });
    const original = Element.prototype.getBoundingClientRect;
    const innerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 700, configurable: true, writable: true });
    Element.prototype.getBoundingClientRect = function (this: Element) {
      if (this.matches('[data-testid="email-composer"]')) return rect(100, 800);
      if (this.matches('[data-composer-header]')) return rect(100, 156);
      if (this.matches('[data-composer-panels]')) return rect(156, 800);
      if (this.matches('[data-composer-subject]')) return rect(260, 300);
      if (this.matches('[data-composer-bar]')) return rect(300, 344);
      return original.call(this);
    };
    try {
      localStorage.setItem('composerPluginSidebarCollapsed:right', '1');
      render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
      fireEvent.click(document.querySelector('[data-composer-panel-toggle="right"]')!);
      expect(panel('right').dataset.composerSidebarMode).toBe('overlay');
      expect(panel('right').dataset.composerSidebarPlace).toBe('over-text');
      // From the end of the tools under Subject (344) in the row that starts at 156, down to the bottom.
      expect(panel('right').style.top).toBe('188px');
      expect(panel('right').style.bottom).toBe('0px');
    } finally {
      Element.prototype.getBoundingClientRect = original;
      Object.defineProperty(window, 'innerWidth', { value: innerWidth, configurable: true, writable: true });
    }
  });

  it('gives a widened panel only the room the composer can spare', () => {
    localStorage.setItem('composerPluginSidebarWidth:right', '480');
    stubWidth(1000);
    offerSlots('p1', ['composer-sidebar-right']);
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    expect(panel('right').dataset.composerSidebarMode).toBe('docked');
    // 1000 - 560 for the composer.
    expect(panel('right').style.width).toBe('440px');
  });

  it('narrow the panels to keep the composer its room, then fold the right one, then both', () => {
    stubWidth(900);
    offerSlots('p1', ['composer-sidebar', 'composer-sidebar-right']);
    const { unmount } = render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    expect(panel('left').dataset.composerSidebarMode).toBe('docked');
    expect(panel('right').dataset.composerSidebarMode).toBe('folded');
    expect(screen.queryByTestId('slot-composer-sidebar-right')).toBeNull();
    unmount();

    // The reading pane of a 1280 px window: the left panel narrows to 232 px.
    stubWidth(792);
    const second = render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    expect(panel('left').dataset.composerSidebarMode).toBe('docked');
    expect(panel('left').style.width).toBe('232px');
    expect(panel('right').dataset.composerSidebarMode).toBe('folded');
    second.unmount();

    // Below its narrowest (220 px) a panel folds.
    stubWidth(760);
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    expect(panel('left').dataset.composerSidebarMode).toBe('folded');
    expect(panel('right').dataset.composerSidebarMode).toBe('folded');
  });

  it('let a plugin frame fill the panel, so it can pin a chat input at the bottom', () => {
    stubWidth(1400);
    offerSlots('p1', ['composer-sidebar-right'], { fill: ['composer-sidebar-right'] });
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);

    const frame = screen.getByTestId('slot-composer-sidebar-right');
    expect(frame.dataset.fill).toBe('true');
    expect(frame.closest('[data-plugin-slot]')!.className).toContain('h-full');
  });

  it('hand the panels the composer id, the draft and the selection', () => {
    stubWidth(1400);
    offerSlots('p1', ['composer-sidebar-right']);
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);

    const props = slotProps(screen.getByTestId('slot-composer-sidebar-right'));
    expect(typeof props.composerId).toBe('string');
    expect((props.draft as { subject: string }).subject).toBe('Lunch');
    expect(props.selection).toEqual({ text: '', empty: true });
  });

  it('send the panels the selected text a moment after it changes', () => {
    useSettingsStore.setState({ plainTextMode: true });
    try {
      stubWidth(1400);
      offerSlots('p1', ['composer-sidebar-right']);
      const { container } = render(<EmailComposer initialData={{ ...DRAFT, body: 'Hello there' }} onClose={vi.fn()} />);
      vi.useFakeTimers();
      const textarea = container.querySelector('textarea') as HTMLTextAreaElement;

      textarea.focus();
      textarea.setSelectionRange(0, 5);
      act(() => { document.dispatchEvent(new Event('selectionchange')); });
      expect(slotProps(screen.getByTestId('slot-composer-sidebar-right')).selection).toEqual({ text: '', empty: true });

      act(() => { vi.advanceTimersByTime(200); });
      expect(slotProps(screen.getByTestId('slot-composer-sidebar-right')).selection).toEqual({ text: 'Hello', empty: false });

      textarea.setSelectionRange(2, 2);
      act(() => { document.dispatchEvent(new Event('selectionchange')); vi.advanceTimersByTime(200); });
      expect(slotProps(screen.getByTestId('slot-composer-sidebar-right')).selection).toEqual({ text: '', empty: true });
    } finally {
      useSettingsStore.setState({ plainTextMode: false });
    }
  });

  it('open, close and toggle on a plugin\'s request, for that composer only, and tell the slot to focus', () => {
    stubWidth(600);
    offerSlots('p1', ['composer-sidebar-right']);
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    expect(panel('right').dataset.composerSidebarMode).toBe('folded');

    let open: boolean | null = false;
    act(() => { open = requestPanel('p1', 'composer-sidebar-right', 'open', { composerId: 'someone-else' }); });
    expect(open).toBeNull();
    expect(panel('right').dataset.composerSidebarMode).toBe('folded');

    act(() => { open = requestPanel('p1', 'composer-sidebar-right', 'open', undefined); });
    expect(open).toBe(true);
    expect(panel('right').dataset.composerSidebarMode).toBe('overlay');
    const props = slotProps(screen.getByTestId('slot-composer-sidebar-right'));
    expect(props.focusRequest).toBe(1);
    const composerId = props.composerId as string;

    act(() => { open = requestPanel('p1', 'composer-sidebar-right', 'toggle', { composerId }); });
    expect(open).toBe(false);
    expect(panel('right').dataset.composerSidebarMode).toBe('folded');

    act(() => { open = requestPanel('p1', 'composer-sidebar-right', 'toggle', { composerId }); });
    expect(open).toBe(true);
    expect(slotProps(screen.getByTestId('slot-composer-sidebar-right')).focusRequest).toBe(2);

    act(() => { open = requestPanel('p1', 'composer-sidebar-right', 'close', { composerId }); });
    expect(open).toBe(false);
    expect(panel('right').dataset.composerSidebarMode).toBe('folded');
    // The left panel is not on this composer: nobody answers.
    act(() => { open = requestPanel('p1', 'composer-sidebar', 'open', { composerId }); });
    expect(open).toBeNull();
  });

  it('start folded when the plugin asks for it, until the user or the plugin opens it', () => {
    stubWidth(1400);
    offerSlots('p1', ['composer-sidebar-right'], { startFolded: ['composer-sidebar-right'] });
    const { unmount } = render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    expect(panel('right').dataset.composerSidebarMode).toBe('folded');
    act(() => { requestPanel('p1', 'composer-sidebar-right', 'open', undefined); });
    expect(panel('right').dataset.composerSidebarMode).toBe('docked');
    unmount();

    // Opened once: it stays open for the next composer.
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    expect(panel('right').dataset.composerSidebarMode).toBe('docked');
    fireEvent.click(screen.getByRole('button', { name: 'hide_panel' }));
    expect(panel('right').dataset.composerSidebarMode).toBe('folded');
  });

  // inline-reply: opened once in a full composer, the assistant opened in
  // every reply under its message too, and left the reply a sliver to type in.
  it('start folded in a reply under its message, and keep what the user does there to that reply', async () => {
    const { ReplyDock } = await import('@/components/mail/reply-dock');
    stubWidth(1400);
    offerSlots('p1', ['composer-sidebar-right']);
    localStorage.setItem('composerPluginSidebarCollapsed:right', '0');
    const { unmount } = render(<ReplyDock message={{ sender: 'Bob', text: 'Hi' }}><EmailComposer initialData={DRAFT} onClose={vi.fn()} docked /></ReplyDock>);
    expect(panel('right').dataset.composerSidebarMode).toBe('folded');

    // Opened there, the choice stays with that reply.
    fireEvent.click(screen.getByRole('button', { name: 'show_panel' }));
    expect(panel('right').dataset.composerSidebarMode).toBe('docked');
    fireEvent.click(screen.getByRole('button', { name: 'hide_panel' }));
    expect(panel('right').dataset.composerSidebarMode).toBe('folded');
    expect(localStorage.getItem('composerPluginSidebarCollapsed:right')).toBe('0');
    unmount();

    // A full composer still opens it as the user left it.
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    expect(panel('right').dataset.composerSidebarMode).toBe('docked');
  });

  it('open a plugin\'s panel over the whole screen on a phone, on request and from Options', () => {
    useUIStore.setState({ isMobile: true, isCompact: false });
    try {
      stubWidth(390);
      offerSlots('p1', ['composer-sidebar-right'], { fill: ['composer-sidebar-right'] });
      render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
      // No panel beside the composer and no Show button in its header.
      expect(document.querySelector('[data-composer-sidebar]')).toBeNull();
      expect(document.querySelector('[data-composer-panel-toggle]')).toBeNull();

      let open: boolean | null = null;
      act(() => { open = requestPanel('p1', 'composer-sidebar-right', 'open', undefined); });
      expect(open).toBe(true);
      const view = document.querySelector<HTMLElement>('[data-plugin-phone-view="p1"]')!;
      expect(view).toHaveAttribute('data-plugin-phone-view-slot', 'composer-sidebar-right');
      const frame = within(view).getByTestId('slot-composer-sidebar-right');
      expect(frame.dataset.fill).toBe('true');
      const props = slotProps(frame);
      expect(typeof props.composerId).toBe('string');
      expect(props.focusRequest).toBe(1);

      act(() => { open = requestPanel('p1', 'composer-sidebar-right', 'toggle', undefined); });
      expect(open).toBe(false);
      expect(document.querySelector('[data-plugin-phone-view]')).toBeNull();

      // The composer's Options menu lists it.
      fireEvent.click(screen.getByTestId('composer-options-menu'));
      fireEvent.click(screen.getByTestId('composer-panel-entry-right-p1'));
      expect(document.querySelector('[data-plugin-phone-view="p1"]')).not.toBeNull();
    } finally {
      useUIStore.setState({ isMobile: false, isCompact: false });
    }
  });

  it('show the panels on a tablet held upright (600 to 767 px), which had none', () => {
    useUIStore.setState({ isMobile: false, isCompact: true });
    const width = window.innerWidth;
    window.innerWidth = 700;
    try {
      stubWidth(700);
      offerSlots('p1', ['composer-sidebar-right']);
      localStorage.setItem('composerPluginSidebarCollapsed:right', '1');
      render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
      const show = document.querySelector<HTMLElement>('[data-composer-panel-toggle="right"]')!;
      expect(show.classList.contains('hidden')).toBe(false);
      let open: boolean | null = null;
      act(() => { open = requestPanel('p1', 'composer-sidebar-right', 'open', undefined); });
      expect(open).toBe(true);
      expect(panel('right').classList.contains('hidden')).toBe(false);
      expect(document.querySelector('[data-plugin-phone-view]')).toBeNull();
    } finally {
      window.innerWidth = width;
      useUIStore.setState({ isMobile: false, isCompact: false });
    }
  });

  it('fold a panel on Escape in its frame and put the focus on its Show button', () => {
    stubWidth(1400);
    offerSlots('p1', ['composer-sidebar-right']);
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    expect(panel('right').dataset.composerSidebarMode).toBe('docked');
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length; });
    try {
      act(() => { screen.getByTestId('slot-composer-sidebar-right').dispatchEvent(new CustomEvent(FRAME_ESCAPE_EVENT, { bubbles: true, cancelable: true })); });
      expect(panel('right').dataset.composerSidebarMode).toBe('folded');
      act(() => { for (const cb of frames.splice(0)) cb(0); });
      expect(document.querySelector('[data-composer-panel-toggle="right"]')).toHaveFocus();
    } finally {
      raf.mockRestore();
    }
  });

  // compose-p3-4: the reading pane at 1366 px. The panel went over the
  // composer's fields; it opens beside the composer, over the message list.
  it('open a folded panel beside the composer when there is no room in it', () => {
    stubWidth(600);
    offerSlots('p1', ['composer-sidebar-right']);
    const original = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      if (this.matches('[data-testid="email-composer"]')) return { top: 60, bottom: 760, left: 400, right: 1000, width: 600, height: 700, x: 400, y: 60, toJSON: () => ({}) };
      if (this.matches('[data-composer-sidebar]')) {
        const style = (this as HTMLElement).style;
        const left = parseFloat(style.left) || 0;
        const top = parseFloat(style.top) || 0;
        return { top, bottom: top + 700, left, right: left + 260, width: 260, height: 700, x: left, y: top, toJSON: () => ({}) };
      }
      return original.call(this);
    };
    try {
      render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: 'show_panel' }));
      expect(panel('right').dataset.composerSidebarMode).toBe('overlay');
      expect(panel('right').dataset.composerSidebarPlace).toBe('beside');
      expect(panel('right').className).toContain('fixed');
      // No room on its own side (the window ends at 1024): before the composer.
      expect(panel('right').style.left).toBe('140px');
      expect(panel('right').style.top).toBe('60px');
      expect(panel('right').style.height).toBe('700px');
      // Its head in the header is only Hide: it doesn't take the panel's width there.
      expect((document.querySelector('[data-composer-panel-head="right"]') as HTMLElement).style.minWidth).toBe('');

      fireEvent.click(screen.getByRole('button', { name: 'hide_panel' }));
      expect(panel('right').dataset.composerSidebarMode).toBe('folded');
    } finally {
      Element.prototype.getBoundingClientRect = original;
    }
  });
});

// With a panel open, the composer's header runs over it: Full screen, Pop out
// and Close end the whole composer, not the message column in the middle of
// it. The panel's head (the header above it) has its own Hide button.
describe('the composer header with a plugin panel open', () => {
  function stubWidth(width: number) {
    class FixedWidthObserver {
      constructor(private cb: ResizeObserverCallback) {}
      observe(el: Element) {
        if ((el as HTMLElement).dataset.testid !== 'email-composer') return;
        this.cb([{ target: el, contentRect: { width, height: 700 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FixedWidthObserver);
  }
  const panel = (side: 'left' | 'right') => document.querySelector<HTMLElement>(`[data-composer-sidebar="${side}"]`)!;
  const header = () => document.querySelector<HTMLElement>('[data-composer-header]')!;
  const head = (side: 'left' | 'right') => document.querySelector<HTMLElement>(`[data-composer-panel-head="${side}"]`);
  const buttons = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLElement>('button'));

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const side of ['left', 'right']) {
      localStorage.removeItem(`composerPluginSidebarCollapsed:${side}`);
      localStorage.removeItem(`composerPluginSidebarWidth:${side}`);
    }
  });

  it('keeps Close the last control, at the end of the row over the open panel', () => {
    stubWidth(1400);
    offerSlots('p1', ['composer-sidebar-right']);
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    expect(panel('right').dataset.composerSidebarMode).toBe('docked');

    // One row over the message and the panel: the panel is not beside the header.
    expect(header().parentElement).toBe(screen.getByTestId('email-composer'));
    expect(header().compareDocumentPosition(panel('right')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The part of it above the panel is as wide as the panel...
    const right = head('right')!;
    expect(header()).toContainElement(right);
    expect(right.style.minWidth).toBe('260px');
    // ...and ends with Full screen, Pop out and Close, Close last.
    const all = buttons(header());
    expect(all[all.length - 1]).toBe(screen.getByTestId('composer-close'));
    expect(right).toContainElement(screen.getByTestId('composer-close'));
    expect(right).toContainElement(screen.getByTestId('composer-maximize'));
  });

  // compose-p3-12: the assistant's Alt+A was only on its own footer button.
  it('shows the panel shortcut on the panel’s Show and Hide button', () => {
    const unregister = registerShortcuts({ pluginId: 'p1' } as never, [{ id: 'toggle-panel', keys: 'Alt+A', label: 'Assistant' }]);
    try {
      stubWidth(1400);
      offerSlots('p1', ['composer-sidebar-right']);
      render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
      const hide = head('right')!.querySelector<HTMLElement>('[data-composer-panel-hide="right"]')!;
      expect(hide.getAttribute('title')).toBe('hide_panel (Alt+A)');
      expect(hide.getAttribute('aria-keyshortcuts')).toBe('Alt+A');
      fireEvent.click(hide);
      expect(screen.getByRole('button', { name: 'show_panel' }).getAttribute('title')).toBe('show_panel (Alt+A)');
    } finally {
      unregister();
    }
  });

  it('gives the open panel a Hide button in its head, and the header a Show button while it is folded', () => {
    stubWidth(1400);
    offerSlots('p1', ['composer-sidebar', 'composer-sidebar-right']);
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);

    for (const side of ['left', 'right'] as const) {
      const hide = head(side)!.querySelector<HTMLElement>(`[data-composer-panel-hide="${side}"]`)!;
      expect(hide).toBeTruthy();
      expect(hide).toHaveAccessibleName('hide_panel');
      expect(hide.getAttribute('title')).toBe('hide_panel');
      expect(hide.getAttribute('aria-expanded')).toBe('true');
    }
    // At the panel's inner edge, where it meets the message: last in the left head, first in the right one.
    expect(buttons(head('left')!).at(-1)!.dataset.composerPanelHide).toBe('left');
    expect(buttons(head('right')!)[0].dataset.composerPanelHide).toBe('right');

    fireEvent.click(head('right')!.querySelector('[data-composer-panel-hide]')!);
    expect(panel('right').dataset.composerSidebarMode).toBe('folded');
    expect(head('right')).toBeNull();
    // Folded: one Show button in the header, before the window buttons; Close still last.
    const show = screen.getByRole('button', { name: 'show_panel' });
    expect(header()).toContainElement(show);
    expect(show.getAttribute('aria-expanded')).toBe('false');
    const all = buttons(header());
    expect(all[all.length - 1]).toBe(screen.getByTestId('composer-close'));
    expect(all.indexOf(show)).toBeLessThan(all.indexOf(screen.getByTestId('composer-maximize')));

    fireEvent.click(show);
    expect(panel('right').dataset.composerSidebarMode).toBe('docked');
    expect(head('right')).toContainElement(screen.getByTestId('composer-close'));
  });

  it('hides the panel with Hide and closes the composer only with Close', () => {
    stubWidth(1400);
    offerSlots('p1', ['composer-sidebar-right']);
    const onClose = vi.fn();
    render(<EmailComposer initialData={DRAFT} onClose={onClose} />);

    const hide = head('right')!.querySelector<HTMLElement>('[data-composer-panel-hide]')!;
    const close = screen.getByTestId('composer-close');
    expect(hide).not.toBe(close);
    expect(hide).not.toHaveAccessibleName(close.getAttribute('aria-label')!);

    fireEvent.click(hide);
    expect(panel('right').dataset.composerSidebarMode).toBe('folded');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByTestId('email-composer')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('composer-close'));
    expect(onClose.mock.calls.length > 0 || screen.queryByRole('alertdialog') !== null).toBe(true);
  });

  it('gives a panel laid over a narrow composer the same head', () => {
    stubWidth(700);
    offerSlots('p1', ['composer-sidebar-right']);
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'show_panel' }));
    expect(panel('right').dataset.composerSidebarMode).toBe('overlay');
    expect(head('right')).toContainElement(screen.getByTestId('composer-close'));
    fireEvent.click(screen.getByRole('button', { name: 'hide_panel' }));
    expect(panel('right').dataset.composerSidebarMode).toBe('folded');
  });

  it('keeps Close last in a composer that is its own window', () => {
    stubWidth(1400);
    offerSlots('p1', ['composer-sidebar-right']);
    render(<EmailComposer initialData={DRAFT} onClose={vi.fn()} ownWindow={{}} />);
    const all = buttons(header());
    expect(all[all.length - 1]).toBe(screen.getByTestId('composer-close'));
    expect(head('right')).toContainElement(screen.getByTestId('composer-close'));
  });
});

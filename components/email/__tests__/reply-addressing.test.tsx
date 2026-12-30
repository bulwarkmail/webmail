import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';
import { useSettingsStore } from '@/stores/settings-store';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useIdentityStore } from '@/stores/identity-store';
import { usePolicyStore } from '@/stores/policy-store';
import { forgetRememberedGroups, resetConfirmedGroups, useConfirmedGroups } from '@/lib/plugin-sandbox/account-kind';

// ─── Heavy component mocks (mirrors recipient-paste.test.tsx) ─────────────────

const editorProps = vi.hoisted(() => ({ mentionCandidates: [] as Array<{ label: string; email: string }> }));

vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: (props: { mentionCandidates?: Array<{ label: string; email: string }> }) => {
    editorProps.mentionCandidates = props.mentionCandidates ?? [];
    return React.createElement('div', { 'data-testid': 'rich-text-editor' });
  },
}));

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/identity/sub-address-helper', () => ({ SubAddressHelper: () => null }));
vi.mock('@/components/templates/template-picker', () => ({ TemplatePicker: () => null }));
vi.mock('@/components/templates/template-form', () => ({ TemplateForm: () => null }));
vi.mock('@/components/files/file-preview-modal', () => ({ FilePreviewModal: () => null }));
vi.mock('@/hooks/use-focus-trap', () => ({
  useFocusTrap: () => ({ ref: { current: null } }),
}));
// Mutable so one test can turn the Pro cross-account identity list on; the
// real hook namespaces every id as `<localAccountId>::<identityId>`.
const proIdentities = vi.hoisted(() => ({
  enabled: false,
  groups: [] as unknown[],
  allIdentities: [] as { id: string; email: string; name: string }[],
}));

vi.mock('@/hooks/use-pro-multi-account-identities', () => ({
  useProMultiAccountIdentities: () => proIdentities,
  stripCrossAccountIdentityPrefix: (id: string) => {
    const at = id.indexOf('::');
    return at === -1
      ? { localAccountId: null, rawId: id }
      : { localAccountId: id.slice(0, at), rawId: id.slice(at + 2) };
  },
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
      { id: 'id-info', email: 'info@example.com', name: 'Info' },
    ],
    defaultIdentityId: 'id-me',
  };
  const hook = (sel?: (s: typeof state) => unknown) =>
    typeof sel === 'function' ? sel(state) : state;
  hook.getState = () => state;
  hook.setState = (p: Partial<typeof state>) => Object.assign(state, p);
  return { useIdentityStore: hook, notifyIdentitySelected: () => {} };
});

vi.mock('@/stores/account-store', () => {
  const state = {
    accounts: [] as { id: string; email: string; isConnected: boolean }[],
    getAccountById: (id: string) => state.accounts.find((a) => a.id === id),
  };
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
    autoSelectReplyIdentity: false,
    replyIdentityMatch: 'domain',
    attachmentReminderEnabled: false,
    recipientMentionsEnabled: true,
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
    onSend: { call: async () => [] },
    beforeSend: { call: async () => [] },
    onRecipientChipsChange: { transform: async (chips: unknown) => chips },
  },
  contactHooks: {
    search: { call: async () => [] },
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
vi.mock('@/lib/debug', () => ({ debug: () => {} }));
vi.mock('@/components/email/quoted-html', () => ({
  buildQuotedHtmlBlock: () => '',
  serializeEditorContent: () => '',
}));
vi.mock('@/lib/template-utils', () => ({ substitutePlaceholders: (s: string) => s }));

const replyIdentityPlugin = vi.hoisted(() => ({
  listening: false,
  ask: (async () => null) as (input: unknown) => Promise<string | null>,
}));
vi.mock('@/lib/plugin-reply-identity', () => ({
  hasReplyIdentityPlugins: () => replyIdentityPlugin.listening,
  askReplyIdentity: (input: unknown) => replyIdentityPlugin.ask(input),
}));

// ─── Tests ────────────────────────────────────────────────────────────────────

const RECEIVED = {
  from: [{ email: 'bob@other.com', name: 'Bob' }],
  to: [{ email: 'me@example.com', name: 'Me' }, { email: 'carol@other.com', name: 'Carol' }],
  cc: [{ email: 'dave@other.com', name: 'Dave' }],
  subject: 'Hello',
};

/** The same conversation, but the message opened is the one we sent back. */
const SELF_SENT = {
  from: [{ email: 'me@example.com', name: 'Me' }],
  to: [{ email: 'bob@other.com', name: 'Bob' }],
  cc: [{ email: 'carol@other.com', name: 'Carol' }],
  subject: 'Re: Hello',
};

/** Delivered to an aliased/shared mailbox the user DOES hold an identity for. */
const RECEIVED_SHARED = {
  from: [{ email: 'bob@other.com', name: 'Bob' }],
  to: [{ email: 'info@example.com', name: 'Info' }],
  subject: 'Question for the team inbox',
};

/** The shared-mailbox shape: the team address in To, our own in Cc. */
const RECEIVED_SHARED_WITH_US_IN_CC = {
  from: [{ email: 'bob@other.com', name: 'Bob' }],
  to: [{ email: 'info@example.com', name: 'Info' }],
  cc: [{ email: 'me@example.com', name: 'Me' }],
  subject: 'Question for the team inbox',
};

/** Delivered to a same-domain address that is NOT one of our identities -
 *  the domain catch-all shape that rewrites the From header. */
const RECEIVED_CATCH_ALL = {
  from: [{ email: 'bob@other.com', name: 'Bob' }],
  to: [{ email: 'colleague@example.com', name: 'A Colleague' }],
  subject: 'Sent to a colleague on our domain',
};

/** Chip labels currently shown in a recipient row, in order. Chips are the
 *  draggable spans inside the row; next-intl is mocked to return the key, so
 *  the Cc row is found via its "cc_label" caption. */
const chipsIn = (row: HTMLElement) =>
  Array.from(row.querySelectorAll('[draggable]')).map((el) => el.textContent?.trim());

const toChips = () => chipsIn(screen.getByTestId('composer-to'));
const ccChips = () => chipsIn(screen.getByText('cc_label').parentElement as HTMLElement);

const identitySelect = () => screen.getByTestId('composer-from') as HTMLSelectElement;

type Changeable = { setState: (p: Record<string, unknown>) => void };
const accountStore = useAccountStore as unknown as Changeable;
const authStore = useAuthStore as unknown as Changeable;
const settings = useSettingsStore as unknown as Changeable;

const setAutoSelect = (on: boolean) =>
  settings.setState({ autoSelectReplyIdentity: on });

describe('composer reply addressing', () => {
  beforeEach(() => { vi.clearAllMocks(); setAutoSelect(false); });

  it('addresses a reply to the sender of a received message', () => {
    render(<EmailComposer mode="reply" replyTo={RECEIVED} />);
    expect(toChips()).toEqual(['Bob (bob@other.com)']);
  });

  it('reply-all keeps the other recipients but not our own address', () => {
    render(<EmailComposer mode="replyAll" replyTo={RECEIVED} />);
    expect(toChips()).toEqual(['Bob (bob@other.com)', 'Carol (carol@other.com)']);
    expect(ccChips()).toEqual(['Dave (dave@other.com)']);
  });

  // #703: replying to our own message inside a thread used to address the
  // reply back to ourselves instead of continuing the conversation.
  it('addresses a reply to our own message to the original recipient', () => {
    render(<EmailComposer mode="reply" replyTo={SELF_SENT} />);
    expect(toChips()).toEqual(['Bob (bob@other.com)']);
  });

  it('reply-all on our own message restores the original To and Cc', () => {
    render(<EmailComposer mode="replyAll" replyTo={SELF_SENT} />);
    expect(toChips()).toEqual(['Bob (bob@other.com)']);
    expect(ccChips()).toEqual(['Carol (carol@other.com)']);
  });

  it('sends the reply to our own message from the identity that sent it', () => {
    render(<EmailComposer mode="reply" replyTo={{ ...SELF_SENT, from: [{ email: 'info@example.com', name: 'Info' }] }} />);
    expect(identitySelect().value).toBe('id-info');
  });

  // Own-identity matching is unconditional: it only chooses which of the
  // user's OWN addresses sends, so it carries no impersonation risk. Shipping
  // it behind an off-by-default setting meant a shared mailbox always replied
  // as the account owner.
  it('replies from the address that received the original', () => {
    render(<EmailComposer mode="reply" replyTo={RECEIVED_SHARED} />);
    expect(identitySelect().value).toBe('id-info');
  });

  it('forwards from the address that received the original', () => {
    render(<EmailComposer mode="forward" replyTo={RECEIVED_SHARED} />);
    expect(identitySelect().value).toBe('id-info');
  });

  // Being copied on a message addressed to the team must not make it reply as
  // us: the identity list is ordered login-first, so resolving by identity
  // order rather than by To/Cc/Bcc rank would pick `id-me` here.
  it('replies from the To address even when our own identity is in Cc', () => {
    render(<EmailComposer mode="reply" replyTo={RECEIVED_SHARED_WITH_US_IN_CC} />);
    expect(identitySelect().value).toBe('id-info');
  });

  // Deliberate boundary: a NEW message is still resolved only when the setting
  // is on. `composeFromAccountEmail` falls back to the account's login address,
  // frozen at first login, so preselecting unconditionally would override a
  // user-chosen default sender identity (#507) on every new message.
  it('leaves a new message on the primary identity while the setting is off', () => {
    render(<EmailComposer mode="compose" composeFromAccountEmail="info@example.com" />);
    expect(identitySelect().value).toBe('id-me');
  });

  // #1711: with the setting on, a new message from the account's own folders
  // started as the login address. The callers pass the login when the folder
  // is the account's own, and the primary identity is an alias here.
  describe('new message with the setting on', () => {
    beforeEach(() => {
      setAutoSelect(true);
      authStore.setState({ activeAccountId: 'local-1' });
      accountStore.setState({ accounts: [{ id: 'local-1', email: 'info@example.com', isConnected: true }] });
    });

    afterEach(() => {
      setAutoSelect(false);
      authStore.setState({ activeAccountId: null });
      accountStore.setState({ accounts: [] });
    });

    it('keeps the primary identity when the folder is the account\'s own', () => {
      render(<EmailComposer mode="compose" composeFromAccountEmail="INFO@example.com" />);
      expect(identitySelect().value).toBe('id-me');
    });

    it('still starts from a shared mailbox\'s identity', () => {
      accountStore.setState({ accounts: [{ id: 'local-1', email: 'login@example.com', isConnected: true }] });
      render(<EmailComposer mode="compose" composeFromAccountEmail="info@example.com" />);
      expect(identitySelect().value).toBe('id-info');
    });
  });

  // #1673: an address marked "replies only" (a group address every member
  // gets) is not offered for new mail, but still answers mail sent to it.
  describe('a reply-only address', () => {
    const fromOptions = () => Array.from(identitySelect().options).map((o) => o.value).filter((v) => v.startsWith('id-'));

    beforeEach(() => {
      authStore.setState({ activeAccountId: 'local-1' });
      settings.setState({ replyOnlyIdentities: { 'local-1': ['id-info'] } });
    });

    afterEach(() => {
      setAutoSelect(false);
      authStore.setState({ activeAccountId: null });
      accountStore.setState({ accounts: [] });
      settings.setState({ replyOnlyIdentities: {} });
    });

    it('is left out of From for a new message', () => {
      render(<EmailComposer mode="compose" />);
      expect(fromOptions()).toEqual(['id-me']);
    });

    it('is not picked from the open mailbox for a new message', () => {
      setAutoSelect(true);
      accountStore.setState({ accounts: [{ id: 'local-1', email: 'login@example.com', isConnected: true }] });
      render(<EmailComposer mode="compose" composeFromAccountEmail="info@example.com" />);
      expect(identitySelect().value).toBe('id-me');
      expect(fromOptions()).toEqual(['id-me']);
    });

    it('still answers mail sent to it, and is listed there', () => {
      render(<EmailComposer mode="reply" replyTo={RECEIVED_SHARED} />);
      expect(identitySelect().value).toBe('id-info');
      expect(fromOptions()).toEqual(['id-me', 'id-info']);
    });

    it('is only left out for its own login', () => {
      settings.setState({ replyOnlyIdentities: { 'local-2': ['id-info'] } });
      render(<EmailComposer mode="compose" />);
      expect(fromOptions()).toEqual(['id-me', 'id-info']);
    });
  });

  // #2514: Stalwart lists a group's address among the member's own identities.
  // Reply all must keep the group in Cc even though it is an identity.
  describe('a group identity', () => {
    const TEAM = 'team@example.com';
    const groupClient = {
      getAccountId: () => 'primary',
      getSharedAccounts: () => [{
        id: 'team-acct',
        name: TEAM,
        isPrimary: false,
        capabilities: { mail: true, sieve: false, calendars: false, contacts: false, filenode: false },
      }],
      getAccountInfo: (id: string) => (id === 'team-acct'
        ? { name: TEAM, isPersonal: false, isReadOnly: false, accountCapabilities: {} }
        : null),
      getPrincipalTypes: async () => ({ 'team-acct': 'group' }),
    };
    const identityStore = useIdentityStore as unknown as Changeable & { getState: () => { identities: { id: string; email: string; name: string }[] } };
    let savedIdentities: { id: string; email: string; name: string }[] = [];

    beforeEach(() => {
      resetConfirmedGroups();
      savedIdentities = identityStore.getState().identities;
      identityStore.setState({ identities: [...savedIdentities, { id: 'id-team', email: TEAM, name: 'Team' }] });
      authStore.setState({
        client: null,
        activeAccountId: 'local-1',
        getAllConnectedClients: () => new Map([['local-1', groupClient]]),
      });
    });

    afterEach(() => {
      resetConfirmedGroups();
      forgetRememberedGroups();
      authStore.setState({ client: null, activeAccountId: null, getAllConnectedClients: () => new Map() });
      identityStore.setState({ identities: savedIdentities });
    });

    it('reply-all keeps the group in Cc and still drops our own address', async () => {
      render(<EmailComposer mode="replyAll" replyTo={{
        from: [{ email: 'bob@other.com', name: 'Bob' }],
        to: [{ email: 'me@example.com', name: 'Me' }, { email: 'carol@other.com', name: 'Carol' }],
        cc: [{ email: TEAM, name: 'Team' }],
        subject: 'Hello team',
      }} />);
      expect(toChips()).toEqual(['Bob (bob@other.com)', 'Carol (carol@other.com)']);
      await waitFor(() => expect(ccChips()).toEqual(['Team (team@example.com)']));
    });

    it("reply-all in the group's own mailbox leaves the group out", async () => {
      render(<EmailComposer mode="replyAll" replyTo={{
        from: [{ email: 'bob@other.com', name: 'Bob' }],
        to: [{ email: TEAM, name: 'Team' }, { email: 'carol@other.com', name: 'Carol' }],
        subject: 'Hello team',
        sharedMailboxEmail: TEAM,
      }} />);
      await waitFor(() => expect(useConfirmedGroups.getState().groups.get(groupClient)?.has('team-acct')).toBe(true));
      await act(async () => { await Promise.resolve(); });
      expect(toChips()).toEqual(['Bob (bob@other.com)', 'Carol (carol@other.com)']);
      expect(screen.queryByText('cc_label')).toBeNull();
    });

    // #2699: a message another member sent from the group to the user's personal
    // address, opened in the personal Inbox. The group identity is available to
    // send from, but it did not send this from the personal mailbox: reply from
    // the personal identity to the group, not the other way round.
    it.each([false, true])('answers from the personal identity to a message the group sent (#2699, auto-select: %s)', async (autoSelect) => {
      setAutoSelect(autoSelect);
      render(<EmailComposer mode="reply" replyTo={{
        from: [{ name: 'Team', email: TEAM }],
        to: [{ name: 'Me', email: 'me@example.com' }],
        subject: 'Sent by the group',
      }} />);
      await waitFor(() => expect(identitySelect().value).toBe('id-me'));
      await waitFor(() => expect(toChips()).toEqual(['Team (team@example.com)']));
    });

    it('addresses the reply to the group a message in the personal inbox came from (#2699)', async () => {
      render(<EmailComposer mode="reply" replyTo={{
        from: [{ name: 'Team', email: TEAM }],
        to: [{ name: 'Me', email: 'me@example.com' }],
        subject: 'Sent by the group',
      }} />);
      await waitFor(() => expect(toChips()).toEqual(['Team (team@example.com)']));
    });

    // #2699 review regression: a manual From override must hold while a late
    // group confirmation re-evaluates the automatic pick underneath it.
    it('keeps the From identity under a manual override when a group is confirmed later', async () => {
      setAutoSelect(true);
      render(<EmailComposer mode="reply" replyTo={{
        from: [{ name: 'Team', email: TEAM }],
        to: [{ name: 'Me', email: 'me@example.com' }],
        subject: 'Sent by the group',
      }} />);
      fireEvent.change(identitySelect(), { target: { value: '__edit_sender' } });
      expect(screen.getByLabelText('from_override.email_label')).toBeTruthy();
      await waitFor(() => expect(useConfirmedGroups.getState().groups.get(groupClient)?.has('team-acct')).toBe(true));
      await act(async () => { await Promise.resolve(); });
      fireEvent.click(screen.getByTitle('from_override.toggle_tooltip'));
      expect(identitySelect().value).toBe('id-team');
    });

    it('keeps a message the group sent in the group mailbox self-sent, replying to its original recipient', async () => {
      render(<EmailComposer mode="reply" replyTo={{
        from: [{ name: 'Team', email: TEAM }],
        to: [{ name: 'Bob', email: 'bob@other.com' }],
        subject: 'Sent from the group mailbox',
        sharedMailboxEmail: TEAM,
      }} />);
      expect(identitySelect().value).toBe('id-team');
      expect(toChips()).toEqual(['Bob (bob@other.com)']);
    });
  });

  // #2514 regression: a partial session (tests, or a login still starting)
  // has no shared-account list; the group lookup must stay a no-op.
  describe('a session without shared accounts', () => {
    const TEAM = 'team@example.com';
    const replyTo = {
      from: [{ email: 'bob@other.com', name: 'Bob' }],
      to: [{ email: 'me@example.com', name: 'Me' }, { email: 'carol@other.com', name: 'Carol' }],
      cc: [{ email: TEAM, name: 'Team' }],
      subject: 'Hello team',
    };

    const identityStore = useIdentityStore as unknown as Changeable & { getState: () => { identities: { id: string; email: string; name: string }[] } };
    let savedIdentities: { id: string; email: string; name: string }[] = [];

    beforeEach(() => {
      resetConfirmedGroups();
      savedIdentities = identityStore.getState().identities;
      identityStore.setState({ identities: [...savedIdentities, { id: 'id-team', email: TEAM, name: 'Team' }] });
      authStore.setState({ client: null, activeAccountId: 'local-1', getAllConnectedClients: () => undefined });
    });

    afterEach(() => {
      resetConfirmedGroups();
      forgetRememberedGroups();
      authStore.setState({ client: null, activeAccountId: null, getAllConnectedClients: () => new Map() });
      identityStore.setState({ identities: savedIdentities });
    });

    it('renders reply-all without throwing when no connected clients are available', async () => {
      render(<EmailComposer mode="replyAll" replyTo={replyTo} />);
      expect(toChips()).toEqual(['Bob (bob@other.com)', 'Carol (carol@other.com)']);
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByText('cc_label')).toBeNull();
    });

    it('renders reply-all without throwing when the client has no shared accounts method', async () => {
      authStore.setState({
        getAllConnectedClients: () => new Map([['local-1', { getAccountId: () => 'primary' }]]),
      });
      render(<EmailComposer mode="replyAll" replyTo={replyTo} />);
      expect(toChips()).toEqual(['Bob (bob@other.com)', 'Carol (carol@other.com)']);
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByText('cc_label')).toBeNull();
    });

    it('renders reply-all without throwing when shared accounts is not an array', async () => {
      authStore.setState({
        getAllConnectedClients: () => new Map([['local-1', {
          getAccountId: () => 'primary',
          getSharedAccounts: () => Promise.resolve(null),
        }]]),
      });
      render(<EmailComposer mode="replyAll" replyTo={replyTo} />);
      expect(toChips()).toEqual(['Bob (bob@other.com)', 'Carol (carol@other.com)']);
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByText('cc_label')).toBeNull();
    });
  });

  // The catch-all From REWRITE is a different behaviour and stays opt-in: it
  // puts an address the user has NOT configured into From, and on a multi-user
  // domain that address can be a colleague's.
  it('does not rewrite From to a same-domain non-identity while the setting is off', () => {
    render(<EmailComposer mode="reply" replyTo={RECEIVED_CATCH_ALL} />);
    expect(screen.queryByDisplayValue('colleague@example.com')).toBeNull();
    expect(identitySelect().value).toBe('id-me');
  });

  // A forward introduces the rewritten From to a recipient the user just
  // typed, who has no way to tell it is not really from that person - so
  // forwards never take the rewrite, even when it is enabled.
  // Control: the opt-in path itself still works on a reply, so the two tests
  // above are proving the gate, not a broken resolver.
  it('rewrites From to the catch-all address on a reply when the setting is on', () => {
    setAutoSelect(true);
    try {
      render(<EmailComposer mode="reply" replyTo={RECEIVED_CATCH_ALL} />);
      expect(screen.getByDisplayValue('colleague@example.com')).toBeTruthy();
    } finally {
      setAutoSelect(false);
    }
  });

  // #2699 review regression: the automatic From pick must not switch the
  // auto-applied catch-all override back on after the user turned it off.
  it('keeps the catch-all From override off after the user turns it off', () => {
    setAutoSelect(true);
    try {
      render(<EmailComposer mode="reply" replyTo={RECEIVED_CATCH_ALL} />);
      expect(screen.getByDisplayValue('colleague@example.com')).toBeTruthy();
      fireEvent.click(screen.getByTitle('from_override.toggle_tooltip'));
      expect(screen.queryByDisplayValue('colleague@example.com')).toBeNull();
      expect(identitySelect().value).toBe('id-me');
    } finally {
      setAutoSelect(false);
    }
  });

  // #1353: a GitHub notification names the repo in To; the catch-all alias
  // it went to is only in Delivered-To.
  it('rewrites From to the catch-all address the message was delivered to', () => {
    setAutoSelect(true);
    try {
      render(<EmailComposer mode="reply" replyTo={{
        from: [{ email: 'notifications@github.com', name: 'GitHub' }],
        to: [{ email: 'repo@noreply.github.com', name: 'owner/repo' }],
        deliveredTo: ['github@example.com'],
        subject: 'New issue',
      }} />);
      expect(screen.getByDisplayValue('github@example.com')).toBeTruthy();
    } finally {
      setAutoSelect(false);
    }
  });

  it('replies from an identity in Delivered-To while the setting is off', () => {
    render(<EmailComposer mode="reply" replyTo={{
      from: [{ email: 'bob@other.com', name: 'Bob' }],
      to: [{ email: 'list@lists.other.com', name: 'List' }],
      deliveredTo: ['info@example.com'],
      subject: 'List mail',
    }} />);
    expect(identitySelect().value).toBe('id-info');
  });

  // #1000: on a domain whose other addresses are distribution lists rather
  // than catch-all aliases, the setting can stay on but limited to configured
  // identities, so a reply to list@ gets no From override.
  it('does not rewrite From when matching is limited to exact addresses', () => {
    settings.setState({ autoSelectReplyIdentity: true, replyIdentityMatch: 'exact' });
    try {
      render(<EmailComposer mode="reply" replyTo={RECEIVED_CATCH_ALL} />);
      expect(screen.queryByDisplayValue('colleague@example.com')).toBeNull();
      expect(identitySelect().value).toBe('id-me');
    } finally {
      settings.setState({ autoSelectReplyIdentity: false, replyIdentityMatch: 'domain' });
    }
  });

  // The admin's custom From gate takes the rewrite away even when the user
  // asked for domain matching.
  it('does not rewrite From when the admin turned custom From off', () => {
    const setCustomFrom = (on: boolean) => usePolicyStore.setState((state) => ({
      policy: { ...state.policy, features: { ...state.policy.features, customFromEnabled: on } },
    }));
    setAutoSelect(true);
    setCustomFrom(false);
    try {
      render(<EmailComposer mode="reply" replyTo={RECEIVED_CATCH_ALL} />);
      expect(screen.queryByDisplayValue('colleague@example.com')).toBeNull();
      expect(identitySelect().value).toBe('id-me');
    } finally {
      setAutoSelect(false);
      setCustomFrom(true);
    }
  });

  it('never rewrites From on a forward, even with the setting on', () => {
    setAutoSelect(true);
    try {
      render(<EmailComposer mode="forward" replyTo={RECEIVED_CATCH_ALL} />);
      expect(screen.queryByDisplayValue('colleague@example.com')).toBeNull();
    } finally {
      setAutoSelect(false);
    }
  });

  // `composerClient` follows the selected identity, so auto-selecting an
  // identity from another connected account would send this forward's inherited
  // blobIds - and its autosaved draft - to a server that has never seen them.
  // The From dropdown still offers that identity for manual selection.
  it('never auto-selects an identity from another account', () => {
    proIdentities.enabled = true;
    proIdentities.allIdentities = [
      { id: 'local-1::id-me', email: 'me@example.com', name: 'Me' },
      { id: 'local-1::id-info', email: 'info@example.com', name: 'Info' },
      { id: 'local-2::id-pers', email: 'personal@elsewhere.net', name: 'Personal' },
    ];
    authStore.setState({ activeAccountId: 'local-1' });
    try {
      render(
        <EmailComposer
          mode="forward"
          replyTo={{
            from: [{ email: 'bob@other.com', name: 'Bob' }],
            to: [{ email: 'personal@elsewhere.net', name: 'Personal' }],
            subject: 'Fwd',
          }}
        />,
      );
      expect(identitySelect().value).not.toBe('local-2::id-pers');
    } finally {
      proIdentities.enabled = false;
      proIdentities.allIdentities = [];
    }
  });

  // #1104: a message opened from the Unified Inbox, or from a non-active
  // account's folders, arrived on another connected account. Its blobIds and
  // thread live there, so that account's identities are the ones to use.
  describe('message held by another connected account', () => {
    const ALL = [
      { id: 'local-1::id-me', email: 'me@example.com', name: 'Me' },
      { id: 'local-1::id-info', email: 'info@example.com', name: 'Info' },
      { id: 'local-2::id-login', email: 'login@elsewhere.net', name: 'Login' },
      { id: 'local-2::id-alias', email: 'alias@elsewhere.net', name: 'Alias' },
    ];
    const TO_ALIAS = {
      from: [{ email: 'bob@other.com', name: 'Bob' }],
      to: [{ email: 'alias@elsewhere.net' }],
      subject: 'Hi',
    };
    const TO_LIST = {
      from: [{ email: 'bob@other.com', name: 'Bob' }],
      to: [{ email: 'list@lists.example.org' }],
      subject: 'Newsletter',
    };

    beforeEach(() => {
      proIdentities.enabled = true;
      proIdentities.allIdentities = ALL;
      authStore.setState({ activeAccountId: 'local-1' });
      // The active login's address is not its default identity (#507).
      accountStore.setState({
        accounts: [
          { id: 'local-1', email: 'info@example.com', isConnected: true },
          { id: 'local-2', email: 'login@elsewhere.net', isConnected: true },
        ],
      });
    });

    afterEach(() => {
      proIdentities.enabled = false;
      proIdentities.allIdentities = [];
      accountStore.setState({ accounts: [] });
    });

    it('replies from the address on that account that received it', () => {
      render(<EmailComposer mode="reply" replyTo={{ ...TO_ALIAS, accountId: 'local-2' }} />);
      expect(identitySelect().value).toBe('local-2::id-alias');
    });

    it('forwards from that account when none of its addresses received it', () => {
      render(<EmailComposer mode="forward" replyTo={{ ...TO_LIST, accountId: 'local-2' }} />);
      expect(identitySelect().value).toBe('local-2::id-login');
    });

    it('waits for that account\'s identities instead of keeping the default', () => {
      proIdentities.allIdentities = ALL.filter((i) => i.id.startsWith('local-1::'));
      const replyTo = { ...TO_ALIAS, accountId: 'local-2' };
      const { rerender } = render(<EmailComposer mode="reply" replyTo={replyTo} />);
      proIdentities.allIdentities = ALL;
      rerender(<EmailComposer mode="reply" replyTo={replyTo} />);
      expect(identitySelect().value).toBe('local-2::id-alias');
    });

    it('keeps the default identity for a message on the active account', () => {
      render(<EmailComposer mode="reply" replyTo={{ ...TO_LIST, accountId: 'local-1' }} />);
      expect(identitySelect().value).toBe('local-1::id-me');
    });

    // A shared folder's messages carry the owner's JMAP id, not a login.
    it('resolves on the active account when the id is not a connected login', () => {
      render(<EmailComposer mode="reply" replyTo={{ ...TO_ALIAS, to: [{ email: 'info@example.com' }], accountId: 'owner-jmap-id' }} />);
      expect(identitySelect().value).toBe('local-1::id-info');
    });

    // Mail one connected account sent to another was received by the second:
    // the reply goes back to the sender, from the address that received it.
    it('answers mail another connected account sent here like received mail', () => {
      render(
        <EmailComposer
          mode="reply"
          replyTo={{
            from: [{ email: 'login@elsewhere.net', name: 'Login' }],
            to: [{ email: 'info@example.com', name: 'Info' }],
            subject: 'Booking',
            accountId: 'local-1',
          }}
        />,
      );
      expect(toChips()).toEqual(['Login (login@elsewhere.net)']);
      expect(identitySelect().value).toBe('local-1::id-info');
    });
  });
});

// #803: identities load from the server after the app starts and aren't
// persisted. A reply-all opened before they arrive used to keep our own
// address in To, and nothing fixed it once they loaded.
describe('reply-all before identities have loaded', () => {
  const identityStore = useIdentityStore as unknown as {
    getState: () => { identities: unknown[] };
    setState: (p: Record<string, unknown>) => void;
  };
  let loaded: unknown[];

  beforeEach(() => {
    loaded = identityStore.getState().identities;
    identityStore.setState({ identities: [] });
  });

  afterEach(() => {
    identityStore.setState({ identities: loaded });
    accountStore.setState({ accounts: [] });
    authStore.setState({ activeAccountId: null });
  });

  it('drops our own address using the account address', () => {
    accountStore.setState({
      accounts: [{ id: 'local-1', email: 'me@example.com', username: 'me@example.com', isConnected: true }],
    });
    authStore.setState({ activeAccountId: 'local-1' });
    render(<EmailComposer mode="replyAll" replyTo={RECEIVED} />);
    expect(toChips()).toEqual(['Bob (bob@other.com)', 'Carol (carol@other.com)']);
  });

  it('drops our own address once the identities arrive', () => {
    const { rerender } = render(<EmailComposer mode="replyAll" replyTo={RECEIVED} />);
    expect(toChips()).toContain('Me (me@example.com)');
    identityStore.setState({ identities: loaded });
    rerender(<EmailComposer mode="replyAll" replyTo={RECEIVED} />);
    expect(toChips()).toEqual(['Bob (bob@other.com)', 'Carol (carol@other.com)']);
    expect(ccChips()).toEqual(['Dave (dave@other.com)']);
  });

  it('leaves the recipients alone once the user has changed them', () => {
    const { rerender } = render(<EmailComposer mode="replyAll" replyTo={RECEIVED} />);
    const carol = Array.from(screen.getByTestId('composer-to').querySelectorAll('[draggable]'))
      .find((el) => el.textContent?.includes('carol@other.com')) as HTMLElement;
    fireEvent.click(carol.querySelector('button') as HTMLElement);
    expect(toChips()).toEqual(['Bob (bob@other.com)', 'Me (me@example.com)']);
    identityStore.setState({ identities: loaded });
    rerender(<EmailComposer mode="replyAll" replyTo={RECEIVED} />);
    expect(toChips()).toEqual(['Bob (bob@other.com)', 'Me (me@example.com)']);
  });
});

describe('composer @-mention candidates', () => {
  const offered = () => editorProps.mentionCandidates.map((c) => `${c.label} <${c.email}>`);

  it('offers everyone a reply-all addresses, by first name', () => {
    render(<EmailComposer mode="replyAll" replyTo={RECEIVED} />);
    expect(offered()).toEqual(['Bob <bob@other.com>', 'Carol <carol@other.com>', 'Dave <dave@other.com>']);
  });

  // Naming a blind-copied recipient in the text would disclose them.
  it('never offers Bcc recipients', () => {
    render(
      <EmailComposer
        initialData={{
          to: 'Max Mustermann <max.mustermann@example.com>',
          cc: 'eva.weber@example.com',
          bcc: 'Geheim <geheim@example.com>',
          subject: '',
          body: '',
          showCc: true,
          showBcc: true,
          selectedIdentityId: null,
          subAddressTag: '',
          mode: 'compose',
          draftId: null,
        }}
      />
    );
    expect(offered()).toEqual(['Max <max.mustermann@example.com>', 'Eva <eva.weber@example.com>']);
  });
});

// #1694: a plugin picks the From of a reply after Bulwark made its own pick.
describe('composer reply identity picked by a plugin', () => {
  beforeEach(() => { setAutoSelect(false); replyIdentityPlugin.listening = true; });
  afterEach(() => { replyIdentityPlugin.listening = false; replyIdentityPlugin.ask = async () => null; });

  it("replies from the identity the plugin picked, told Bulwark's own pick", async () => {
    const ask = vi.fn(async () => 'id-me');
    replyIdentityPlugin.ask = ask;
    render(<EmailComposer mode="reply" replyTo={{ ...RECEIVED_SHARED, deliveredTo: ['info@example.com'] }} />);
    await waitFor(() => expect(identitySelect().value).toBe('id-me'));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'reply',
      identityId: 'id-info',
      source: expect.objectContaining({ deliveredTo: ['info@example.com'] }),
    }));
  });

  it('keeps the From the user picked by hand while the plugin was answering', async () => {
    let answer: (id: string) => void = () => {};
    replyIdentityPlugin.ask = () => new Promise((resolve) => { answer = resolve; });
    render(<EmailComposer mode="reply" replyTo={RECEIVED} />);
    fireEvent.change(identitySelect(), { target: { value: 'id-info' } });
    await act(async () => { answer('id-me'); });
    expect(identitySelect().value).toBe('id-info');
  });

  it('drops the catch-all From rewrite for the identity the plugin picked', async () => {
    setAutoSelect(true);
    replyIdentityPlugin.ask = async () => 'id-info';
    render(<EmailComposer mode="reply" replyTo={RECEIVED_CATCH_ALL} />);
    await waitFor(() => expect(identitySelect().value).toBe('id-info'));
    expect(screen.queryByDisplayValue('colleague@example.com')).toBeNull();
  });

  it('does not ask for a new message', () => {
    const ask = vi.fn(async () => 'id-info');
    replyIdentityPlugin.ask = ask;
    render(<EmailComposer mode="compose" />);
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('replying to a personal-to-shared message in a shared mailbox (#2194)', () => {
  beforeEach(() => setAutoSelect(true));

  it('answers from the shared mailbox when the user is in To and the mailbox in Cc (#2525)', async () => {
    render(
      <EmailComposer
        mode="reply"
        replyTo={{
          from: [{ name: 'Bob', email: 'bob@example.com' }],
          to: [{ name: 'Me', email: 'me@example.com' }],
          cc: [{ name: 'Info', email: 'info@example.com' }],
          subject: 'Team question',
          sharedMailboxEmail: 'info@example.com',
        }}
      />,
    );
    await waitFor(() => expect(identitySelect().value).toBe('id-info'));
  });

  it('replies from the shared mailbox to the personal sender when opened in the shared mailbox', async () => {
    render(
      <EmailComposer
        mode="reply"
        replyTo={{
          from: [{ name: 'Me', email: 'me@example.com' }],
          to: [{ name: 'Info', email: 'info@example.com' }],
          subject: 'Internal request',
          sharedMailboxEmail: 'info@example.com',
        }}
      />,
    );
    await waitFor(() => expect(identitySelect().value).toBe('id-info'));
    expect(screen.getByText('Me')).toBeTruthy();
    expect(screen.queryByText('info@example.com', { selector: 'span' })).toBeNull();
  });

  it('preserves self-sent direction when replying from personal Sent (no sharedMailboxEmail)', async () => {
    render(
      <EmailComposer
        mode="reply"
        replyTo={{
          from: [{ name: 'Me', email: 'me@example.com' }],
          to: [{ name: 'Info', email: 'info@example.com' }],
          subject: 'Internal request',
        }}
      />,
    );
    await waitFor(() => expect(identitySelect().value).toBe('id-me'));
    expect(screen.getByText('Info')).toBeTruthy();
  });
});

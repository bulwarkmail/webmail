import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import React from 'react';
import { EmailComposer, type ComposerDraftData } from '../email-composer';
import { useAuthStore } from '@/stores/auth-store';
import { usePolicyStore } from '@/stores/policy-store';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { DEFAULT_ORGANISATION_POLICY } from '@/lib/admin/organisation-policy';
import { LABEL_PRESETS } from '@/lib/classification/presets';
import * as availability from '@/lib/offline/availability';
import * as popout from '@/lib/popout/channel';
import { emailHooks } from '@/lib/plugin-hooks';
import { buildQuoteHeader } from '@/lib/quote-header';
import type { EmailTemplate } from '@/lib/template-types';

// What leaves the composer, recorded as it is: the message handed to onSend,
// the draft handed to createDraft, and the state handed to the next host on
// unmount. Escaping, signatures, quote headers and recipient formatting run
// for real; only the editor, the stores and the plugin frames are stand-ins.
// A refactoring that changes any of these snapshots changes what other
// people receive.

// The editor is a stand-in that shows what it was given: the body the
// composer built stays the body, as no keystroke changes it.
vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: ({ content }: { content: string }) =>
    React.createElement('div', { 'data-testid': 'rich-text-editor', 'data-html': content }),
}));
vi.mock('@/components/email/tag-picker', () => ({
  TagPicker: ({ onToggle }: { onToggle: (id: string) => void }) =>
    <button type="button" onClick={() => onToggle('red')}>Red tag</button>,
}));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/identity/sub-address-helper', () => ({ SubAddressHelper: () => null }));
const templatePicker = vi.hoisted(() => ({
  onSelect: null as null | ((template: EmailTemplate, values: Record<string, string>) => Promise<void> | void),
}));
vi.mock('@/components/templates/template-picker', () => ({
  TemplatePicker: ({ onSelect }: { onSelect: (template: EmailTemplate, values: Record<string, string>) => void }) => {
    templatePicker.onSelect = onSelect;
    return null;
  },
}));
vi.mock('@/components/templates/template-form', () => ({ TemplateForm: () => null }));
vi.mock('@/components/files/file-preview-modal', () => ({ FilePreviewModal: () => null }));
vi.mock('@/hooks/use-pro-multi-account-identities', async () => (await import('./helpers/composer-mocks')).oneLogin());

// Translations show their key and values, so a value that is left out or
// escaped differently shows in the snapshot.
vi.mock('next-intl', () => {
  const translate = (key: string, values?: Record<string, unknown>) =>
    values ? `${key}${JSON.stringify(values)}` : key;
  translate.raw = (key: string) => (key === 'placeholder_words' ? [] : key);
  translate.rich = translate;
  translate.has = () => true;
  return {
    useTranslations: () => translate,
    useLocale: () => 'en',
    useFormatter: () => ({ dateTime: (d: Date | string) => String(d), relativeTime: (d: Date | string) => String(d), number: (n: number) => String(n) }),
  };
});

// A fixed date string, whatever the machine's zone and locale.
vi.mock('@/lib/date-format', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/date-format')>()),
  formatDateTime: (date: Date | string) => `DATE(${typeof date === 'string' ? date : date.toISOString()})`,
}));

const settings = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  defaults: {
    timeFormat: '24h',
    plainTextMode: false,
    subAddressDelimiter: '+',
    autoSelectReplyIdentity: true,
    replyIdentityMatch: 'exact',
    attachmentReminderEnabled: false,
    attachmentReminderKeywords: [],
    emptySubjectWarningEnabled: false,
    placeholderWarningEnabled: false,
    sendConfirmation: false,
    sendDelaySeconds: 0,
    signaturePosition: 'below_quote',
    signatureNewMailEnabled: true,
    signatureReplyForwardEnabled: true,
    signatureSeparatorEnabled: true,
    requestReadReceiptDefault: false,
    requestDsnDefault: false,
    replyOnlyIdentities: [],
    externalContentPolicy: 'block',
    isSenderTrusted: () => false,
    explicitSettings: [],
    recipientMentionsEnabled: false,
    composeFontFamily: '',
    composeFontSize: '',
    addTrustedSender: () => {},
    trustedSendersAddressBook: null,
    updateSetting: () => {},
  } as Record<string, unknown>,
}));
settings.state = { ...settings.defaults };

vi.mock('@/stores/settings-store', () => {
  const hook = (sel?: (s: Record<string, unknown>) => unknown) =>
    typeof sel === 'function' ? sel(settings.state) : settings.state;
  hook.getState = () => settings.state;
  hook.setState = (p: Record<string, unknown>) => Object.assign(settings.state, p);
  hook.subscribe = () => () => {};
  // Other exports (bridges stores register at import) do nothing here.
  return new Proxy({ useSettingsStore: hook } as Record<string | symbol, unknown>, {
    get: (target, key) => (key in target ? target[key] : key === 'then' ? undefined : () => {}),
    has: () => true,
  });
});

vi.mock('@/stores/auth-store', async () => (await import('./helpers/composer-mocks')).authStore());

vi.mock('@/hooks/use-config', () => ({ getCachedConfig: () => ({ rememberMeEnabled: true }) }));

const ME = {
  id: 'id-me',
  email: 'me@example.com',
  name: 'Mé Ünïcode, Jr.',
  htmlSignature: '<p>Best,<br><b>Mé</b> &amp; "co"</p>',
  textSignature: 'Best,\nMé & "co"',
};
const TEAM = {
  id: 'id-team',
  email: 'team@example.com',
  name: 'Team',
  textSignature: 'The <team>',
  bcc: [{ name: 'Archive', email: 'archive@example.com' }],
};
const identities = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock('@/stores/identity-store', async () => (await import('./helpers/composer-mocks')).identityStore({ get identities() { return identities.list; } }));
vi.mock('@/stores/account-store', async () => (await import('./helpers/composer-mocks')).accountStore());

vi.mock('@/stores/contact-store', async () => (await import('./helpers/composer-mocks')).contactStore({
  sentMailboxId: null,
  collectSentRecipients: async () => {},
  getAutocomplete: () => [],
  getGroupRecipients: () => [],
  searchRecipients: async () => [],
}));

const toasts = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn() }));
vi.mock('@/stores/toast-store', () => ({
  toast: Object.assign(() => {}, { info: () => {}, error: toasts.error, success: () => {}, warning: toasts.warning }),
}));
vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));

// ─── Driving the composer ────────────────────────────────────────────────────

type OnSend = ReturnType<typeof vi.fn>;
const sendButton = () => screen.getAllByTestId('composer-send')[0] as HTMLButtonElement;

async function sent(onSend: OnSend): Promise<Record<string, unknown>> {
  fireEvent.click(sendButton());
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  const message = onSend.mock.calls[0][0] as Record<string, unknown>;
  // A fresh id per composer, for plugins.
  return { ...message, composerId: typeof message.composerId === 'string' ? '<composer id>' : message.composerId };
}

function draftClient() {
  const createDraft = vi.fn().mockResolvedValue('draft-new');
  useAuthStore.setState({
    client: {
      createDraft,
      getEmail: vi.fn().mockResolvedValue({ id: 'draft-new', attachments: [] }),
      getAccountId: () => 'jmap-A',
      hasDelayedSend: () => false,
      getMaxDelayedSend: () => 0,
      supportsSubmissionExtension: () => false,
      deleteEmail: vi.fn().mockResolvedValue(undefined),
    } as never,
    activeAccountId: 'acct-A',
  });
  return createDraft;
}

// For a send: the original's inline image comes back as a few bytes.
function sendClient() {
  useAuthStore.setState({
    client: {
      getAccountId: () => 'jmap-A',
      hasDelayedSend: () => false,
      getMaxDelayedSend: () => 0,
      supportsSubmissionExtension: () => false,
      fetchBlobArrayBuffer: vi.fn().mockResolvedValue(new Uint8Array([137, 80, 78, 71]).buffer),
    } as never,
    activeAccountId: 'acct-A',
  });
}

// Saves through Ctrl+S, which always saves what the composer holds.
async function savedDraft(createDraft: ReturnType<typeof vi.fn>) {
  fireEvent.keyDown(screen.getByTestId('email-composer'), { key: 's', ctrlKey: true });
  await waitFor(() => expect(createDraft).toHaveBeenCalledTimes(1));
  const [to, subject, body, cc, bcc, identityId, fromEmail, draftId, attachments, fromName, htmlBody, inReplyTo, references, options] = createDraft.mock.calls[0];
  return { to, subject, body, cc, bcc, identityId, fromEmail, draftId, attachments, fromName, htmlBody, inReplyTo, references, options };
}

const ORIGINAL = {
  from: [{ name: 'Zoë "Z" O\'Brien <boss>', email: 'zoe@example.org' }],
  to: [{ name: 'Mé Ünïcode, Jr.', email: 'me@example.com' }, { name: 'Doe, John', email: 'john@example.net' }],
  cc: [{ email: 'carol@example.org' }, { name: 'Me again', email: 'me@example.com' }],
  subject: 'Quarterly <numbers> & plans',
  body: 'Line one & <two>\nLine "three"',
  htmlBody: '<p>Line one &amp; &lt;two&gt;<br>Line "three"</p><img src="cid:logo@x">',
  receivedAt: '2026-03-04T05:06:07Z',
  messageId: '<orig@example.org>',
  references: ['<root@example.org>'],
  attachments: [
    { blobId: 'blob-report', name: 'Report Ü.pdf', type: 'application/pdf', size: 1234 },
    { blobId: 'blob-logo', name: 'logo.png', type: 'image/png', size: 99, cid: '<logo@x>', disposition: 'inline' },
  ],
  keywords: { '$label_red': true } as Record<string, boolean>,
};
const PLAIN_ORIGINAL = { ...ORIGINAL, htmlBody: undefined, attachments: [] };

beforeEach(() => {
  settings.state = { ...settings.defaults };
  identities.list = [ME, TEAM];
  templatePicker.onSelect = null;
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ client: null, activeAccountId: null });
  vi.clearAllMocks();
});

describe('a signature picture marked for embedding', () => {
  const LOGO = 'https://brand.example/logo.png';

  beforeEach(() => {
    sendClient();
    identities.list = [{ ...ME, htmlSignature: `<p>Best<img src="${LOGO}" class="bulwark-embed"></p>` }];
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  const serveImage = (status: number) => vi.stubGlobal('fetch', vi.fn(async () =>
    new Response(new Uint8Array([137, 80, 78, 71]), { status, headers: { 'Content-Type': 'image/png' } })));

  it('leaves the primary logo linked when replying as an alias without a signature', async () => {
    const logo = LOGO.replace('logo', 'primary');
    identities.list = [{ ...ME, htmlSignature: `<img src="${logo}" class="bulwark-embed">` }, { ...TEAM, textSignature: '' }];
    serveImage(200);
    const onSend = vi.fn();
    render(<EmailComposer mode="reply" replyTo={{ ...PLAIN_ORIGINAL, to: [{ email: TEAM.email }], cc: [] }} onSend={onSend} />);
    const message = await sent(onSend);
    expect(message.fromEmail).toBe(TEAM.email);
    expect(message.htmlBody).toContain(`src="${logo}"`);
    expect(message.htmlBody).not.toContain('bulwark-embed');
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['duplicate', 'unlisted', 'listed'])('uses the selected signature only for a matching From override (%s)', async kind => {
    const matches = kind === 'duplicate';
    const logo = LOGO.replace('logo', kind);
    const img = `<img src="${logo}" class="bulwark-embed">`;
    identities.list = [{ ...ME, id: 'first', htmlSignature: '' }, { ...ME, htmlSignature: img }];
    if (kind === 'listed') identities.list.push({ ...TEAM, htmlSignature: '<p>Team</p>' });
    serveImage(200);
    const onSend = vi.fn();
    render(<EmailComposer ownWindow={{}} initialData={{
      to: 'bob@example.com', cc: '', bcc: '', subject: 'Override', showCc: false, showBcc: false,
      selectedIdentityId: ME.id, subAddressTag: '', mode: 'compose', draftId: null,
      fromOverrideEnabled: true, fromOverrideEmail: matches ? ME.email : TEAM.email,
      body: `<p>Body</p><div data-signature-block-node>${img}</div>`,
    }} onSend={onSend} />);
    const message = await sent(onSend);
    expect(message.fromEmail).toBe(matches ? ME.email : TEAM.email);
    if (matches) expect(message.htmlBody).toContain('src="data:image/png');
    else {
      expect(fetch).not.toHaveBeenCalled();
      expect(message.htmlBody).toContain(logo);
      expect(message.htmlBody).not.toContain('bulwark-embed');
      expect(message.linkedSignatureImages).toEqual([logo]);
    }
  });

  it.each([
    { offline: false, taken: true },
    { offline: true, taken: true },
    { offline: false, taken: false },
  ])('keeps the plugin picture notice visible (offline $offline, main window $taken)', async ({ offline, taken }) => {
    const claimed = Promise.withResolvers<{ taken: boolean; flagged: boolean }>();
    const announce = vi.spyOn(popout, 'announceSentToMainWindow').mockReturnValue(claimed.promise);
    const unsubscribe = emailHooks.onComposeSend.register('sign', (() => false) as never);
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(!offline);
    const outbox = vi.spyOn(availability, 'keptCopyUsable').mockReturnValue(true);
    const onClose = vi.fn();
    try {
      serveImage(413);
      render(<EmailComposer mode="reply" replyTo={PLAIN_ORIGINAL} ownWindow={{}} onClose={onClose} />);
      fireEvent.click(sendButton());
      await waitFor(() => expect(announce).toHaveBeenCalled());
      expect(announce.mock.calls[0][0]).toMatchObject(offline
        ? { offlineSignedImages: true } : { linkedSignatureImages: [LOGO] });
      expect(onClose).not.toHaveBeenCalled();
      vi.useFakeTimers();
      await act(async () => claimed.resolve({ taken, flagged: false }));
      if (taken) expect(toasts.warning).not.toHaveBeenCalled();
      else {
        expect(toasts.warning).toHaveBeenCalledWith(expect.stringContaining('signature_images_not_embedded'),
          { message: LOGO, duration: popout.WARNING_READ_MS });
        await act(() => vi.advanceTimersByTimeAsync(popout.WARNING_READ_MS - 1));
        expect(onClose).not.toHaveBeenCalled();
        await act(() => vi.advanceTimersByTimeAsync(1));
      }
      expect(onClose).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      unsubscribe.dispose();
      announce.mockRestore();
      online.mockRestore();
      outbox.mockRestore();
    }
  });

  it('closes without saving a draft during the plugin picture notice', async () => {
    const createDraft = draftClient();
    const announce = vi.spyOn(popout, 'announceSentToMainWindow').mockResolvedValue({ taken: false, flagged: false });
    const handler = emailHooks.onComposeSend.register('sign', (() => false) as never);
    const onDraftKept = vi.fn();
    const onClose = vi.fn();
    try {
      serveImage(413);
      render(<EmailComposer ownWindow={{ onDraftKept }} onClose={onClose}
        prefill={{ to: ['bob@example.com'], subject: 'Notice' }} initialDraftText="Hello" />);
      fireEvent.click(sendButton());
      await waitFor(() => expect(toasts.warning).toHaveBeenCalled());
      fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: 'Edited notice' } });
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('composer-close'));
      await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
      expect(createDraft).not.toHaveBeenCalled();
      expect(onDraftKept).not.toHaveBeenCalled();
    } finally {
      handler.dispose();
      announce.mockRestore();
    }
  });

  it('hands the link notice to the composer window when a picture cannot load', async () => {
    serveImage(413);
    const onSend = vi.fn();
    render(<EmailComposer mode="reply" replyTo={PLAIN_ORIGINAL} ownWindow={{}} onSend={onSend} />);
    expect(await sent(onSend)).toMatchObject({ linkedSignatureImages: [LOGO] });
  });

  it('stops the picture request when the composer closes', async () => {
    const onSend = vi.fn();
    const pending = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('Closed')));
    }));
    vi.stubGlobal('fetch', pending);
    const view = render(<EmailComposer mode="reply" replyTo={PLAIN_ORIGINAL} onSend={onSend} />);
    fireEvent.click(sendButton());
    await waitFor(() => expect(pending).toHaveBeenCalled());
    view.unmount();
    expect(pending.mock.calls[0][1].signal?.aborted).toBe(true);
    expect(onSend).not.toHaveBeenCalled();
  });

  // Failing first: a fetched picture is kept for the messages after it.
  it('goes out as a link when it can not be fetched', async () => {
    serveImage(502);
    const onSend = vi.fn();
    render(<EmailComposer mode="reply" replyTo={PLAIN_ORIGINAL} onSend={onSend} />);
    const message = await sent(onSend);
    expect(message.htmlBody).toContain(`src="${LOGO}"`);
    expect(message.htmlBody).not.toContain('bulwark-embed');
  });

  it.each([
    ['in a new message, whose body holds the signature', { prefill: { to: ['bob@example.com'], subject: 'S' } }],
    ['in a reply, whose signature is added at send', { mode: 'reply' as const, replyTo: PLAIN_ORIGINAL }],
  ])('is in the message as sent %s', async (_, props) => {
    serveImage(200);
    const onSend = vi.fn();
    render(<EmailComposer {...props} onSend={onSend} />);
    const message = await sent(onSend);
    expect(message.htmlBody).toContain('src="data:image/png;base64,iVBORw=="');
    expect(message.htmlBody).not.toContain(` src="${LOGO}"`);
  });
});

// ─── What is sent ────────────────────────────────────────────────────────────

describe('what the composer sends', () => {
  beforeEach(sendClient);

  it('a new rich-text message with the signature and non-ASCII names', async () => {
    const onSend = vi.fn();
    render(
      <EmailComposer
        onSend={onSend}
        initialDraftText={'Hello <you> & "them"\nsecond line'}
        prefill={{ to: ['"Müller, Jürgen" <juergen@example.de>', 'Zoë <zoe@example.org>'], cc: ['Carol <carol@example.org>'], subject: 'Grüße & <tags>' }}
      />,
    );
    expect(await sent(onSend)).toMatchSnapshot();
  });

  it('refuses a quoted local part and an address with a non-ASCII domain', async () => {
    const onSend = vi.fn();
    render(<EmailComposer onSend={onSend} prefill={{ to: ['"john.doe"@example.com', 'Jürgen <jürgen@exämple.de>', 'ok@example.com'], subject: 'S' }} />);
    fireEvent.click(sendButton());
    await waitFor(() => expect(toasts.error).toHaveBeenCalled());
    expect(onSend).not.toHaveBeenCalled();
    expect(toasts.error.mock.calls).toMatchSnapshot();
  });

  it('a new plain-text message with the signature', async () => {
    settings.state.plainTextMode = true;
    const onSend = vi.fn();
    render(<EmailComposer onSend={onSend} initialDraftText={'Plain <text> & more'} prefill={{ to: ['bob@example.com'], subject: 'Plain' }} />);
    expect(await sent(onSend)).toMatchSnapshot();
  });

  it('a new message without a signature', async () => {
    settings.state.signatureNewMailEnabled = false;
    const onSend = vi.fn();
    render(<EmailComposer onSend={onSend} initialDraftText="No signature" prefill={{ to: ['bob@example.com'], subject: 'Unsigned' }} />);
    expect(await sent(onSend)).toMatchSnapshot();
  });

  it('a reply with the composer\'s own quote header, signature below the quote', async () => {
    const onSend = vi.fn();
    render(<EmailComposer mode="reply" replyTo={ORIGINAL} onSend={onSend} />);
    expect(await sent(onSend)).toMatchSnapshot();
  });

  it('a reply with the composer\'s own quote header, signature above the quote', async () => {
    settings.state.signaturePosition = 'above_quote';
    const onSend = vi.fn();
    render(<EmailComposer mode="reply" replyTo={ORIGINAL} onSend={onSend} />);
    expect(await sent(onSend)).toMatchSnapshot();
  });

  it('a reply to a plain-text original', async () => {
    const onSend = vi.fn();
    render(<EmailComposer mode="reply" replyTo={PLAIN_ORIGINAL} onSend={onSend} />);
    expect(await sent(onSend)).toMatchSnapshot();
  });

  it('a reply all with the quote header the mail page builds', async () => {
    const header = await buildQuoteHeader({
      mode: 'replyAll',
      email: ORIGINAL,
      newTo: [],
      newCc: [],
      locale: 'en',
      timeFormat: '24h',
      unknownLabel: 'unknown',
    });
    const onSend = vi.fn();
    render(
      <EmailComposer
        mode="replyAll"
        replyTo={{ ...ORIGINAL, quoteHeaderHtml: header.html, quoteHeaderText: header.text, quoteWrapInBlockquote: header.wrapInBlockquote }}
        onSend={onSend}
      />,
    );
    expect(await sent(onSend)).toMatchSnapshot();
  });

  it('a plain-text reply all', async () => {
    settings.state.plainTextMode = true;
    const onSend = vi.fn();
    render(<EmailComposer mode="replyAll" replyTo={ORIGINAL} onSend={onSend} />);
    expect(await sent(onSend)).toMatchSnapshot();
  });

  it('a forward with the original\'s attachments', async () => {
    const onSend = vi.fn();
    render(<EmailComposer mode="forward" replyTo={ORIGINAL} onSend={onSend} prefill={{ to: ['dave@example.com'] }} />);
    await waitFor(() => expect(screen.getByTestId('rich-text-editor').getAttribute('data-html')).toContain('data:image/png'));
    expect(await sent(onSend)).toMatchSnapshot();
  });

  it('a forward of a plain-text original', async () => {
    const onSend = vi.fn();
    render(<EmailComposer mode="forward" replyTo={PLAIN_ORIGINAL} onSend={onSend} prefill={{ to: ['dave@example.com'] }} />);
    expect(await sent(onSend)).toMatchSnapshot();
  });

  it('a plain-text forward', async () => {
    settings.state.plainTextMode = true;
    const onSend = vi.fn();
    render(<EmailComposer mode="forward" replyTo={ORIGINAL} onSend={onSend} prefill={{ to: ['dave@example.com'] }} />);
    expect(await sent(onSend)).toMatchSnapshot();
  });

  it('a forward as attachment', async () => {
    const onSend = vi.fn();
    render(
      <EmailComposer
        mode="forward"
        replyTo={{
          subject: ORIGINAL.subject,
          originalFrom: ORIGINAL.from,
          attachments: [{ blobId: 'blob-eml', name: 'Quarterly.eml', type: 'message/rfc822', size: 4321 }],
        }}
        onSend={onSend}
        prefill={{ to: ['dave@example.com'] }}
      />,
    );
    expect(await sent(onSend)).toMatchSnapshot();
  });

  it('a re-opened reply draft with its attachments, tags and threading', async () => {
    const onSend = vi.fn();
    const draft: ComposerDraftData = {
      to: '"Doe, John" <john@example.net>, zoe@example.org',
      cc: 'carol@example.org',
      bcc: 'Secret <secret@example.com>',
      subject: 'Re: Quarterly',
      body: '<p>Draft body &amp; text</p>',
      showCc: true,
      showBcc: true,
      selectedIdentityId: 'id-me',
      subAddressTag: '',
      mode: 'compose',
      draftId: 'draft-1',
      draftAccountId: 'shared-1',
      draftLocalAccountId: 'acct-A',
      attachments: [
        { blobId: 'part-1', name: 'a.txt', type: 'text/plain', size: 5 },
        { blobId: 'part-2', name: 'img.png', type: 'image/png', size: 6, cid: 'img@x', disposition: 'inline' },
      ],
      inReplyTo: ['<orig@example.org>'],
      references: ['<root@example.org>', '<orig@example.org>'],
      tags: ['red', 'blue'],
      priority: 'high',
      requestReadReceipt: true,
    };
    render(<EmailComposer initialData={draft} onSend={onSend} />);
    expect(await sent(onSend)).toMatchSnapshot();
  });

  it('a message from a sub-address of an identity with its own Bcc', async () => {
    const onSend = vi.fn();
    const draft: ComposerDraftData = {
      to: 'bob@example.com',
      cc: '',
      bcc: '',
      subject: 'Tagged',
      body: '<p>Body</p>',
      showCc: false,
      showBcc: false,
      selectedIdentityId: 'id-team',
      subAddressTag: 'news',
      mode: 'compose',
      draftId: null,
    };
    render(<EmailComposer initialData={draft} onSend={onSend} />);
    expect(await sent(onSend)).toMatchSnapshot();
  });

  it('a message with a From override', async () => {
    const onSend = vi.fn();
    const draft: ComposerDraftData = {
      to: 'bob@example.com',
      cc: '',
      bcc: '',
      subject: 'Override',
      body: '<p>Body</p>',
      showCc: false,
      showBcc: false,
      selectedIdentityId: 'id-me',
      subAddressTag: '',
      mode: 'compose',
      draftId: null,
      fromOverrideEnabled: true,
      fromOverrideEmail: 'alias@example.com',
      fromOverrideName: 'Alias "A"',
    };
    render(<EmailComposer initialData={draft} onSend={onSend} />);
    expect(await sent(onSend)).toMatchSnapshot();
  });

  it('a template applied to a new rich-text message', async () => {
    const onSend = vi.fn();
    render(<EmailComposer onSend={onSend} prefill={{ to: ['bob@example.com'] }} />);
    fireEvent.keyDown(window, { key: 't' });
    await waitFor(() => expect(templatePicker.onSelect).not.toBeNull());
    await act(async () => {
      await templatePicker.onSelect!({
        id: 'tpl-1',
        name: 'Hello',
        subject: 'Hi {{name}}',
        body: 'Dear {{name}},\nthanks & <bye>',
        placeholders: ['name'],
        isHTML: false,
        defaultRecipients: { cc: ['Team <team-list@example.com>'] },
      } as unknown as EmailTemplate, { name: 'Zoë & Co' });
    });
    expect(await sent(onSend)).toMatchSnapshot();
  });

  it('an HTML template applied to a new plain-text message', async () => {
    settings.state.plainTextMode = true;
    const onSend = vi.fn();
    render(<EmailComposer onSend={onSend} prefill={{ to: ['bob@example.com'] }} />);
    fireEvent.keyDown(window, { key: 't' });
    await waitFor(() => expect(templatePicker.onSelect).not.toBeNull());
    await act(async () => {
      await templatePicker.onSelect!({
        id: 'tpl-2',
        name: 'Html',
        subject: '',
        body: '<p>Hello <b>{{name}}</b></p><p>Second</p>',
        placeholders: ['name'],
        isHTML: true,
      } as unknown as EmailTemplate, { name: 'Ann' });
    });
    expect(await sent(onSend)).toMatchSnapshot();
  });
});

// ─── What is saved as a draft ────────────────────────────────────────────────

describe('what the composer saves as a draft', () => {
  it('a new rich-text message', async () => {
    const createDraft = draftClient();
    render(<EmailComposer initialDraftText="Draft <text>" prefill={{ to: ['"Doe, John" <john@example.net>'], subject: 'Draft' }} />);
    expect(await savedDraft(createDraft)).toMatchSnapshot();
  });

  it('a reply whose signature goes below the quote', async () => {
    const createDraft = draftClient();
    render(<EmailComposer mode="reply" replyTo={ORIGINAL} />);
    expect(await savedDraft(createDraft)).toMatchSnapshot();
  });

  it('a plain-text reply all', async () => {
    settings.state.plainTextMode = true;
    const createDraft = draftClient();
    render(<EmailComposer mode="replyAll" replyTo={PLAIN_ORIGINAL} />);
    expect(await savedDraft(createDraft)).toMatchSnapshot();
  });

  it('a re-opened draft, replacing its previous version', async () => {
    const createDraft = draftClient();
    render(
      <EmailComposer
        initialData={{
          to: 'bob@example.com', cc: '', bcc: 'Secret <secret@example.com>', subject: 'Again', body: '<p>Body</p>',
          showCc: false, showBcc: true, selectedIdentityId: 'id-team', subAddressTag: 'x', mode: 'compose',
          draftId: 'draft-1', draftAccountId: 'shared-1', draftLocalAccountId: 'acct-A', tags: ['red'], priority: 'low',
          attachments: [{ blobId: 'part-1', name: 'a.txt', type: 'text/plain', size: 5 }],
        }}
      />,
    );
    expect(await savedDraft(createDraft)).toMatchSnapshot();
  });
});

// ─── What the next host gets ─────────────────────────────────────────────────

describe('handing the composer over to another host', () => {
  it('hands its state over on unmount, and the next host sends the same message', async () => {
    const onSaveState = vi.fn();
    const first = render(
      <EmailComposer mode="reply" replyTo={ORIGINAL} onSaveState={onSaveState} sessionKey="s-1" />,
    );
    fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: 'Edited subject' } });
    first.unmount();
    expect(onSaveState).toHaveBeenCalledTimes(1);
    const handedOver = onSaveState.mock.calls[0][0] as ComposerDraftData;
    expect(handedOver).toMatchSnapshot('state');

    const onSend = vi.fn();
    render(<EmailComposer mode="reply" replyTo={ORIGINAL} initialData={handedOver} onSend={onSend} sessionKey="s-1" />);
    expect(await sent(onSend)).toMatchSnapshot('sent by the next host');
  });

  it('keeps a re-opened reply draft in its thread across the hand-over', async () => {
    const onSaveState = vi.fn();
    const draft: ComposerDraftData = {
      to: 'zoe@example.org',
      cc: '',
      bcc: '',
      subject: 'Re: Quarterly',
      body: '<p>Draft body</p>',
      showCc: false,
      showBcc: false,
      selectedIdentityId: 'id-me',
      subAddressTag: '',
      mode: 'compose',
      draftId: 'draft-1',
      inReplyTo: ['<orig@example.org>'],
      references: ['<root@example.org>', '<orig@example.org>'],
    };
    const first = render(<EmailComposer initialData={draft} onSaveState={onSaveState} sessionKey="s-2" />);
    fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: 'Re: Quarterly, edited' } });
    first.unmount();
    expect(onSaveState).toHaveBeenCalledTimes(1);
    const handedOver = onSaveState.mock.calls[0][0] as ComposerDraftData;
    expect(handedOver.inReplyTo).toEqual(['<orig@example.org>']);
    expect(handedOver.references).toEqual(['<root@example.org>', '<orig@example.org>']);

    const createDraft = draftClient();
    render(<EmailComposer initialData={handedOver} sessionKey="s-2" />);
    const saved = await savedDraft(createDraft);
    expect(saved.inReplyTo).toEqual(['<orig@example.org>']);
    expect(saved.references).toEqual(['<root@example.org>', '<orig@example.org>']);
  });
});

// ─── Which signature ─────────────────────────────────────────────────────────

describe('an identity whose HTML signature is blank', () => {
  const BLANK_HTML = { ...ME, htmlSignature: ' \n ', textSignature: 'Plain <sig>' };
  beforeEach(() => {
    sendClient();
    identities.list = [BLANK_HTML];
  });

  it.each([' <br> ', '<p></p>', '<div>&nbsp;</div>'])('uses text when %s is all the HTML contains', async (htmlSignature) => {
    identities.list = [{ ...BLANK_HTML, htmlSignature }];
    const onSend = vi.fn();
    render(<EmailComposer mode="reply" replyTo={PLAIN_ORIGINAL} onSend={onSend} />);
    const message = await sent(onSend);
    expect(message.htmlBody).toMatch(/<br><br>-- <br>Plain &lt;sig&gt;$/);
  });

  it('does not embed a delimiter for an empty paragraph', async () => {
    identities.list = [{ ...ME, htmlSignature: '<p><br></p>', textSignature: '' }];
    const onSend = vi.fn();
    render(<EmailComposer onSend={onSend} prefill={{ to: ['bob@example.com'] }} initialDraftText="Hi" />);
    const message = await sent(onSend);
    expect(message.htmlBody).not.toContain('data-signature-block');
    expect(message.body).toBe('Hi');
  });

  it('embeds its text signature in a new message', async () => {
    const onSend = vi.fn();
    render(<EmailComposer onSend={onSend} initialDraftText="Hi" prefill={{ to: ['bob@example.com'] }} />);
    const message = await sent(onSend);
    expect(message.htmlBody).toContain('<p data-signature-block="separator">-- </p><p>Plain &lt;sig&gt;</p><p data-signature-block="end"></p>');
  });
});

// ─── The quote header ────────────────────────────────────────────────────────

describe('a reply or forward whose host builds no quote header (a Pro tab)', () => {
  beforeEach(sendClient);

  // The header the mail page hands in, built with the composer's labels.
  const mailPageHeader = (mode: 'reply' | 'replyAll' | 'forward', email: typeof ORIGINAL | typeof PLAIN_ORIGINAL) => buildQuoteHeader({
    mode,
    email,
    newTo: [],
    newCc: [],
    locale: 'en',
    timeFormat: '24h',
    unknownLabel: 'unknown',
    labels: {
      formatReplyLine: (vars) => `reply_line${JSON.stringify(vars)}`,
      forwardedSeparator: 'forwarded_separator',
      fromLabel: 'from_label',
      dateLabel: 'date_label',
      subjectLabel: 'subject_label',
      toLabel: 'forward_to_label',
      ccLabel: 'forward_cc_label',
    },
  });

  it.each([
    ['reply', 'rich', ORIGINAL],
    ['reply', 'rich', PLAIN_ORIGINAL],
    ['reply', 'plain', PLAIN_ORIGINAL],
    ['forward', 'rich', ORIGINAL],
    ['forward', 'rich', PLAIN_ORIGINAL],
    ['forward', 'plain', ORIGINAL],
  ] as const)('sends a %s (%s text, %#) as the mail page does', async (mode, format, original) => {
    settings.state.plainTextMode = format === 'plain';
    const header = await mailPageHeader(mode, original);
    const prefill = mode === 'forward' ? { to: ['dave@example.com'] } : undefined;

    const fromMailPage = vi.fn();
    const first = render(
      <EmailComposer
        mode={mode}
        prefill={prefill}
        replyTo={{ ...original, quoteHeaderHtml: header.html, quoteHeaderText: header.text, quoteWrapInBlockquote: header.wrapInBlockquote }}
        onSend={fromMailPage}
      />,
    );
    const expected = await sent(fromMailPage);
    first.unmount();

    const fromTab = vi.fn();
    render(<EmailComposer mode={mode} prefill={prefill} replyTo={original} onSend={fromTab} />);
    const actual = await sent(fromTab);
    expect({ body: actual.body, htmlBody: actual.htmlBody }).toEqual({ body: expected.body, htmlBody: expected.htmlBody });
  });
});

// ─── Attachments across a hand-over ──────────────────────────────────────────

describe('a forward of a message marked as phishing', () => {
  it('keeps its files out of the desktop app\'s Edit in the next host too', () => {
    const onSaveState = vi.fn();
    const first = render(
      <EmailComposer mode="forward" replyTo={{ ...ORIGINAL, phishingMarked: true }} onSaveState={onSaveState} />,
    );
    fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: 'Look at this' } });
    first.unmount();
    const handedOver = onSaveState.mock.calls[0][0] as ComposerDraftData;
    expect(handedOver.attachments).toEqual([
      expect.objectContaining({ blobId: 'blob-report', editBlocked: true }),
    ]);
  });
});

describe('signature above the quote across format switches (#2094)', () => {
  beforeEach(() => {
    sendClient();
    settings.state.signaturePosition = 'above_quote';
  });

  function toggle() {
    if (!screen.queryByTestId('composer-format-toggle')) fireEvent.click(screen.getByTestId('composer-options-menu'));
    fireEvent.click(screen.getByTestId('composer-format-toggle'));
  }

  it.each(['replyAll', 'forward'] as const)('keeps the signature before the %s header and restores its marker', async mode => {
    const onSend = vi.fn();
    const header = mode === 'forward' ? 'forwarded_separator' : 'reply_line';
    const marker = mode === 'forward' ? 'data-forward-header' : 'data-reply-quote-start';
    render(<EmailComposer mode={mode} replyTo={ORIGINAL} prefill={{ to: ['bob@example.com'] }} initialDraftText="Answer" onSend={onSend} />);
    toggle();
    const plain = document.querySelector('textarea')!;
    expect(plain.value).toContain('Answer');
    expect(plain.value).toContain('Best,');
    expect(plain.value.indexOf('Best,')).toBeLessThan(plain.value.indexOf(header));
    fireEvent.change(plain, { target: { value: plain.value.replace('Answer', 'Edited') } });
    toggle();
    const html = (await sent(onSend)).htmlBody as string;
    expect(html).toContain('Edited');
    expect(html.match(/Best,/g)).toHaveLength(1);
    expect(html).toContain(marker);
    expect(html.indexOf('Best,')).toBeLessThan(html.indexOf(marker));
    expect(html.indexOf(marker)).toBeLessThan(html.indexOf('data-quoted-html'));
  });

  it('marks a plain original for folding without restoring an edited quote', async () => {
    settings.state.plainTextMode = true;
    const onSend = vi.fn();
    render(<EmailComposer mode="reply" replyTo={PLAIN_ORIGINAL} initialDraftText="Answer" onSend={onSend} />);
    const plain = document.querySelector('textarea')!;
    fireEvent.change(plain, { target: { value: plain.value.replace('Line one', 'Edited quote') } });
    toggle();
    const html = (await sent(onSend)).htmlBody as string;
    expect(html).toMatch(/Best,[\s\S]*data-reply-quote-start[^>]*>[^]*?<\/p><blockquote>/);
    expect(html).toContain('Edited quote');
  });
});

it('keeps the signature next to its delimiter in the text part without changing authored spacing', async () => {
  sendClient();
  const onSend = vi.fn();
  render(<EmailComposer onSend={onSend} initialDraftText={'Hello\n\n-- \n\nKeep this gap'} prefill={{ to: ['bob@example.com'] }} />);
  const message = await sent(onSend);
  expect(message.body).toContain('Hello\n\n-- \n\nKeep this gap');
  expect(message.body).toContain('Keep this gap\n\n-- \nBest,');
});

describe('draft save timing', () => {
  const change = (value: string) => fireEvent.change(screen.getByTestId('composer-subject'), { target: { value } });
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const reopened: ComposerDraftData = {
    to: 'bob@example.com', cc: '', bcc: '', showCc: false, showBcc: false, subject: 'Existing subject',
    body: '<p>Draft text</p>', mode: 'compose', draftId: 'old', draftLocalAccountId: 'acct-A', selectedIdentityId: 'id-me', subAddressTag: '',
  };

  function unsignedDraft() {
    identities.list = [ME, TEAM].map(({ id, name, email }) => ({ id, name, email }));
    return draftClient();
  }

  it('saves the full typing burst in a new tab before a quick reload', async () => {
    const save = unsignedDraft();
    render(<EmailComposer onOpenDraft={vi.fn()} />);
    change('F');
    await tick(50);
    change('Fresh');
    await tick(50);
    change('Fresh test reply');
    await tick(500);
    expect(save.mock.calls.at(-1)?.[1]).toBe('Fresh test reply');
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('gives a new compose tab a draft to reopen before the normal debounce', async () => {
    const save = unsignedDraft();
    const onOpenDraft = vi.fn();
    render(<EmailComposer onOpenDraft={onOpenDraft} />);
    change('First words');
    await tick(300);
    expect(onOpenDraft).toHaveBeenCalledWith(expect.objectContaining({ draftId: 'draft-new' }));
    change('More words');
    await tick(100);
    expect(save).toHaveBeenCalledTimes(1);
    await tick(300);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('saves the identity picked during debounce and tells the plugin and next host the same identity', async () => {
    const save = unsignedDraft();
    const onSaveState = vi.fn();
    const emit = vi.spyOn(emailHooks.onDraftChange, 'emit');
    try {
      const view = render(<EmailComposer initialData={reopened} onSaveState={onSaveState} />);
      change('Edited');
      await tick(500);
      fireEvent.change(screen.getByTestId('composer-from'), { target: { value: TEAM.id } });
      await tick(4000);
      view.unmount();
      expect(save).toHaveBeenCalledTimes(1);
      expect.soft(save.mock.calls[0].slice(5, 8)).toEqual([TEAM.id, TEAM.email, 'old']);
      expect.soft(save.mock.calls[0][9]).toBe(TEAM.name);
      expect.soft(emit).toHaveBeenLastCalledWith(expect.objectContaining({ identityId: TEAM.id }));
      expect(onSaveState).toHaveBeenCalledWith(expect.objectContaining({
        selectedIdentityId: TEAM.id, draftId: 'draft-new', subject: 'Edited', unsaved: false,
      }));
    } finally {
      emit.mockRestore();
    }
  });

  it('schedules a save for just an identity pick and tracks the pending edit on handoff', async () => {
    const save = unsignedDraft();
    const onSaveState = vi.fn();
    const view = render(<EmailComposer initialData={reopened} onSaveState={onSaveState} />);
    fireEvent.change(screen.getByTestId('composer-from'), { target: { value: TEAM.id } });
    await tick(2000);
    expect.soft(save).toHaveBeenCalledTimes(1);
    expect.soft(save.mock.calls[0]?.[5]).toBe(TEAM.id);
    fireEvent.change(screen.getByTestId('composer-from'), { target: { value: ME.id } });
    view.unmount();
    expect(onSaveState).toHaveBeenCalledWith(expect.objectContaining({ selectedIdentityId: ME.id, unsaved: true }));
  });

  it('saves the latest From override and saves again for only its display name', async () => {
    const save = unsignedDraft();
    const onSaveState = vi.fn();
    const view = render(<EmailComposer initialData={{
      ...reopened, fromOverrideEnabled: true, fromOverrideEmail: 'first@example.org', fromOverrideName: 'First',
    }} onSaveState={onSaveState} />);
    change('Edited');
    await tick(500);
    fireEvent.change(screen.getByLabelText('from_override.email_label'), { target: { value: 'second@example.org' } });
    await tick(2000);
    expect.soft(save.mock.calls[0]?.[6]).toBe('second@example.org');
    fireEvent.change(screen.getByLabelText('from_override.name_label'), { target: { value: 'Second' } });
    await tick(2000);
    expect.soft(save).toHaveBeenCalledTimes(2);
    expect.soft(save.mock.calls[1]?.[9]).toBe('Second');
    view.unmount();
    expect(onSaveState).toHaveBeenCalledWith(expect.objectContaining({
      fromOverrideEmail: 'second@example.org', fromOverrideName: 'Second', unsaved: false,
    }));
  });

  // review-composer-3 finding 8.
  it('writes nothing when the opening identity is picked again before the first save', async () => {
    const save = unsignedDraft();
    render(<EmailComposer initialData={reopened} />);
    fireEvent.change(screen.getByTestId('composer-from'), { target: { value: TEAM.id } });
    fireEvent.change(screen.getByTestId('composer-from'), { target: { value: ME.id } });
    await tick(20_000);
    expect(save).not.toHaveBeenCalled();
  });

  // review-composer-3 finding 7.
  it('saves a custom sender turned on again right before closing', async () => {
    const save = unsignedDraft();
    const onClose = vi.fn();
    const requestCloseRef = { current: null as null | (() => void) };
    render(<EmailComposer initialData={{
      ...reopened, fromOverrideEnabled: true, fromOverrideEmail: 'other@example.org', fromOverrideName: 'Other',
    }} onClose={onClose} requestCloseRef={requestCloseRef} />);
    fireEvent.click(screen.getByTitle('from_override.toggle_tooltip'));
    await tick(2000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][6]).toBe(ME.email);
    fireEvent.change(screen.getByTestId('composer-from'), { target: { value: '__edit_sender' } });
    expect(screen.getByLabelText('from_override.email_label')).toHaveValue('other@example.org');
    act(() => requestCloseRef.current?.());
    await tick(0);
    expect(onClose).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][6]).toBe('other@example.org');
    expect(save.mock.calls[1][7]).toBe('draft-new');
  });

  it('reads the latest edit and replacement id when a queued save starts', async () => {
    let finish!: (id: string) => void;
    const save = unsignedDraft().mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
    const onSaveState = vi.fn();
    const view = render(<EmailComposer initialData={reopened} onSaveState={onSaveState} />);
    change('First');
    await tick(2000);
    change('Queued');
    await tick(2000);
    expect(save).toHaveBeenCalledTimes(1);
    change('Latest');
    fireEvent.change(screen.getByTestId('composer-from'), { target: { value: TEAM.id } });
    await act(async () => { finish('first-id'); });
    await tick(0);
    expect(save).toHaveBeenCalledTimes(2);
    expect.soft(save.mock.calls[1][1]).toBe('Latest');
    expect.soft(save.mock.calls[1].slice(5, 8)).toEqual([TEAM.id, TEAM.email, 'first-id']);
    view.unmount();
    expect(onSaveState).toHaveBeenCalledWith(expect.objectContaining({
      subject: 'Latest', selectedIdentityId: TEAM.id, draftId: 'draft-new', unsaved: false,
    }));
  });

  function pickOption(id: string) {
    if (!screen.queryByTestId(id)) fireEvent.click(screen.getByTestId('composer-options-menu'));
    fireEvent.click(screen.getByTestId(id));
  }

  it('saves a tag picked after autosave and sends the same keywords for rescue', async () => {
    const save = unsignedDraft();
    const rescueDraft = vi.fn(() => true);
    render(<EmailComposer initialData={reopened} ownWindow={{ rescueDraft }} />);
    change('Edited');
    await tick(2000);
    fireEvent.click(screen.getByTestId('composer-tags-menu'));
    fireEvent.click(screen.getByText('Red tag'));
    await tick(2000);
    expect.soft(save).toHaveBeenCalledTimes(2);
    expect.soft(save.mock.calls[1]?.[13]?.keywords).toEqual(['$label:red']);
    change('Unsaved');
    fireEvent(window, new Event('beforeunload', { cancelable: true }));
    expect(rescueDraft).toHaveBeenCalledWith(expect.objectContaining({
      options: expect.objectContaining({ keywords: ['$label:red'] }),
      state: expect.objectContaining({ tags: ['red'] }),
    }));
  });

  it('saves just a classification change after an earlier save', async () => {
    const save = unsignedDraft();
    const previous = usePolicyStore.getState();
    const labels = { ...DEFAULT_ORGANISATION_POLICY.labels, list: LABEL_PRESETS[0].list, defaultId: 'public' };
    usePolicyStore.setState({
      loaded: true,
      policy: { ...DEFAULT_POLICY, organisation: { ...DEFAULT_ORGANISATION_POLICY, labels } },
    });
    try {
      const view = render(<EmailComposer initialData={reopened} />);
      change('Edited');
      await tick(2000);
      expect(save.mock.calls[0][13].classification).toBe('public');
      pickOption('composer-options-label-confidential');
      await tick(2000);
      expect.soft(save).toHaveBeenCalledTimes(2);
      expect(save.mock.calls[1]?.[13].classification).toBe('confidential');
      view.unmount();
    } finally {
      usePolicyStore.setState(previous);
    }
  });

  it('saves priority when it returns to the opening value after a replacement', async () => {
    const save = unsignedDraft();
    const onSaveState = vi.fn();
    const view = render(<EmailComposer initialData={reopened} onSaveState={onSaveState} />);
    pickOption('composer-priority-high');
    await tick(2000);
    expect(save.mock.calls[0][13].priority).toBe('high');
    pickOption('composer-priority-normal');
    await tick(2000);
    expect.soft(save).toHaveBeenCalledTimes(2);
    expect.soft(save.mock.calls[1]?.[13].priority).toBe('normal');
    view.unmount();
    expect(onSaveState).toHaveBeenCalledWith(expect.objectContaining({ priority: 'normal', unsaved: false }));
  });

  it('hands off the replaced draft id even if the host unmounts immediately on save', async () => {
    const save = unsignedDraft();
    const onSaveState = vi.fn();
    const view = render(<EmailComposer initialData={reopened} onSaveState={onSaveState}
      ownWindow={{ onDraftSaved: () => view.unmount() }} />);
    change('Edited');
    await tick(2000);
    expect(save).toHaveBeenCalledOnce();
    expect(onSaveState).toHaveBeenCalledWith(expect.objectContaining({
      subject: 'Edited', draftId: 'draft-new', draftLocalAccountId: 'acct-A', unsaved: false,
    }));
  });

  it('saves two seconds after the last edit and replaces the id from the preceding save', async () => {
    const save = draftClient().mockResolvedValueOnce('first').mockResolvedValueOnce('second');
    const onSaveState = vi.fn();
    const view = render(<EmailComposer onSaveState={onSaveState} />);
    change('one');
    await tick(1900);
    change('two');
    await tick(1999);
    expect(save).not.toHaveBeenCalled();
    await tick(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][1]).toBe('two');
    change('three');
    await tick(2000);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][7]).toBe('first');
    view.unmount();
    expect(onSaveState).toHaveBeenCalledWith(expect.objectContaining({ draftId: 'second', subject: 'three' }));
  });

  it('hands pending edits to the next host on unmount and cancels the server timer', async () => {
    const save = draftClient();
    const onSaveState = vi.fn();
    const view = render(<EmailComposer onSaveState={onSaveState} />);
    change('pending');
    await tick(1999);
    view.unmount();
    expect(onSaveState).toHaveBeenCalledWith(expect.objectContaining({ subject: 'pending', unsaved: true }));
    await tick(3000);
    expect(save).not.toHaveBeenCalled();
  });

  it('hands off the unsaved pop-out draft with its latest id before unload', async () => {
    const save = draftClient();
    const rescueDraft = vi.fn(() => true);
    const view = render(<EmailComposer ownWindow={{ rescueDraft }} />);
    change('save');
    await tick(2000);
    change('rescue');
    const event = new Event('beforeunload', { cancelable: true });
    fireEvent(window, event);
    expect(event.defaultPrevented).toBe(false);
    expect(rescueDraft).toHaveBeenCalledWith(expect.objectContaining({ subject: 'rescue', draftId: 'draft-new' }));
    view.unmount();
    await tick(2000);
    expect(save).toHaveBeenCalledTimes(1);
  });
});

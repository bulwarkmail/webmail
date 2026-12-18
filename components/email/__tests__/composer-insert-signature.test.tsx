import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import React from 'react';
import type { Editor } from '@tiptap/core';
import { EmailComposer } from '../email-composer';
import { useSettingsStore } from '@/stores/settings-store';
import { useIdentityStore } from '@/stores/identity-store';

// The real composer around the real editor: Signature in the bottom bar puts
// the signature into a message that has none and gets none when it is sent.

vi.mock('@/components/ui/avatar', () => ({ Avatar: () => null }));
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
  hook.subscribe = () => () => {};
  return { useAuthStore: hook };
});

vi.mock('@/stores/identity-store', () => {
  const state = {
    identities: [{ id: 'id-me', email: 'me@example.com', name: 'Me', htmlSignature: '<p>Cheers, Me</p>' }],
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
    recipientMentionsEnabled: false,
    sendDelaySeconds: 0,
    signaturePosition: 'above_quote',
    signatureNewMailEnabled: true,
    signatureReplyForwardEnabled: true,
    signatureSeparatorEnabled: false,
    requestReadReceiptDefault: false,
    externalContentPolicy: 'block',
    isSenderTrusted: () => false,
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
    onTemplateCreate: { size: 0, emit: async () => {} },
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

vi.mock('@/lib/email-threading', () => ({
  computeReplyThreadingHeaders: () => ({ inReplyTo: [], references: [] }),
}));
vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));

// ─── Tests ────────────────────────────────────────────────────────────────────

const REPLY_TO = {
  from: [{ email: 'bob@example.com', name: 'Bob' }],
  to: [{ email: 'me@example.com', name: 'Me' }],
  subject: 'Lunch',
  htmlBody: '<p>Original message</p>',
  receivedAt: '2026-01-01T10:00:00.000Z',
};
const ME = { id: 'id-me', email: 'me@example.com', name: 'Me', htmlSignature: '<p>Cheers, Me</p>' };

const nextFrame = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

async function openComposer(props: React.ComponentProps<typeof EmailComposer>) {
  render(<EmailComposer {...props} />);
  const dom = await waitFor(() => {
    const el = document.querySelector('.ProseMirror') as (HTMLElement & { editor?: Editor }) | null;
    expect(el?.editor).toBeTruthy();
    return el!;
  });
  await nextFrame();
  return dom.editor!;
}

async function openPlain(props: React.ComponentProps<typeof EmailComposer>) {
  render(<EmailComposer {...props} />);
  return waitFor(() => {
    const el = document.querySelector('textarea');
    expect(el).toBeTruthy();
    return el as HTMLTextAreaElement;
  });
}

const button = () => screen.queryByTestId('composer-insert-signature');

/** Top-level blocks as text, so the order of text, signature and quote shows. */
const blocks = (editor: Editor) => {
  const out: string[] = [];
  editor.state.doc.forEach((node) => {
    if (node.type.name === 'quotedHtml') out.push(`[quote:${new DOMParser().parseFromString(node.attrs.html as string, 'text/html').body.textContent}]`);
    else if (node.type.name === 'signatureBlock') out.push('[signature]');
    else if (node.textContent) out.push(node.textContent);
  });
  return out;
};

describe('Signature in the composer bar', () => {
  const range = Range.prototype as unknown as Record<string, unknown>;
  const doc = document as unknown as Record<string, unknown>;
  beforeAll(() => {
    range.getClientRects = () => [];
    range.getBoundingClientRect = () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 });
    doc.elementFromPoint = () => null;
  });
  afterAll(() => {
    delete range.getClientRects;
    delete range.getBoundingClientRect;
    delete doc.elementFromPoint;
  });
  afterEach(() => {
    useSettingsStore.setState({
      signaturePosition: 'above_quote', plainTextMode: false,
      signatureNewMailEnabled: true, signatureReplyForwardEnabled: true,
    });
    (useIdentityStore as unknown as { setState: (p: unknown) => void }).setState({ identities: [ME] });
  });

  const divider = '---------- Forwarded message ----------';
  const replyLine = 'On Tuesday, Bob wrote:';
  const messages = [
    { mode: 'forward', header: divider, nested: false },
    { mode: 'forward', header: divider, nested: true },
    { mode: 'reply', header: replyLine, nested: false },
    { mode: 'replyAll', header: replyLine, nested: false },
  ] as const;

  function switchFormat() {
    if (!screen.queryByTestId('composer-format-toggle')) fireEvent.click(screen.getByTestId('composer-options-menu'));
    fireEvent.click(screen.getByTestId('composer-format-toggle'));
  }

  // Two round trips: the first is checked on its way, the second on top of it.
  it.each(messages.flatMap(message => [false, true].map(signed => ({ ...message, signed }))))(
    'keeps pasted headers in $mode after switching formats twice (signed $signed, nested $nested)', async ({
    mode, header, nested, signed,
  }) => {
    useSettingsStore.setState({ signatureReplyForwardEnabled: signed });
    const onSend = vi.fn();
    const intro = 'Intro\n\n' + header + '\n\nPLEASE KEEP THIS';
    await openComposer({
      mode, onSend, initialDraftText: intro, prefill: { to: ['bob@example.com'] },
      replyTo: {
        ...REPLY_TO,
        quoteHeaderHtml: '<p>' + header + '<br></p>',
        quoteHeaderText: header,
        htmlBody: REPLY_TO.htmlBody + (nested ? '<p>' + divider + '</p><p>Nested message</p>' : ''),
      },
    });

    const check = (part: string) => {
      expect.soft(part).toContain('Intro');
      expect.soft(part).toContain('PLEASE KEEP THIS');
      expect.soft(part.split(header)).toHaveLength(nested ? 4 : 3);
      expect.soft(part.indexOf(header)).toBeLessThan(part.indexOf('PLEASE KEEP THIS'));
      const realHeader = part.indexOf(header, part.indexOf(header) + header.length);
      expect.soft(realHeader).toBeGreaterThan(part.indexOf('PLEASE KEEP THIS'));
      expect.soft(part.indexOf('Original message')).toBeGreaterThan(realHeader);
      if (nested) expect.soft(part.indexOf('Nested message')).toBeGreaterThan(part.lastIndexOf(header));
      expect.soft(part.split('Cheers, Me')).toHaveLength(signed ? 2 : 1);
      if (signed) {
        expect.soft(part.indexOf('Cheers, Me')).toBeGreaterThan(part.indexOf('PLEASE KEEP THIS'));
        expect.soft(part.indexOf('Cheers, Me')).toBeLessThan(realHeader);
      }
    };
    for (let i = 0; i < 2; i++) {
      switchFormat();
      check(document.querySelector('textarea')!.value);
      switchFormat();
      await waitFor(() => expect(document.querySelector('.ProseMirror')).toBeTruthy());
      await nextFrame();
    }
    fireEvent.click(screen.getAllByTestId('composer-send')[0]);
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const { body, htmlBody } = onSend.mock.calls[0][0];
    check(body);
    check(htmlBody);
    expect(htmlBody).toContain('data-quoted-html');
  });

  it('is not offered while the message carries the signature', async () => {
    const editor = await openComposer({ mode: 'compose' });
    expect(blocks(editor)).toEqual(['[signature]']);
    expect(button()).toBeNull();
  });

  it('puts the signature into a new message written with automatic signatures off', async () => {
    useSettingsStore.setState({ signatureNewMailEnabled: false });
    const editor = await openComposer({ mode: 'compose' });
    act(() => { editor.view.dispatch(editor.state.tr.insertText('Hello Bob')); });
    expect(blocks(editor)).toEqual(['Hello Bob']);

    fireEvent.click(button()!);
    await nextFrame();

    expect(blocks(editor)).toEqual(['Hello Bob', '[signature]']);
    // The caret is back in the user's text, above the signature.
    expect(editor.state.selection.$from.parent.textContent).toBe('Hello Bob');
    await waitFor(() => expect(button()).toBeNull());
  });

  it('brings back a signature deleted from the text', async () => {
    const editor = await openComposer({ mode: 'compose' });
    act(() => { editor.commands.setContent('<p>Hello Bob</p>', { emitUpdate: true }); });
    const insert = await waitFor(() => { expect(button()).not.toBeNull(); return button()!; });

    fireEvent.click(insert);
    await nextFrame();

    expect(blocks(editor)).toEqual(['Hello Bob', '[signature]']);
  });

  it('puts it above the quote of a reply when the signature goes there', async () => {
    useSettingsStore.setState({ signatureReplyForwardEnabled: false });
    const editor = await openComposer({ mode: 'reply', replyTo: REPLY_TO });
    act(() => { editor.view.dispatch(editor.state.tr.insertText('Hello Bob')); });
    expect(blocks(editor)).toEqual(['Hello Bob', 'reply_line', '[quote:Original message]']);

    fireEvent.click(button()!);
    await nextFrame();

    expect(blocks(editor)).toEqual(['Hello Bob', '[signature]', 'reply_line', '[quote:Original message]']);
    await waitFor(() => expect(button()).toBeNull());
  });

  it('puts it under the quote when the signature goes below', async () => {
    useSettingsStore.setState({ signatureReplyForwardEnabled: false, signaturePosition: 'below_quote' });
    const editor = await openComposer({ mode: 'reply', replyTo: REPLY_TO });
    act(() => { editor.view.dispatch(editor.state.tr.insertText('Hello Bob')); });

    fireEvent.click(button()!);
    await nextFrame();

    expect(blocks(editor)).toEqual(['Hello Bob', 'reply_line', '[quote:Original message]', '[signature]']);
  });

  it('is not offered on a reply that gets its signature when it is sent', async () => {
    useSettingsStore.setState({ signaturePosition: 'below_quote' });
    const editor = await openComposer({ mode: 'reply', replyTo: REPLY_TO });
    expect(blocks(editor)).toEqual(['reply_line', '[quote:Original message]']);
    expect(button()).toBeNull();
  });

  it('is not offered for an address without a signature', async () => {
    useSettingsStore.setState({ signatureNewMailEnabled: false });
    (useIdentityStore as unknown as { setState: (p: unknown) => void }).setState({ identities: [{ ...ME, htmlSignature: '' }] });
    await openComposer({ mode: 'compose' });
    expect(button()).toBeNull();
  });

  it('ends a plain text message with the signature', async () => {
    useSettingsStore.setState({ plainTextMode: true, signatureNewMailEnabled: false });
    const textarea = await openPlain({ mode: 'compose' });
    fireEvent.change(textarea, { target: { value: 'Hello Bob' } });

    fireEvent.click(button()!);

    expect(textarea.value).toBe('Hello Bob\n\nCheers, Me');
    expect(button()).toBeNull();
  });

  // #2130: a forward of the user's own mail that ends with their closing
  // counted as signed in plain text, and went out without the signature.
  it('signs a plain text forward of a mail that ends with the same closing', async () => {
    useSettingsStore.setState({ plainTextMode: true, signaturePosition: 'below_quote' });
    const onSend = vi.fn();
    const own = { ...REPLY_TO, from: [{ email: 'me@example.com', name: 'Me' }], htmlBody: undefined, body: 'Numbers attached.\n\nCheers, Me' };
    const textarea = await openPlain({ mode: 'forward', replyTo: own, onSend, prefill: { to: ['bob@example.com'] } });
    expect(textarea.value.endsWith('Cheers, Me')).toBe(true);
    fireEvent.click(screen.getAllByTestId('composer-send')[0]);
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0][0].body.endsWith('Cheers, Me\n\nCheers, Me')).toBe(true);
  });

  it('puts it above the quote header of a plain text reply, once', async () => {
    useSettingsStore.setState({ plainTextMode: true, signatureReplyForwardEnabled: false });
    const textarea = await openPlain({ mode: 'reply', replyTo: REPLY_TO });
    fireEvent.change(textarea, { target: { value: `Hello Bob${textarea.value}` } });

    fireEvent.click(button()!);

    expect(textarea.value).toBe('Hello Bob\n\nCheers, Me\n\nreply_line\n\n> Original message');
    expect(button()).toBeNull();
  });
});

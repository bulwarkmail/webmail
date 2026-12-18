import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { useState } from 'react';
import { EmailComposer } from '../email-composer';
import { useAuthStore } from '@/stores/auth-store';
import { RequestNotSentError, RequestTimeoutError } from '@/lib/jmap/core/errors';

// ─── Heavy component mocks (mirrors reply-addressing.test.tsx) ────────────────

const editorKeyDown = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());

vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: () => React.createElement('div', {
    'data-testid': 'rich-text-editor',
    onKeyDown: (event: React.KeyboardEvent) => {
      if (!event.defaultPrevented) editorKeyDown();
    },
  }),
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
    trustedSendersAddressBook: null,
    updateSetting: (...args: unknown[]) => updateSetting(...args),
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

// A part that hands the composer a client leaves it for the next one otherwise.
afterEach(() => { useAuthStore.setState({ client: null }); });

describe('schedule presets', () => {
  // Scheduling only offered a raw date-time field.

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

  describe('schedule send presets', () => {
    beforeEach(() => {
      toastError.mockClear();
      useAuthStore.setState({
        client: { hasDelayedSend: () => true, getMaxDelayedSend: () => 30 * 86400, createDraft: vi.fn() } as never,
      });
    });

    it('schedules tomorrow at 8:00 with one click', async () => {
      const onSend = vi.fn();
      render(<EmailComposer initialData={DRAFT} onSend={onSend} />);

      fireEvent.keyDown(screen.getByTestId('composer-subject'), { key: 'Enter', ctrlKey: true, shiftKey: true });
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(within(dialog).getByText('schedule_preset.tomorrow_morning'));

      await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
      const tomorrowEight = new Date();
      tomorrowEight.setDate(tomorrowEight.getDate() + 1);
      tomorrowEight.setHours(8, 0, 0, 0);
      expect(onSend.mock.calls[0][0].delayedUntil).toBe(tomorrowEight.toISOString());
    });
  });
});

describe('send errors', () => {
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

  const sendButton = () => screen.getAllByTestId('composer-send')[0] as HTMLButtonElement;

  describe('composer send errors', () => {
    beforeEach(() => {
      toastError.mockClear();
      updateSetting.mockClear();
      editorKeyDown.mockClear();
    });

    it('says the user is offline instead of "Failed to fetch"', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const onSend = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
      render(<EmailComposer initialData={DRAFT} onSend={onSend} />);

      fireEvent.click(sendButton());

      await waitFor(() => expect(toastError).toHaveBeenCalled());
      expect(toastError).toHaveBeenCalledWith('send_failed', { message: 'send_offline' });
    });

    it('says a send that never got a connection to the server failed, and one that timed out on the way may have gone', async () => {
      const notSent = new RequestNotSentError(30_000);
      const { unmount } = render(<EmailComposer initialData={DRAFT} onSend={vi.fn().mockRejectedValue(notSent)} />);
      fireEvent.click(sendButton());
      await waitFor(() => expect(toastError).toHaveBeenCalled());
      // The translated "server isn't answering", not the error's English text.
      expect(toastError).toHaveBeenCalledWith('send_failed', { message: 'server_not_answering' });
      unmount();

      toastError.mockClear();
      render(<EmailComposer initialData={DRAFT} onSend={vi.fn().mockRejectedValue(new RequestTimeoutError(30_000))} />);
      fireEvent.click(sendButton());
      await waitFor(() => expect(toastError).toHaveBeenCalled());
      expect(toastError.mock.calls[0][0]).toBe('send_timeout');
    });

    it('puts the server\'s message under a plain title', async () => {
      const onSend = vi.fn().mockRejectedValue(new Error('No recipients found in email. [noRecipients]'));
      render(<EmailComposer initialData={DRAFT} onSend={onSend} />);

      fireEvent.click(sendButton());

      await waitFor(() => expect(toastError).toHaveBeenCalled());
      expect(toastError).toHaveBeenCalledWith('send_failed', { message: 'No recipients found in email. [noRecipients]' });
    });
  });

  describe('composer and the toast stack', () => {
    it('marks the page while open so toasts move clear of the Send button', () => {
      const { unmount } = render(<EmailComposer initialData={DRAFT} />);
      expect(document.documentElement.dataset.composerOpen).toBe('1');

      unmount();
      expect(document.documentElement.dataset.composerOpen).toBeUndefined();
    });
  });
});

describe('closed during a send', () => {
  // The mail app closes the composer while onSend is still running. Its unmount
  // auto-save then handed the message back as an unsent draft, and the
  // "Continue draft" banner flashed after every send.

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

  function Host({ onSend, onSaveState }: { onSend: () => Promise<void>; onSaveState: () => void }) {
    const [open, setOpen] = useState(true);
    if (!open) return <p>closed</p>;
    return (
      <EmailComposer
        initialData={DRAFT}
        onSaveState={onSaveState}
        onSend={async () => {
          setOpen(false);
          await onSend();
        }}
      />
    );
  }

  const sendButton = () => screen.getAllByTestId('composer-send')[0] as HTMLButtonElement;

  describe('composer closed during send', () => {
    beforeEach(() => {
      toastError.mockClear();
      updateSetting.mockClear();
      editorKeyDown.mockClear();
    });

    it('does not hand the sent message back as a draft', async () => {
      const onSaveState = vi.fn();
      render(<Host onSend={() => new Promise((r) => setTimeout(r, 20))} onSaveState={onSaveState} />);

      // Typed into, so the composer counts as changed when it unmounts.
      fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: 'Lunch on Friday' } });
      fireEvent.click(sendButton());

      await screen.findByText('closed');
      await act(() => new Promise((r) => setTimeout(r, 50)));
      expect(onSaveState).not.toHaveBeenCalled();
    });
  });
});

describe('the title', () => {
  // The title said "New Message" for replies and forwards too.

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
    draftId: null,
  };

  describe('composer title', () => {
    beforeEach(() => {
      toastError.mockClear();
      updateSetting.mockClear();
      editorKeyDown.mockClear();
    });

    it.each([
      ['compose', 'new_message'],
      ['reply', 'reply'],
      ['replyAll', 'reply_all'],
      ['forward', 'forward'],
    ] as const)('names a %s composer %s', (mode, title) => {
      render(<EmailComposer initialData={{ ...DATA, mode }} mode={mode} />);
      expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent(title);
    });

    // compose-p3-6: a re-opened reply draft is in "compose" mode and was called "New message".
    it('names a re-opened reply draft a reply', () => {
      render(<EmailComposer initialData={{ ...DATA, mode: 'compose', inReplyTo: ['m1@example.org'] }} mode="compose" />);
      expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent('reply');
    });

    it('names a reply draft resumed with Reply all a reply to all', () => {
      render(<EmailComposer initialData={{ ...DATA, mode: 'compose', inReplyTo: ['m1@example.org'], kind: 'replyAll' }} mode="compose" />);
      expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent('reply_all');
    });

    // R4: Close at the top end. On a phone it moves to the start (Send is at the end there).
    it('puts Close at the end of the header, and at the start only on a phone', () => {
      render(<EmailComposer initialData={{ ...DATA, mode: 'compose' }} />);
      const close = screen.getByRole('button', { name: 'close' });
      expect(close.parentElement!.lastElementChild).toBe(close);
      expect(close.className).toContain('max-md:order-first');
    });
  });
});

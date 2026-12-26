import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';

// ─── Heavy component mocks (mirrors reply-addressing.test.tsx) ────────────────

const editorKeyDown = vi.hoisted(() => vi.fn());

vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: () => React.createElement('div', {
    'data-testid': 'rich-text-editor',
    onKeyDown: (event: React.KeyboardEvent) => {
      if (!event.defaultPrevented) editorKeyDown();
    },
  }),
}));

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/identity/sub-address-helper', () => ({ SubAddressHelper: () => null }));
vi.mock('@/components/templates/template-picker', () => ({ TemplatePicker: () => null }));
vi.mock('@/components/templates/template-form', () => ({ TemplateForm: () => null }));
vi.mock('@/components/files/file-preview-modal', () => ({ FilePreviewModal: () => null }));
vi.mock('@/hooks/use-focus-trap', () => ({
  useFocusTrap: () => ({ current: null }),
}));
vi.mock('@/hooks/use-pro-multi-account-identities', async () => (await import('./helpers/composer-mocks')).oneLogin());

// ─── Store mocks ──────────────────────────────────────────────────────────────

vi.mock('@/stores/auth-store', async () => (await import('./helpers/composer-mocks')).authStore());
vi.mock('@/stores/identity-store', async () => (await import('./helpers/composer-mocks')).identityStore());
vi.mock('@/stores/account-store', async () => (await import('./helpers/composer-mocks')).accountStore());
vi.mock('@/stores/email-store', async () => (await import('./helpers/composer-mocks')).emailStore());

const updateSetting = vi.fn();

vi.mock('@/stores/settings-store', async () => (await import('./helpers/composer-mocks')).settingsStore({ updateSetting: (...args: unknown[]) => updateSetting(...args) }));
vi.mock('@/stores/contact-store', async () => (await import('./helpers/composer-mocks')).contactStore());
vi.mock('@/stores/template-store', async () => (await import('./helpers/composer-mocks')).templateStore());

// ─── Misc dependency mocks ────────────────────────────────────────────────────

vi.mock('@/stores/toast-store', () => ({
  toast: { info: () => {}, error: () => {}, success: () => {} },
}));

vi.mock('@/lib/plugin-hooks', async () => (await import('./helpers/composer-mocks')).pluginHooks());
vi.mock('@/lib/email-sanitization', async () => (await import('./helpers/composer-mocks')).noSanitizing());

vi.mock('@/lib/email-threading', () => ({
  computeReplyThreadingHeaders: () => ({ inReplyTo: [], references: [] }),
}));
vi.mock('@/lib/signature-utils', async (original) => (await import('./helpers/composer-mocks')).noTextSignature(await original()));
vi.mock('@/lib/sub-addressing', () => ({ generateSubAddress: () => '' }));
vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/components/email/quoted-html', async () => (await import('./helpers/composer-mocks')).noQuotedHtml());
vi.mock('@/lib/template-utils', () => ({ substitutePlaceholders: (s: string) => s }));

// ─── Tests ────────────────────────────────────────────────────────────────────

// A part that hands the composer a client leaves it for the next one otherwise.
afterEach(() => { useAuthStore.setState({ client: null }); });

const READY = {
  to: 'bob@example.com',
  cc: '',
  bcc: '',
  subject: 'Quarterly numbers',
  body: '<p>Here they are.</p>',
  showCc: false,
  showBcc: false,
  selectedIdentityId: 'id-me',
  subAddressTag: '',
  mode: 'compose' as const,
  draftId: 'draft-3',
};

const sendButton = () => screen.getAllByTestId('composer-send')[0] as HTMLButtonElement;

describe('a send that failed', () => {
  // compose-24: the host closes the composer as soon as the send starts. A send
  // that fails must still hand the message back, or it would vanish.

  describe('a send that fails after the host closed the composer', () => {
    it('hands the message back to the host', async () => {
      const onSend = vi.fn().mockRejectedValue(new Error('refused'));
      const onSendFailed = vi.fn();
      render(<EmailComposer initialData={READY} onSend={onSend} onSendFailed={onSendFailed} />);

      fireEvent.click(sendButton());

      await waitFor(() => expect(onSendFailed).toHaveBeenCalledTimes(1));
      expect(onSendFailed.mock.calls[0][0]).toMatchObject({
        to: 'bob@example.com',
        subject: 'Quarterly numbers',
        body: '<p>Here they are.</p>',
        draftId: 'draft-3',
      });
    });

    it('says nothing to the host when the message went out', async () => {
      const onSend = vi.fn().mockResolvedValue(undefined);
      const onSendFailed = vi.fn();
      render(<EmailComposer initialData={READY} onSend={onSend} onSendFailed={onSendFailed} />);

      fireEvent.click(sendButton());

      await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
      expect(onSendFailed).not.toHaveBeenCalled();
    });
  });
});

describe('a send the host refused', () => {
  // compose-24: the host closes the composer as soon as the send starts. A send
  // that fails must still hand the message back, or it would vanish.

  // A host that sends nothing answers onSend with false: its login has no
  // connection, or (new) the login the From address belongs to has none. The
  // message was not sent, so the composer still holds it: recipients, subject
  // and text stay, and the draft is still the composer's draft.

  describe('a send the host refused (onSend resolved false)', () => {
    it('a second Send sends the same message again, not an empty one', async () => {
      const onSend = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(undefined);
      render(<EmailComposer initialData={READY} onSend={onSend} />);

      fireEvent.click(sendButton());
      await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 50));
      fireEvent.click(sendButton());
      await new Promise((resolve) => setTimeout(resolve, 200));

      expect(onSend).toHaveBeenCalledTimes(2);
      expect(onSend.mock.calls[1][0]).toMatchObject({ to: ['bob@example.com'], subject: 'Quarterly numbers' });
    });
  });
});

describe('the empty subject warning', () => {
  /** A ready-to-send draft with everything but a subject. */
  const DRAFT_WITHOUT_SUBJECT = {
    to: 'bob@example.com',
    cc: '',
    bcc: '',
    subject: '',
    body: '<p>Hello there</p>',
    showCc: false,
    showBcc: false,
    selectedIdentityId: 'id-me',
    subAddressTag: '',
    mode: 'compose' as const,
    draftId: null,
  };

  describe('composer empty subject warning', () => {
    beforeEach(() => {
      updateSetting.mockClear();
      editorKeyDown.mockClear();
    });

    it('intercepts Ctrl+Enter before the editor inserts a newline', async () => {
      const onSend = vi.fn();
      render(<EmailComposer initialData={DRAFT_WITHOUT_SUBJECT} onSend={onSend} />);

      fireEvent.keyDown(screen.getByTestId('rich-text-editor'), { key: 'Enter', ctrlKey: true });

      expect(await screen.findByText('empty_subject.title')).toBeInTheDocument();
      expect(editorKeyDown).not.toHaveBeenCalled();
      expect(onSend).not.toHaveBeenCalled();
    });

    it('sends with an empty subject once confirmed', async () => {
      const onSend = vi.fn();
      render(<EmailComposer initialData={DRAFT_WITHOUT_SUBJECT} onSend={onSend} />);

      fireEvent.click(sendButton());
      fireEvent.click(await screen.findByText('empty_subject.send_anyway'));

      await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
      expect(onSend.mock.calls[0][0]).toMatchObject({ subject: '', to: ['bob@example.com'] });
      expect(updateSetting).not.toHaveBeenCalled();
    });

    it('turns the warning off when "don\'t ask again" is checked', async () => {
      render(<EmailComposer initialData={DRAFT_WITHOUT_SUBJECT} onSend={vi.fn()} />);

      fireEvent.click(sendButton());
      fireEvent.click(await screen.findByText('empty_subject.dont_ask_again'));
      fireEvent.click(screen.getByText('empty_subject.send_anyway'));

      await waitFor(() =>
        expect(updateSetting).toHaveBeenCalledWith('emptySubjectWarningEnabled', false)
      );
    });

    // compose-27: the subject and the attachment used to be two dialogs in a row.
    it('asks about a missing subject and a missing attachment in one dialog', async () => {
      useSettingsStore.setState({ attachmentReminderEnabled: true, attachmentReminderKeywords: ['hello'] } as never);
      try {
        const onSend = vi.fn();
        render(<EmailComposer initialData={DRAFT_WITHOUT_SUBJECT} onSend={onSend} />);

        fireEvent.click(sendButton());

        const dialog = await screen.findByRole('alertdialog');
        expect(dialog).toHaveTextContent('warnings_title');
        expect(dialog).toHaveTextContent('warning_subject');
        expect(dialog).toHaveTextContent('warning_attachment');
        // Several warnings: no "don't ask again", which would be unclear.
        expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();

        fireEvent.click(within(dialog).getByText('send_anyway'));

        await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
        expect(screen.queryByText('forgot_attachment.title')).not.toBeInTheDocument();
      } finally {
        useSettingsStore.setState({ attachmentReminderEnabled: false, attachmentReminderKeywords: [] } as never);
      }
    });

    it('goes back to editing from the combined dialog without sending', async () => {
      useSettingsStore.setState({ attachmentReminderEnabled: true, attachmentReminderKeywords: ['hello'] } as never);
      try {
        const onSend = vi.fn();
        render(<EmailComposer initialData={DRAFT_WITHOUT_SUBJECT} onSend={onSend} />);

        fireEvent.click(sendButton());
        fireEvent.click(await screen.findByText('back'));

        await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
        expect(onSend).not.toHaveBeenCalled();
      } finally {
        useSettingsStore.setState({ attachmentReminderEnabled: false, attachmentReminderKeywords: [] } as never);
      }
    });

    // compose-28: Send works with an empty body and asks first.
    it('keeps Send enabled with an empty body and asks "Send without text?"', async () => {
      const onSend = vi.fn();
      render(<EmailComposer initialData={{ ...DRAFT_WITHOUT_SUBJECT, subject: 'Lunch?', body: '' }} onSend={onSend} />);
      expect(sendButton()).not.toBeDisabled();

      fireEvent.click(sendButton());

      const dialog = await screen.findByRole('alertdialog');
      expect(dialog).toHaveTextContent('empty_text_title');
      expect(onSend).not.toHaveBeenCalled();

      fireEvent.click(within(dialog).getByText('send_anyway'));
      await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
      expect(onSend.mock.calls[0][0]).toMatchObject({ subject: 'Lunch?' });
    });

    it('lists no subject and no text together', async () => {
      const onSend = vi.fn();
      render(<EmailComposer initialData={{ ...DRAFT_WITHOUT_SUBJECT, body: '' }} onSend={onSend} />);

      fireEvent.click(sendButton());

      const dialog = await screen.findByRole('alertdialog');
      expect(dialog).toHaveTextContent('warning_subject');
      expect(dialog).toHaveTextContent('warning_text');
      expect(onSend).not.toHaveBeenCalled();
    });

    it('goes back to editing without sending', async () => {
      const onSend = vi.fn();
      render(<EmailComposer initialData={DRAFT_WITHOUT_SUBJECT} onSend={onSend} />);

      fireEvent.click(sendButton());
      fireEvent.click(await screen.findByText('empty_subject.back'));

      await waitFor(() => expect(screen.queryByText('empty_subject.title')).not.toBeInTheDocument());
      expect(onSend).not.toHaveBeenCalled();
    });

    // A draft saved with a "(No Subject)" placeholder came back with that as
    // its subject, so sending the resumed draft skipped the warning (#1189).
    it('saves a draft without a subject as an empty subject', async () => {
      const createDraft = vi.fn().mockResolvedValue('draft-8');
      useAuthStore.setState({
        client: {
          createDraft,
          getEmail: vi.fn().mockResolvedValue({ id: 'draft-8', attachments: [] }),
          hasDelayedSend: () => false,
          getMaxDelayedSend: () => 0,
        } as never,
        activeAccountId: 'acct-A' as never,
      });

      const requestCloseRef = { current: null } as React.MutableRefObject<((afterClose?: () => void) => void) | null>;
      render(
        <EmailComposer
          initialData={{ ...DRAFT_WITHOUT_SUBJECT, subject: 'Lunch' }}
          requestCloseRef={requestCloseRef}
          onClose={vi.fn()}
        />
      );
      fireEvent.change(screen.getByDisplayValue('Lunch'), { target: { value: '' } });

      // Closing saves the draft; no question unless the save fails.
      act(() => requestCloseRef.current!(vi.fn()));

      await waitFor(() => expect(createDraft).toHaveBeenCalled());
      expect(createDraft.mock.calls[0][1]).toBe('');
      useAuthStore.setState({ client: null, activeAccountId: null });
    });
  });
});

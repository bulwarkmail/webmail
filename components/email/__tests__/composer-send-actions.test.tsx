import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { useState } from 'react';
import { EmailComposer } from '../email-composer';
import { useSettingsStore } from '@/stores/settings-store';
import { undoDelaySeconds } from '@/lib/outgoing/undo-delay';
import { useAuthStore } from '@/stores/auth-store';
import { RequestNotSentError, RequestTimeoutError } from '@/lib/jmap/core/errors';

// ─── Heavy component mocks (mirrors reply-addressing.test.tsx) ────────────────

const toastError = vi.hoisted(() => vi.fn());

vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: () => React.createElement('div', { 'data-testid': 'rich-text-editor' }),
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
vi.mock('@/hooks/use-pro-multi-account-identities', async () => (await import('./helpers/composer-mocks')).oneLogin());

// ─── Store mocks ──────────────────────────────────────────────────────────────

vi.mock('@/stores/auth-store', async () => (await import('./helpers/composer-mocks')).authStore());
vi.mock('@/stores/identity-store', async () => (await import('./helpers/composer-mocks')).identityStore());
vi.mock('@/stores/account-store', async () => (await import('./helpers/composer-mocks')).accountStore());
vi.mock('@/stores/email-store', async () => (await import('./helpers/composer-mocks')).emailStore());
vi.mock('@/stores/settings-store', async () => (await import('./helpers/composer-mocks')).settingsStore());
vi.mock('@/stores/contact-store', async () => (await import('./helpers/composer-mocks')).contactStore());
vi.mock('@/stores/template-store', async () => (await import('./helpers/composer-mocks')).templateStore());

// ─── Misc dependency mocks ────────────────────────────────────────────────────

vi.mock('@/stores/toast-store', () => ({
  toast: { info: () => {}, error: toastError, success: () => {} },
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

// A part that hands the composer a client leaves it for the next one otherwise.
afterEach(() => { useAuthStore.setState({ client: null }); });

describe('schedule presets', () => {
  // Scheduling only offered a raw date-time field.

  describe('schedule send presets', () => {
    beforeEach(() => {
      toastError.mockClear();
      useAuthStore.setState({
        client: { hasDelayedSend: () => true, getMaxDelayedSend: () => 30 * 86400, createDraft: vi.fn() } as never,
      });
    });

    it.each([true, false])('uses the sending account for Undo while the From lookup is pending (shared support=%s)', async (shared) => {
      const { sendDelaySeconds, explicitSettings } = useSettingsStore.getState();
      useSettingsStore.setState({ sendDelaySeconds: 5, explicitSettings: [] });
      const resolveSendAccountId = vi.fn(async () => 'team')
        .mockImplementationOnce(() => new Promise<string>(() => {}));
      useAuthStore.setState({
        client: {
          getAccountId: () => 'primary',
          hasDelayedSend: (id?: string) => id === 'team' ? shared : !shared,
          getMaxDelayedSend: () => 86400,
          resolveSendAccountId,
          createDraft: vi.fn(),
        } as never,
      });
      try {
        const onSend = vi.fn();
        render(<EmailComposer initialData={DRAFT} onSend={onSend} />);
        await waitFor(() => expect(resolveSendAccountId).toHaveBeenCalledWith('me@example.com'));
        fireEvent.click(screen.getAllByTestId('composer-send')[0]);
        await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
        const { delayedUntil } = onSend.mock.calls[0][0];
        if (shared) expect(undoDelaySeconds(delayedUntil)).toBe(5);
        else expect(delayedUntil).toBeUndefined();
      } finally {
        useSettingsStore.setState({ sendDelaySeconds, explicitSettings });
      }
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

    it('asks the sending account for its schedule limit when composing from a shared account', async () => {
      const WEEK = 7 * 86400;
      const MONTH = 30 * 86400;
      const hasDelayedSend = vi.fn((accountId?: string) => accountId === 'shared-team' || accountId === undefined);
      const getMaxDelayedSend = vi.fn((accountId?: string) => (accountId === 'shared-team' ? WEEK : WEEK));
      const findMaxDelayedSend = vi.fn(async (accountId?: string) => (accountId === 'shared-team' ? MONTH : WEEK));
      const resolveSendAccountId = vi.fn(async () => 'shared-team');
      useAuthStore.setState({
        client: {
          getAccountId: () => 'primary',
          hasDelayedSend,
          getMaxDelayedSend,
          findMaxDelayedSend,
          resolveSendAccountId,
          createDraft: vi.fn(),
        } as never,
      });
      const onSend = vi.fn();
      render(<EmailComposer initialData={DRAFT} onSend={onSend} />);
      await waitFor(() => expect(resolveSendAccountId).toHaveBeenCalled());

      fireEvent.keyDown(screen.getByTestId('composer-subject'), { key: 'Enter', ctrlKey: true, shiftKey: true });
      const dialog = await screen.findByRole('dialog');
      const dateInput = within(dialog).getByLabelText('date_of') as HTMLInputElement;
      await waitFor(() => expect(dateInput.value).not.toBe(''));
      const inTenDays = new Date(Date.now() + 10 * 86_400_000);
      const yyyy = inTenDays.getFullYear();
      const mm = String(inTenDays.getMonth() + 1).padStart(2, '0');
      const dd = String(inTenDays.getDate()).padStart(2, '0');
      fireEvent.change(dateInput, { target: { value: `${yyyy}-${mm}-${dd}` } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'schedule_send' }));

      await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
      expect(getMaxDelayedSend).toHaveBeenCalledWith('shared-team');
      expect(onSend.mock.calls[0][0].delayedUntil).toMatch(new RegExp(`^${yyyy}-${mm}-${dd}T`));
      expect(findMaxDelayedSend).toHaveBeenCalledWith('shared-team');
    });
  });
});

describe('send errors', () => {
  const sendButton = () => screen.getAllByTestId('composer-send')[0] as HTMLButtonElement;

  describe('composer send errors', () => {
    beforeEach(() => {
      toastError.mockClear();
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

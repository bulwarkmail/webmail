import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { useState } from 'react';
import { EmailComposer } from '../email-composer';
import { useAuthStore } from '@/stores/auth-store';
import { emailHooks, clearAllHooks } from '@/lib/plugin-hooks';
import { flushComposers } from '@/lib/compose-flush-registry';
import { pluginErrorTracker } from '@/lib/plugin-hook-bus';
import { toast } from '@/stores/toast-store';
import { resetComposerSessions } from '@/lib/plugin-composer-hooks';

// mail-compose hooks fired by the composer itself: onComposerOpen and
// onComposerClose once per session (not per remount), onDraftAutoSave after a
// save the server took, and the onBeforeCompose prefill the host hands in.
// The hook module is the real one here.

// ─── Heavy component mocks (mirrors reply-addressing.test.tsx) ────────────────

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
  toast: { info: () => {}, error: vi.fn(), success: () => {} },
}));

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

const flushCloseTimer = () => act(() => new Promise((r) => setTimeout(r, 10)));

/** Runs the autosave, two seconds after the last change, on the fake clock. */
const autosave = () => act(async () => { await vi.advanceTimersByTimeAsync(2500); });

const requestCloseRef = { current: null } as React.MutableRefObject<((afterClose?: () => void) => void) | null>;

function Host({ onSend, sessionKey = 's1' }: { onSend?: () => Promise<void>; sessionKey?: string }) {
  const [open, setOpen] = useState(true);
  if (!open) return <p>closed</p>;
  return (
    <EmailComposer
      sessionKey={sessionKey}
      requestCloseRef={requestCloseRef}
      initialData={DRAFT}
      onClose={() => setOpen(false)}
      onSend={async () => {
        setOpen(false);
        await onSend?.();
      }}
    />
  );
}

beforeEach(() => {
  clearAllHooks();
  resetComposerSessions();
  useAuthStore.setState({ client: null });
});

describe('onComposerOpen / onComposerClose', () => {
  it('reports the open with the mode and the original message', () => {
    const opened = vi.fn();
    emailHooks.onComposerOpen.register('test', opened);
    render(
      <EmailComposer
        mode="reply"
        sessionKey="r1"
        sourceEmailId="orig-1"
        replyTo={{ from: [{ email: 'alice@example.com' }], subject: 'Plans' }}
      />,
    );
    expect(opened).toHaveBeenCalledTimes(1);
    expect(opened).toHaveBeenCalledWith({ mode: 'reply', inReplyToId: 'orig-1', originalSubject: 'Plans' });
  });

  it('treats a remount with the same session as the same composer', async () => {
    const opened = vi.fn();
    const closed = vi.fn();
    emailHooks.onComposerOpen.register('test', opened);
    emailHooks.onComposerClose.register('test', closed);

    const { rerender } = render(<div key="a"><EmailComposer sessionKey="same" initialData={DRAFT} /></div>);
    // Moved to another parent: React mounts a new composer.
    rerender(<section key="b"><EmailComposer sessionKey="same" initialData={DRAFT} /></section>);
    await flushCloseTimer();

    expect(opened).toHaveBeenCalledTimes(1);
    expect(closed).not.toHaveBeenCalled();
  });

  it('reports a close without a send', async () => {
    const closed = vi.fn();
    emailHooks.onComposerClose.register('test', closed);
    render(<Host />);

    // Nothing typed: closes without asking.
    act(() => requestCloseRef.current!());
    await screen.findByText('closed');
    await flushCloseTimer();

    expect(closed).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledWith({ draftId: null, sent: false });
  });

  it('reports a close after a send as sent, even though the host closes mid-send', async () => {
    const closed = vi.fn();
    emailHooks.onComposerClose.register('test', closed);
    render(<Host onSend={() => new Promise((r) => setTimeout(r, 20))} />);

    fireEvent.click(screen.getAllByTestId('composer-send')[0]);
    await screen.findByText('closed');
    await act(() => new Promise((r) => setTimeout(r, 50)));

    expect(closed).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledWith(expect.objectContaining({ sent: true }));
  });
});

describe('onDraftAutoSave', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('fires after the server took the draft, not when the save fails', async () => {
    const saved = vi.fn();
    emailHooks.onDraftAutoSave.register('test', saved);
    const createDraft = vi.fn().mockRejectedValueOnce(new Error('refused')).mockResolvedValue('draft-7');
    useAuthStore.setState({
      client: { createDraft, getEmail: vi.fn(), hasDelayedSend: () => false, getMaxDelayedSend: () => 0 } as never,
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(<EmailComposer initialData={DRAFT} />);
      fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: 'Lunch?' } });
      await autosave();
      expect(createDraft).toHaveBeenCalledTimes(1);
      expect(saved).not.toHaveBeenCalled();

      fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: 'Lunch on Friday?' } });
      await autosave();
      expect(saved).toHaveBeenCalledTimes(1);
      expect(saved).toHaveBeenCalledWith({ draftId: 'draft-7', subject: 'Lunch on Friday?' });
    } finally {
      consoleError.mockRestore();
      useAuthStore.setState({ client: null });
    }
  });
});

describe('onBeforeCompose prefill', () => {
  it('fills the fields of a new message', () => {
    render(<EmailComposer prefill={{ to: ['carol@example.com'], subject: 'From a plugin' }} />);
    expect(screen.getByTestId('composer-subject')).toHaveValue('From a plugin');
    expect(screen.getByText('carol@example.com')).toBeInTheDocument();
  });

  it('goes over what the host handed in', () => {
    render(<EmailComposer initialData={DRAFT} prefill={{ subject: 'Changed' }} />);
    expect(screen.getByTestId('composer-subject')).toHaveValue('Changed');
    // Fields the plugin left alone stay.
    expect(screen.getByText('bob@example.com')).toBeInTheDocument();
  });
});

describe('onBeforeDraftAutoSave', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function withClient(createDraft: ReturnType<typeof vi.fn>) {
    useAuthStore.setState({
      client: { createDraft, getEmail: vi.fn(), hasDelayedSend: () => false, getMaxDelayedSend: () => 0 } as never,
    });
  }

  function edited(id = 'draft-1') {
    const createDraft = vi.fn().mockResolvedValue(id);
    withClient(createDraft);
    render(<Host />);
    fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: 'Lunch?' } });
    return createDraft;
  }

  afterEach(() => {
    vi.mocked(toast.error).mockClear();
    pluginErrorTracker.resetAll();
    vi.restoreAllMocks();
    clearAllHooks();
  });

  it.each([
    ['times out', (): Promise<never> => new Promise(() => {})],
    ['throws', () => { throw new Error('busy'); }],
    ['gives no answer', (): undefined => undefined],
    ['returns an incomplete draft', () => ({ subject: 'Lunch?' })],
  ] as const)('keeps the edit when a required handler %s', async (_name, handler) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    emailHooks.onPrepareDraftSave.register('prepare', handler);
    const createDraft = edited();
    await act(async () => { await vi.advanceTimersByTimeAsync(7100); });
    expect(createDraft).not.toHaveBeenCalled();
    expect(screen.getByTestId('composer-subject')).toHaveValue('Lunch?');
    expect(toast.error).toHaveBeenCalledWith('plugin_save_failed');
  });

  it('continues past an optional handler that throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    emailHooks.onBeforeDraftAutoSave.register('extra', () => { throw new Error('busy'); });
    emailHooks.onPrepareDraftSave.register('prepare', draft => ({ ...draft, subject: 'Ready' }));
    const createDraft = edited();
    await autosave();
    expect(createDraft.mock.calls[0][1]).toBe('Ready');
  });

  it('asks a plugin offering both hooks only once', async () => {
    const legacy = vi.fn();
    emailHooks.onBeforeDraftAutoSave.register('prepare', legacy);
    emailHooks.onPrepareDraftSave.register('prepare', draft => draft);
    const createDraft = edited();
    await autosave();
    expect(legacy).not.toHaveBeenCalled();
    expect(createDraft.mock.calls[0][1]).toBe('Lunch?');
  });

  it('keeps the composer open on a refused close and retries with the same edit', async () => {
    const handler = vi.fn().mockReturnValueOnce(false).mockImplementation(draft => draft);
    emailHooks.onPrepareDraftSave.register('prepare', handler);
    emailHooks.onBeforeDraftAutoSave.register('extra', () => false);
    const createDraft = edited();
    await act(async () => { requestCloseRef.current!(); });
    expect(createDraft).not.toHaveBeenCalled();
    expect(screen.getByTestId('composer-subject')).toHaveValue('Lunch?');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /try_again/ })); });
    expect(createDraft.mock.calls[0][1]).toBe('Lunch?');
    expect(screen.getByText('closed')).toBeInTheDocument();
  });

  it('reports an unfinished draft to sign-out', async () => {
    emailHooks.onPrepareDraftSave.register('prepare', () => undefined);
    const createDraft = edited();
    await act(async () => {
      expect(await flushComposers(3000)).toMatchObject({ failed: 1 });
    });
    expect(createDraft).not.toHaveBeenCalled();
  });

  it('hands only the prepared parts to the client for a draft kept on this device', async () => {
    const part = { name: 'part', type: 'application/octet-stream', size: 12, blobId: 'b' };
    emailHooks.onPrepareDraftSave.register('prepare', draft => ({ ...draft, body: 'Ready', htmlBody: undefined, attachments: [part] }));
    const createDraft = edited('local-draft');
    await autosave();
    const args = createDraft.mock.calls[0];
    expect([args[2], args[8], args[10]]).toEqual(['Ready', [part], undefined]);
  });

  it('copies a prepared attachment to the draft account', async () => {
    const part = { name: 'part', type: 'application/octet-stream', size: 12, blobId: 'b' };
    emailHooks.onPrepareDraftSave.register('prepare', draft => ({ ...draft, attachments: [part] }));
    const createDraft = edited();
    Object.assign(useAuthStore.getState().client!, {
      getAccountId: () => 'own', resolveSendAccountId: async () => 'group', copyBlobs: async () => ({ b: 'copy' }),
    });
    await autosave();
    expect(createDraft.mock.calls[0][8]).toEqual([{ ...part, blobId: 'copy' }]);
  });

  it('lets a plugin skip a save while typing', async () => {
    const before = vi.fn().mockReturnValue(false);
    emailHooks.onBeforeDraftAutoSave.register('test', before);
    const createDraft = vi.fn().mockResolvedValue('draft-1');
    withClient(createDraft);
    render(<EmailComposer initialData={DRAFT} />);
    fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: 'Lunch?' } });
    await autosave();

    expect(before).toHaveBeenCalled();
    expect(createDraft).not.toHaveBeenCalled();
  });

  it('saves the draft a plugin returns', async () => {
    emailHooks.onBeforeDraftAutoSave.register('test', (draft: { subject: string }) => ({ ...draft, subject: `[x] ${draft.subject}` }));
    const createDraft = vi.fn().mockResolvedValue('draft-1');
    withClient(createDraft);
    render(<EmailComposer initialData={DRAFT} />);
    fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: 'Lunch?' } });
    await autosave();

    expect(createDraft).toHaveBeenCalledTimes(1);
    expect(createDraft.mock.calls[0][1]).toBe('[x] Lunch?');
  });
});

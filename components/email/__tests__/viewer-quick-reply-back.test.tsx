import { cleanup, render, act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { QuickReplyDraftExtras } from '@/hooks/use-quick-reply';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { composerHandle } from '@/lib/plugin-sandbox/composer-registry';
import './helpers/noop-resize-observer';

// A quick reply that a pre-send question stopped (Back on the external
// recipient confirm) must keep the typed text; one that went out clears it.

vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));

const { EmailViewer } = await import('../email-viewer');

const mailboxes = [
  { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
] as unknown as Mailbox[];

const message = {
  id: 'm1', blobId: 'b1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
  from: [{ name: 'Dave', email: 'org-dave@org-two.test' }], to: [{ name: 'Alice', email: 'org-alice@example.org' }],
  subject: 'Hello', receivedAt: '2026-01-01T00:00:00Z', preview: 'Hello', hasAttachment: false, size: 100,
  textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }], attachments: [],
  bodyValues: { '1': { value: 'Plain body' } },
} as unknown as Email;

beforeEach(() => clearAllHooks());

async function typeAndSend(onQuickReply: (body: string, extra?: { composerId?: string }) => Promise<boolean | void>) {
  render(<EmailViewer email={message} isLoading={false} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" onQuickReply={onQuickReply} />);
  await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  const box = screen.getByPlaceholderText('quick_reply_to') as HTMLTextAreaElement;
  fireEvent.focus(box);
  fireEvent.change(box, { target: { value: 'My answer' } });
  fireEvent.click(screen.getByRole('button', { name: 'send' }));
  await waitFor(() => expect(onQuickReply).toHaveBeenCalledWith('My answer', { composerId: expect.any(String), quickReplyKey: expect.any(String), signal: expect.any(AbortSignal) }));
  await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  return box;
}

describe('quick reply', () => {
  it('sends with the id its plugin actions hand out, for the send checks of plugins', async () => {
    let registered: unknown = null;
    await typeAndSend(vi.fn(async (_body: string, extra?: { composerId?: string }) => {
      registered = composerHandle(extra?.composerId);
      return true;
    }));
    // The quick reply's own composer, open while it is focused.
    expect(registered).not.toBeNull();
  });

  it('saves with the same composer id as the quick reply actions', async () => {
    const { flushComposers } = await import('@/lib/compose-flush-registry');
    emailHooks.onPrepareDraftSave.register('prepare', draft => draft);
    const save = vi.fn(async (_body: string, extra?: QuickReplyDraftExtras) => {
      expect(composerHandle(extra?.composerId)).not.toBeNull();
      return 'draft-id';
    });
    render(<EmailViewer email={message} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox"
      onQuickReply={vi.fn()} onSaveQuickReplyDraft={save} />);
    const box = await screen.findByPlaceholderText('quick_reply_to');
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'My answer' } });
    await act(async () => { expect(await flushComposers(2000)).toMatchObject({ failed: 0 }); });
    expect(save).toHaveBeenCalledWith('My answer', { composerId: expect.any(String) });
  });

  it('stops a pending picture request when the reply box closes', async () => {
    let signal: AbortSignal | undefined;
    await typeAndSend(vi.fn(async (_body: string, extra?: { composerId?: string; signal?: AbortSignal }) => {
      signal = extra?.signal;
      return new Promise<boolean>(() => {});
    }));
    cleanup();
    expect(signal?.aborted).toBe(true);
  });

  it('keeps the text when nothing was sent', async () => {
    const box = await typeAndSend(vi.fn(async () => false));
    expect(box.value).toBe('My answer');
  });

  it('clears the text after a send', async () => {
    const box = await typeAndSend(vi.fn(async () => true));
    expect(box.value).toBe('');
  });
});

// mail-p2-8: Undo send on a quick reply brings its text back into this box.
describe('quick reply after Undo send', () => {
  it('takes the undone text back into the box of the message it answered', async () => {
    const { quickReplyBoxFor } = await import('@/lib/quick-reply-boxes');
    const { messageIdentity, messageKeyOf } = await import('@/lib/message-identity');
    render(<EmailViewer email={message} isLoading={false} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" onQuickReply={vi.fn()} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    const box = screen.getByPlaceholderText('quick_reply_to') as HTMLTextAreaElement;
    const keyOf = (id: string) => messageKeyOf(messageIdentity(null, { ...message, id }), { id });
    expect(quickReplyBoxFor(keyOf('other'))).toBeNull();
    act(() => { quickReplyBoxFor(keyOf('m1'))!.keep('My answer', null); });
    await waitFor(() => expect(box.value).toBe('My answer'));
  });
});

describe('automatic sign-out while the external recipient question is open', () => {
  it('answers Back and keeps the typed reply as a draft, without asking again', async () => {
    const { useExternalRecipientConfirmStore } = await import('@/stores/external-recipient-confirm-store');
    const { flushComposers, resetComposeFlushRegistry } = await import('@/lib/compose-flush-registry');
    resetComposeFlushRegistry();
    useExternalRecipientConfirmStore.setState({ pending: null, queue: [] });
    const onQuickReply = vi.fn((body: string) => {
      void body;
      return useExternalRecipientConfirmStore.getState().ask([{ address: 'org-dave@org-two.test', domain: 'org-two.test', field: 'to' }]);
    });
    const onSaveQuickReplyDraft = vi.fn(async () => {});
    render(<EmailViewer email={message} isLoading={false} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox"
      onQuickReply={onQuickReply} onSaveQuickReplyDraft={onSaveQuickReplyDraft} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    const box = screen.getByPlaceholderText('quick_reply_to') as HTMLTextAreaElement;
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'My answer' } });
    fireEvent.click(screen.getByRole('button', { name: 'send' }));
    await waitFor(() => expect(useExternalRecipientConfirmStore.getState().pending).not.toBeNull());

    await act(async () => { await flushComposers(2000); });
    expect(onSaveQuickReplyDraft).toHaveBeenCalledWith('My answer');
    expect(useExternalRecipientConfirmStore.getState().pending).toBeNull();
    expect(box.value).toBe('My answer');
    expect(onQuickReply).toHaveBeenCalledTimes(1);
  });
});

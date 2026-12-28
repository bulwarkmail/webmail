// In an installed app a blob: URL can't open in a window of its own. The
// reader then shows a message part a link points at in its in-app preview;
// a conversation message downloaded it instead (review N1).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

const saved = vi.hoisted(() => ({ calls: 0 }));
vi.mock('@/lib/download-guard', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/download-guard')>();
  return { ...real, saveBlobAs: () => { saved.calls++; return true; } };
});
vi.mock('@/lib/standalone-display', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/standalone-display')>()),
  openPreviewInNewWindow: () => false,
}));
vi.mock('@/components/files/file-preview-modal', () => ({
  FilePreviewModal: ({ name }: { name: string }) => <div data-testid="in-app-preview">{name}</div>,
}));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => ({ enabled: false }), canWopiOpen: () => false }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', NoopResizeObserver);

const { ConversationEmailBody } = await import('../thread-conversation-view');
const { useAuthStore } = await import('@/stores/auth-store');
const { useSettingsStore } = await import('@/stores/settings-store');

const client = new Proxy({
  getAccountId: () => 'me',
  fetchBlob: async () => new Blob(['png'], { type: 'image/png' }),
} as Record<string, unknown>, {
  get: (target, prop) => (prop in target ? target[prop as string] : prop === 'then' ? undefined : vi.fn().mockResolvedValue(null)),
}) as unknown as IJMAPClient;

beforeAll(() => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:test/logo', revokeObjectURL: () => {} }));
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  saved.calls = 0;
  useAuthStore.setState({ client } as never);
  useSettingsStore.setState({ mailAttachmentAction: 'preview' } as never);
});

describe('a link to a picture part in a conversation message, in an installed app', () => {
  it('opens the in-app preview instead of downloading it', async () => {
    const email = {
      id: 'e1', threadId: 't1', mailboxIds: { a: true }, keywords: { $seen: true },
      from: [{ name: 'Sender', email: 'sender@t.example' }], to: [{ email: 'me@example.org' }],
      subject: 's', receivedAt: '2026-09-26T10:00:00Z', size: 1, preview: 'hi', hasAttachment: false,
      htmlBody: [{ partId: '1', type: 'text/html' }], textBody: [],
      attachments: [{ partId: '2', blobId: 'b2', cid: '<logo@x>', type: 'image/png', name: 'logo.png', disposition: 'inline', size: 3 }],
      bodyValues: { '1': { value: '<a id="part" href="cid:logo@x">logo</a>' } },
    };
    const { container } = render(<ConversationEmailBody email={email as never} allowExternal={false} onAllowExternal={() => {}} />);
    // The document with the part's address has a frame of its own, in place of the first.
    const iframe = await waitFor(() => {
      const frame = container.querySelector<HTMLIFrameElement>('iframe:not([inert])')!;
      expect(frame.getAttribute('srcdoc')).toContain('blob:test/logo');
      return frame;
    });
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = '<a id="part" data-bulwark-href="blob:test/logo">logo</a>';
    fireEvent.load(iframe);

    act(() => { doc.getElementById('part')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    expect(await screen.findByTestId('in-app-preview')).toHaveTextContent('logo.png');
    expect(saved.calls).toBe(0);
  }, 30_000);
});

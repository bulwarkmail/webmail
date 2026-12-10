// A link in a conversation message pointing at one of the message's own
// parts (href="cid:...") carries a blob: URL in the webmail's origin. The
// reader sends a click on it through the attachment gate: a preview for an
// inert previewable type, otherwise a download the download policy may
// refuse. The conversation view left the click to the browser, which opened
// the part past that gate and past "No downloads" (GHSA-xvjh-v9c6-qcvc).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

const saved = vi.hoisted(() => ({ calls: [] as Array<[unknown, string]> }));
vi.mock('@/lib/download-guard', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/download-guard')>();
  return { ...real, saveBlobAs: (data: unknown, name: string) => { saved.calls.push([data, name]); return true; } };
});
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

const client = new Proxy({
  getAccountId: () => 'me',
  fetchBlob: async () => new Blob(['<b>page'], { type: 'text/html' }),
} as Record<string, unknown>, {
  get: (target, prop) => (prop in target ? target[prop as string] : prop === 'then' ? undefined : vi.fn().mockResolvedValue(null)),
}) as unknown as IJMAPClient;

beforeAll(() => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:test/part', revokeObjectURL: () => {} }));
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  saved.calls = [];
  useAuthStore.setState({ client } as never);
});

describe('a link to a cid: part in a conversation message', () => {
  it('goes through the attachment gate instead of the browser', async () => {
    const email = {
      id: 'e1', threadId: 't1', mailboxIds: { a: true }, keywords: { $seen: true },
      from: [{ name: 'Sender', email: 'sender@t.example' }], to: [{ email: 'me@example.org' }],
      subject: 's', receivedAt: '2026-09-26T10:00:00Z', size: 1, preview: 'hi', hasAttachment: false,
      htmlBody: [{ partId: '1', type: 'text/html' }], textBody: [],
      attachments: [{ partId: '2', blobId: 'b2', cid: '<page@x>', type: 'text/html', name: 'page.html', disposition: 'inline', size: 7 }],
      bodyValues: { '1': { value: '<p>hi</p><a id="part" href="cid:page@x">open</a>' } },
    };
    const { container } = render(<ConversationEmailBody email={email as never} allowExternal={false} onAllowExternal={() => {}} />);
    const iframe = container.querySelector('iframe')!;
    // jsdom does not load srcdoc: put the body in by hand, as it reads once
    // the part is fetched, and wire it before jsdom's own load event does.
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = '<p>hi</p><a id="part" data-bulwark-href="blob:test/part">open</a>';
    fireEvent.load(iframe);
    await waitFor(() => expect(iframe.getAttribute('srcdoc')).toContain('blob:test/part'));

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    doc.getElementById('part')!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    // HTML is no inert type: a download, under the part's name.
    expect(saved.calls).toEqual([['blob:test/part', 'page.html']]);
  }, 30_000);
});

// A conversation decodes a winmail.dat or an attached message only for a
// message whose body is on screen, once per part: a sender who sends many
// such messages, or big ones, can't make opening a conversation download and
// parse all of them, and marking one read doesn't decode it again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => ({ enabled: false }), canWopiOpen: () => false }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', NoopResizeObserver);

/** An IntersectionObserver the test reports to. */
const observed: { el: Element; report: (on: boolean) => void }[] = [];
class FakeIntersectionObserver {
  constructor(private readonly callback: IntersectionObserverCallback) {}
  observe(el: Element) {
    observed.push({ el, report: (on) => this.callback([{ target: el, isIntersecting: on } as IntersectionObserverEntry], this as never) });
  }
  unobserve() {}
  disconnect() {}
  takeRecords() { return []; }
}

const { ConversationEmailBody } = await import('../thread-conversation-view');
const { useAuthStore } = await import('@/stores/auth-store');
const { useSettingsStore } = await import('@/stores/settings-store');

const EML = [
  'From: Inner <inner@sender.example>',
  'Subject: The original',
  'MIME-Version: 1.0',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<p>Words of the attached message</p>',
  '',
].join('\r\n');

const fetches: string[] = [];
let respond: (blobId: string) => Promise<ArrayBuffer> = async () => new TextEncoder().encode(EML).buffer;
const client = new Proxy({
  getAccountId: () => 'me',
  fetchBlobArrayBuffer: (blobId: string) => { fetches.push(blobId); return respond(blobId); },
} as Record<string, unknown>, {
  get: (target, prop) => (prop in target ? target[prop as string] : prop === 'then' ? undefined : vi.fn().mockResolvedValue(null)),
}) as unknown as IJMAPClient;

const forwarded = (id: string, keywords: Record<string, boolean> = {}) => ({
  id, threadId: 't1', mailboxIds: { a: true }, keywords,
  from: [{ name: 'Forwarder', email: 'fwd@t.example' }], to: [{ email: 'me@example.org' }],
  subject: 'Fwd', receivedAt: '2026-09-26T10:00:00Z', size: 1, preview: '', hasAttachment: true,
  htmlBody: [{ partId: '1', type: 'text/html' }], textBody: [],
  attachments: [{ partId: '2', blobId: `eml-${id}`, type: 'message/rfc822', name: 'original.eml', size: 600 }],
  bodyValues: { '1': { value: '<p>&nbsp;</p>' } },
}) as never;

const frameDoc = (container: HTMLElement) => container.querySelector('iframe')?.getAttribute('srcdoc') ?? '';
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

beforeEach(() => {
  fetches.length = 0;
  observed.length = 0;
  respond = async () => new TextEncoder().encode(EML).buffer;
  useAuthStore.setState({ client } as never);
  useSettingsStore.setState({ externalContentPolicy: 'ask', mailViewMode: 'html' } as never);
});
afterEach(() => vi.unstubAllGlobals());

describe("decoding a conversation message's attached message", () => {
  it('waits until the message is on screen', async () => {
    vi.stubGlobal('ResizeObserver', NoopResizeObserver);
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
    const view = render(
      <div>
        <ConversationEmailBody email={forwarded('a')} allowExternal={false} onAllowExternal={() => {}} />
        <ConversationEmailBody email={forwarded('b')} allowExternal={false} onAllowExternal={() => {}} />
        <ConversationEmailBody email={forwarded('c')} allowExternal={false} onAllowExternal={() => {}} />
      </div>,
    );
    await settle();
    expect(fetches).toEqual([]);
    act(() => observed[1].report(true));
    await waitFor(() => expect(frameDoc(view.container.firstElementChild!.children[1] as HTMLElement)).toContain('Words of the attached message'));
    expect(fetches).toEqual(['eml-b']);
  });

  it('does not decode again when the message is marked read', async () => {
    const view = render(<ConversationEmailBody email={forwarded('a')} allowExternal={false} onAllowExternal={() => {}} />);
    await waitFor(() => expect(frameDoc(view.container)).toContain('Words of the attached message'));
    view.rerender(<ConversationEmailBody email={forwarded('a', { $seen: true })} allowExternal={false} onAllowExternal={() => {}} />);
    await settle();
    expect(fetches).toEqual(['eml-a']);
    expect(frameDoc(view.container)).toContain('Words of the attached message');
  });

  it('drops a decode the message folded away from', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let release: (buffer: ArrayBuffer) => void = () => {};
    respond = () => new Promise((resolve) => { release = resolve; });
    const view = render(<ConversationEmailBody email={forwarded('a')} allowExternal={false} onAllowExternal={() => {}} />);
    await waitFor(() => expect(fetches).toEqual(['eml-a']));
    view.unmount();
    await act(async () => { release(new TextEncoder().encode(EML).buffer); await new Promise((r) => setTimeout(r, 20)); });
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});

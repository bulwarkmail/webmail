// A conversation message (phone thread view, Mountain View's unfolded
// messages) ran its own DOMPurify hook instead of the reader's sanitizer:
// every link got target=_blank, so a mailto:, tel: or relative link opened
// an empty tab; the mail's <style> was dropped although the frame isolates
// it; and blocked-image cells were collapsed twice, so the copy of the
// cell's own style kept for "Load images" was the collapsed one.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';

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
const { renderHooks, clearAllHooks } = await import('@/lib/plugin-hooks');

const BODY = `<style>.x { color: red; background: url(https://t.example/bg.gif) }</style>
<p class="x">hi</p>
<a id="web" href="https://site.example/a">web</a>
<a id="mail" href="mailto:a@b.example">mail</a>
<a id="tel" href="tel:+491234">call</a>
<a id="app" href="/settings">app</a>
<table><tr><td style="padding: 4px"><img src="https://t.example/cell.gif"></td></tr></table>`;

function frame() {
  const email = {
    id: 'e1', threadId: 't1', mailboxIds: { a: true }, keywords: { $seen: true },
    from: [{ name: 'Sender', email: 'sender@t.example' }], to: [{ email: 'me@example.org' }],
    subject: 's', receivedAt: '2026-09-26T10:00:00Z', size: 1, preview: 'hi', hasAttachment: false,
    htmlBody: [{ partId: '1', type: 'text/html' }], textBody: [], attachments: [],
    bodyValues: { '1': { value: BODY } },
  };
  const { container } = render(<ConversationEmailBody email={email as never} allowExternal={false} onAllowExternal={() => {}} />);
  const iframe = container.querySelector('iframe')!;
  return { iframe, srcdoc: iframe.getAttribute('srcdoc') ?? '' };
}

describe('conversation message sanitizer', () => {
  it('opens only web links in a new tab', () => {
    const { srcdoc } = frame();
    const anchor = (id: string) => new RegExp(`<a id="${id}"[^>]*>`).exec(srcdoc)?.[0] ?? '';
    expect(anchor('web')).toContain('target="_blank"');
    for (const id of ['mail', 'tel', 'app']) expect(anchor(id)).not.toContain('target=');
  });

  it('leaves the target alone on the rendered links as well', () => {
    const { iframe, srcdoc } = frame();
    // jsdom does not load srcdoc: put the sanitized body in by hand.
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = /<body[^>]*>([\s\S]*)<\/body>/.exec(srcdoc)![1];
    fireEvent.load(iframe);
    expect(doc.getElementById('web')!.getAttribute('target')).toBe('_blank');
    expect(doc.getElementById('mail')!.hasAttribute('target')).toBe(false);
  });

  it('keeps the mail\'s own <style>, without its remote address, as the reader does', () => {
    const { srcdoc } = frame();
    const body = /<body[^>]*>([\s\S]*)<\/body>/.exec(srcdoc)![1];
    expect(body).toContain('.x { color: red; background: url() }');
    expect(body).not.toContain('t.example/bg.gif');
  });

  it('keeps the cell\'s own style for when images are loaded, in a plugin-rendered body too', async () => {
    renderHooks.onRenderEmailBody.register('smime', (async () => ({ html: BODY, text: '', attachments: [], handledBy: 'smime' })) as never);
    try {
      const { iframe } = frame();
      await waitFor(() => expect(iframe.getAttribute('srcdoc')).toContain('data-blocked-collapsed-style'));
      expect(iframe.getAttribute('srcdoc')).toContain('data-blocked-collapsed-style="padding: 4px;"');
    } finally {
      clearAllHooks();
    }
  });
});

// Before its body arrived, a conversation message showed the list preview
// as if it were the body; the reader sets it apart, and says when a message
// has no body at all.
describe('conversation message without a loaded body', () => {
  const bodyless = (preview: string) => ({
    id: 'e2', threadId: 't1', mailboxIds: { a: true }, keywords: { $seen: true },
    from: [{ name: 'Sender', email: 'sender@t.example' }], to: [{ email: 'me@example.org' }],
    subject: 's', receivedAt: '2026-09-26T10:00:00Z', size: 1, preview, hasAttachment: false,
    htmlBody: [], textBody: [], attachments: [],
  });

  it('shows the preview set apart from a body', () => {
    const { container } = render(<ConversationEmailBody email={bodyless('First words') as never} allowExternal={false} onAllowExternal={() => {}} />);
    const shown = container.querySelector('[data-plugin-source="email-body"]')!;
    expect(shown.innerHTML).toBe('<div style="color: var(--color-muted-foreground); font-style: italic;">First words</div>');
  });

  it('says that there is no body', () => {
    const { container } = render(<ConversationEmailBody email={bodyless('') as never} allowExternal={false} onAllowExternal={() => {}} />);
    expect(container.querySelector('[data-plugin-source="email-body"]')!.textContent).toBe('no_body_content');
  });
});

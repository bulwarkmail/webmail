import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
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

const { ConversationEmailBody } = await import('../thread-conversation-view');
const { clearAllHooks, renderHooks } = await import('@/lib/plugin-hooks');
const { useThemeStore } = await import('@/stores/theme-store');
const { useAuthStore } = await import('@/stores/auth-store');
const { useSettingsStore } = await import('@/stores/settings-store');

describe('the sanitizer', () => {
  // A conversation message (phone thread view, Mountain View's unfolded
  // messages) ran its own DOMPurify hook instead of the reader's sanitizer:
  // every link got target=_blank, so a mailto:, tel: or relative link opened
  // an empty tab; the mail's <style> was dropped although the frame isolates
  // it; and blocked-image cells were collapsed twice, so the copy of the
  // cell's own style kept for "Load images" was the collapsed one.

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
});

describe('broken pictures', () => {
  // The reader hides a picture that fails to load (a dead or unreachable
  // address) instead of leaving the browser's broken-image box and its alt
  // text, which read as stray words in an image-only mail. A conversation
  // message kept them.

  describe('a broken picture in a conversation message', () => {
    it('is hidden once the body is wired up', () => {
      const email = {
        id: 'e1', threadId: 't1', mailboxIds: { a: true }, keywords: { $seen: true },
        from: [{ name: 'Sender', email: 'sender@t.example' }], to: [{ email: 'me@example.org' }],
        subject: 's', receivedAt: '2026-09-26T10:00:00Z', size: 1, preview: 'hi', hasAttachment: false,
        htmlBody: [{ partId: '1', type: 'text/html' }], textBody: [], attachments: [],
        bodyValues: { '1': { value: '<p>hi</p><img id="logo" src="https://dead.t.example/logo.png" alt="logo">' } },
      };
      const { container } = render(<ConversationEmailBody email={email as never} allowExternal onAllowExternal={() => {}} />);
      const iframe = container.querySelector('iframe')!;
      // jsdom does not load srcdoc: put the sanitized body in by hand.
      const doc = iframe.contentDocument!;
      doc.body.innerHTML = /<body[^>]*>([\s\S]*)<\/body>/.exec(iframe.getAttribute('srcdoc')!)![1];
      fireEvent.load(iframe);
      const img = doc.getElementById('logo') as HTMLImageElement;
      expect(img.style.display).toBe('');
      img.dispatchEvent(new Event('error'));
      expect(img.style.display).toBe('none');
    }, 30_000);
  });
});

describe('the frame layout', () => {
  // A conversation message's frame had a document of its own, short of the
  // reader's: a mail that set height:100% on its wrapper was clipped to a
  // sliver, Word mail kept its oversized paragraph gaps, and a mail's own
  // dark styles followed the operating system instead of the app's theme.

  function srcdocOf(html: string) {
    const email = {
      id: 'e1', threadId: 't1', mailboxIds: { a: true }, keywords: { $seen: true },
      from: [{ name: 'Sender', email: 'sender@t.example' }], to: [{ email: 'me@example.org' }],
      subject: 's', receivedAt: '2026-09-26T10:00:00Z', size: 1, preview: 'hi', hasAttachment: false,
      htmlBody: [{ partId: '1', type: 'text/html' }], textBody: [], attachments: [],
      bodyValues: { '1': { value: html } },
    };
    const { container } = render(<ConversationEmailBody email={email as never} allowExternal={false} onAllowExternal={() => {}} />);
    const iframe = container.querySelector('iframe')!;
    return { iframe, srcdoc: iframe.getAttribute('srcdoc') ?? '' };
  }

  const { resolvedTheme, activeThemeId } = useThemeStore.getState();
  afterEach(() => useThemeStore.setState({ resolvedTheme, activeThemeId }));

  describe('conversation message frame layout', () => {
    it('lets a height:100% wrapper grow to its content', () => {
      const { srcdoc } = srcdocOf('<div style="height:100%"><p>a long mail</p></div>');
      expect(srcdoc).toContain('[style*="height:100%"], [style*="height: 100%"] { height: auto !important; }');
      // After the mail's own <style>, so a height:100% there can't win.
      expect(srcdoc).toMatch(/<style>html,body\{height:auto!important[^<]*<\/style>(<style>[^<]*<\/style>)?<\/body>/);
    });

    it('tightens the paragraph spacing of Word mail', () => {
      const { srcdoc } = srcdocOf('<div class="WordSection1"><p class="MsoNormal">Hi</p></div>');
      expect(srcdoc).toContain('p.MsoNormal, li.MsoNormal, div.MsoNormal { margin: 0 0 6px; }');
    });

    it('applies a mail\'s own dark styles by the app\'s theme', () => {
      const mail = '<style>@media (prefers-color-scheme: dark) { body { background: #000 } }</style><p>hi</p>';
      useThemeStore.setState({ resolvedTheme: 'light' });
      const light = srcdocOf(mail);
      expect(light.srcdoc).not.toContain('prefers-color-scheme');
      expect(light.iframe.style.colorScheme).toBe('light');

      useThemeStore.setState({ resolvedTheme: 'dark' });
      const dark = srcdocOf(mail);
      expect(dark.srcdoc).toContain('@media (min-width: 0px) { body { background: #000 } }');
      expect(dark.srcdoc).toContain('style="color-scheme: dark;"');
      expect(dark.iframe.style.colorScheme).toBe('dark');
    });
  });
});

describe('decoding on demand', () => {
  // A conversation decodes a winmail.dat or an attached message only for a
  // message whose body is on screen, once per part: a sender who sends many
  // such messages, or big ones, can't make opening a conversation download and
  // parse all of them, and marking one read doesn't decode it again.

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
      const parse = vi.spyOn((await import('postal-mime')).default.prototype, 'parse');
      let release: (buffer: ArrayBuffer) => void = () => {};
      respond = () => new Promise((resolve) => { release = resolve; });
      const view = render(<ConversationEmailBody email={forwarded('a')} allowExternal={false} onAllowExternal={() => {}} />);
      await waitFor(() => expect(fetches).toEqual(['eml-a']));
      view.unmount();
      await act(async () => { release(new TextEncoder().encode(EML).buffer); await new Promise((r) => setTimeout(r, 20)); });
      expect(parse).not.toHaveBeenCalled();
      parse.mockRestore();
    });
  });
});

import { act, render, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import React from 'react';

vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
  useIsMobile: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', NoopResizeObserver);
const { EmailViewer } = await import('../email-viewer');
const { usePrintStore } = await import('@/stores/print-store');

// Ctrl+P on an open message printed the app itself: the toolbar, the plugin
// panel beside the message, and only as much of the body as fit the
// reader's fixed height. The reader now puts a print copy of the message
// next to the app, which app/print.css prints instead.
describe('the print copy for Ctrl+P', () => {
  const mailboxes = [
    { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
  ] as unknown as Mailbox[];

  const HTML = '<p class="hidden" id="main">Season one starts today</p><table border="1"><tr><td>Row</td></tr></table>';

  function htmlMail(): Email {
    return {
      id: 'e1', blobId: 'b1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
      from: [{ name: 'Call of Duty', email: 'news@example.com' }], to: [{ name: 'Bob', email: 'bob@example.com' }],
      subject: 'New trailer', receivedAt: '2026-11-03T00:09:00Z', preview: 'Season', hasAttachment: false, size: 100,
      textBody: [{ partId: '1', type: 'text/html' }], htmlBody: [{ partId: '1', type: 'text/html' }], attachments: [],
      bodyValues: { '1': { value: HTML, isTruncated: false } },
    } as unknown as Email;
  }

  let visible = true;

  beforeEach(() => {
    visible = true;
    // jsdom lays nothing out; the reader asks whether it is on screen.
    (HTMLElement.prototype as unknown as { checkVisibility: () => boolean }).checkVisibility = () => visible;
  });

  afterEach(() => {
    act(() => { window.dispatchEvent(new Event('afterprint')); });
    delete (HTMLElement.prototype as unknown as { checkVisibility?: unknown }).checkVisibility;
    vi.restoreAllMocks();
  });

  function printCopy(): HTMLElement | null {
    return document.body.querySelector(':scope > [data-print-root]');
  }

  describe('Ctrl+P on an open message', () => {
    it('prints an invitation with its card: when, where and who', async () => {
      const { InvitationPrintSync } = await import('@/lib/print/invitation-print');
      const card = { heading: 'Calendar Invitation', rows: [['Time', 'Thu 5 Nov, 13:00 to 14:00'], ['Location', 'Room 4'], ['Organized by', 'Anna Becker']] as Array<[string, string]> };
      const view = render(<>
        <EmailViewer email={htmlMail()} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />
        <InvitationPrintSync emailId="e1" print={card} />
      </>);
      act(() => { window.dispatchEvent(new Event('beforeprint')); });
      const box = printCopy()!.querySelector('[data-message-print-invitation]')!;
      expect(box.textContent).toContain('Calendar Invitation');
      expect(box.textContent).toContain('Thu 5 Nov, 13:00 to 14:00');
      expect(box.textContent).toContain('Room 4');
      expect(box.textContent).toContain('Anna Becker');
      act(() => { window.dispatchEvent(new Event('afterprint')); });
      // The card gone (another message opened): the next printout has no box.
      view.rerender(<EmailViewer email={htmlMail()} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />);
      act(() => { window.dispatchEvent(new Event('beforeprint')); });
      expect(printCopy()!.querySelector('[data-message-print-invitation]')).toBeNull();
    }, 30_000);

    it('prints the message alone, next to the app', () => {
      render(<EmailViewer email={htmlMail()} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />);
      expect(printCopy()).toBeNull();

      act(() => { window.dispatchEvent(new Event('beforeprint')); });

      const copy = printCopy()!;
      expect(copy).not.toBeNull();
      expect(copy.querySelector('h1')!.textContent).toBe('New trailer');
      expect(copy.textContent).toContain('Call of Duty <news@example.com>');
      expect(copy.textContent).toContain('Bob <bob@example.com>');

      // The body keeps out of the app's CSS: it sits in a shadow root.
      const body = copy.querySelector<HTMLElement>('[data-message-print-body]')!;
      expect(body.shadowRoot).not.toBeNull();
      expect(body.shadowRoot!.textContent).toContain('Season one starts today');
      expect(body.shadowRoot!.querySelector('table')).not.toBeNull();

      act(() => { window.dispatchEvent(new Event('afterprint')); });
      expect(printCopy()).toBeNull();
    }, 30_000);

    it('keeps remote content out while it is blocked, as the copy has no frame CSP', () => {
      const mail = htmlMail();
      mail.bodyValues = { '1': { value: '<p>Hello</p><img src="https://tracker.example/pixel.png"><div style="background:url(https://tracker.example/bg.png)">x</div>', isTruncated: false } } as Email['bodyValues'];
      render(<EmailViewer email={mail} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />);

      act(() => { window.dispatchEvent(new Event('beforeprint')); });

      const shadow = printCopy()!.querySelector<HTMLElement>('[data-message-print-body]')!.shadowRoot!;
      expect(shadow.textContent).toContain('Hello');
      expect(shadow.innerHTML).not.toContain('tracker.example');
    }, 30_000);

    it('prints a plain-text mail with its line breaks and its quote opened', () => {
      const mail = htmlMail();
      mail.textBody = [{ partId: '1', type: 'text/plain' }] as Email['textBody'];
      mail.htmlBody = [{ partId: '1', type: 'text/plain' }] as Email['htmlBody'];
      mail.bodyValues = { '1': { value: 'line one\nline two\n\nOn Monday you wrote:\n> the old question\n', isTruncated: false } } as Email['bodyValues'];
      render(<EmailViewer email={mail} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />);

      act(() => { window.dispatchEvent(new Event('beforeprint')); });

      const shadow = printCopy()!.querySelector<HTMLElement>('[data-message-print-body]')!.shadowRoot!;
      expect(shadow.querySelector('.plain')!.textContent).toContain('line one\nline two');
      expect(shadow.querySelector('style')!.textContent).toMatch(/\.plain \{ white-space: pre-wrap/);
      expect(shadow.querySelector('details')!.hasAttribute('open')).toBe(true);
    }, 30_000);

    it('leaves the copy out for a reader that is not on screen', () => {
      visible = false;
      render(<EmailViewer email={htmlMail()} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />);

      act(() => { window.dispatchEvent(new Event('beforeprint')); });

      expect(usePrintStore.getState().printing).toBe(true);
      expect(printCopy()).toBeNull();
    }, 30_000);

    it('prints nothing of its own with no message open', () => {
      render(<EmailViewer email={null} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />);

      act(() => { window.dispatchEvent(new Event('beforeprint')); });

      expect(printCopy()).toBeNull();
    }, 30_000);
  });
});

// Print opens an about:blank popup of the app and writes the message into it.
// A link in the message without target navigated that popup to the sender's
// page, which still held window.opener: the webmail tab, open to redirection
// (reverse tabnabbing). The sender's own target/rel came along as written too.
describe('links in the Print window', () => {
  const mailboxes = [
    { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
  ] as unknown as Mailbox[];

  const HTML = '<p>Hi</p><a id="plain" href="https://site.example/a">plain</a>'
    + '<a id="opener" href="https://site.example/b" target="_blank" rel="opener">opener</a>';

  function mail(): Email {
    return {
      id: 'e1', blobId: 'b1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
      from: [{ name: 'Alice', email: 'alice@example.com' }], to: [{ name: 'Bob', email: 'bob@example.com' }],
      subject: 'Hello there', receivedAt: '2026-01-01T00:00:00Z', preview: 'Hi', hasAttachment: false, size: 100,
      textBody: [], htmlBody: [{ partId: '1', type: 'text/html' }], attachments: [],
      bodyValues: { '1': { value: HTML, isTruncated: false } },
    } as unknown as Email;
  }

  afterEach(() => vi.restoreAllMocks());

  describe('print', () => {
    it('cuts the popup off from the app and opens its links in a new tab without opener', () => {
      const popupDoc = document.implementation.createHTMLDocument('print');
      let written = '';
      const popup = {
        opener: window as Window | null,
        document: {
          write: (html: string) => { written += html; },
          querySelectorAll: () => [],
          close: () => { popupDoc.documentElement.innerHTML = written; },
        },
        focus: vi.fn(),
        print: vi.fn(),
      };
      vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);

      render(<EmailViewer email={mail()} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />);
      fireEvent.click(screen.getAllByTitle('print')[0]);

      expect(popup.print).toHaveBeenCalled();
      expect(popup.opener).toBeNull();
      for (const id of ['plain', 'opener']) {
        const link = popupDoc.getElementById(id)!;
        expect(link.getAttribute('target')).toBe('_blank');
        expect(link.getAttribute('rel')).toBe('noopener noreferrer');
      }
    }, 30_000);
  });
});

// Printing a plain-text mail wrote its escaped text into the print window
// with no white-space rule, so every line break collapsed into one run-on
// paragraph, and a trailing ">" quote printed as the collapsed "•••" toggle
// with the quoted text left out.
describe('plain text in the Print window', () => {
  const mailboxes = [
    { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
  ] as unknown as Mailbox[];

  const TEXT = 'Hi Bob,\n\nline one\nline two\n\nOn Monday you wrote:\n> the old question\n> second quoted line\n';

  function plainMail(): Email {
    return {
      id: 'e1', blobId: 'b1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
      from: [{ name: 'Alice', email: 'alice@example.com' }], to: [{ name: 'Bob', email: 'bob@example.com' }],
      subject: 'Hello there', receivedAt: '2026-01-01T00:00:00Z', preview: 'Hi', hasAttachment: false, size: 100,
      textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }], attachments: [],
      bodyValues: { '1': { value: TEXT, isTruncated: false } },
    } as unknown as Email;
  }

  function printToDocument() {
    const popupDoc = document.implementation.createHTMLDocument('print');
    let written = '';
    const popup = {
      opener: window as Window | null,
      document: {
        write: (html: string) => { written += html; },
        querySelectorAll: () => [],
        close: () => { popupDoc.documentElement.innerHTML = written; },
      },
      focus: vi.fn(),
      print: vi.fn(),
    };
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    render(<EmailViewer email={plainMail()} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />);
    fireEvent.click(screen.getAllByTitle('print')[0]);
    expect(popup.print).toHaveBeenCalled();
    return popupDoc;
  }

  // The declarations of the print stylesheet's rules that apply to `el`.
  function appliedRules(doc: Document, el: Element): string {
    const css = Array.from(doc.querySelectorAll('style')).map((s) => s.textContent ?? '').join('\n');
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g);
    return Array.from(rules)
      .filter(([, selector]) => {
        try { return el.matches(selector.trim()); } catch { return false; }
      })
      .map(([, , body]) => body)
      .join(';');
  }

  afterEach(() => vi.restoreAllMocks());

  describe('printing a plain-text email', () => {
    it('keeps its line breaks', () => {
      const doc = printToDocument();
      const body = doc.querySelector('.body')!;

      expect(body.textContent).toContain('line one\nline two');
      expect(appliedRules(doc, body)).toMatch(/white-space:\s*pre-wrap/);
    }, 30_000);

    it('prints the trailing quote opened, without the toggle', () => {
      const doc = printToDocument();
      const details = doc.querySelector('.body details')!;

      expect(details.hasAttribute('open')).toBe(true);
      expect(details.textContent).toContain('> the old question');
      expect(appliedRules(doc, details.querySelector('summary')!)).toMatch(/display:\s*none/);
    }, 30_000);
  });
});

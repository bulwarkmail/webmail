// While a link check (onBeforeExternalLink) listens, a frame's web links go
// through the open-link page, so "Open in new tab" and a drag meet the check
// too. The frame decided that once, when it was wired: a check that
// registered later left the links with their raw address (security
// re-check, finding 3).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';

// A successful clipboard toast would mount a second, page-wide role=status.
vi.mock('@/stores/toast-store', async (importActual) => {
  const actual = await importActual<typeof import('@/stores/toast-store')>();
  return { ...actual, toast: { ...actual.toast, success: vi.fn() } };
});

const renders = vi.hoisted(() => ({ frame: 0 }));
vi.mock('../email-body-frame', async (importActual) => {
  const actual = await importActual<typeof import('../email-body-frame')>();
  return {
    EmailBodyFrame: (props: Parameters<typeof actual.EmailBodyFrame>[0]) => {
      renders.frame++;
      return actual.EmailBodyFrame(props);
    },
  };
});

vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => ({ enabled: false }), canWopiOpen: () => false }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
beforeEach(() => { vi.stubGlobal('ResizeObserver', NoopResizeObserver); });

const { ConversationEmailBody } = await import('../thread-conversation-view');
const { EmailBodyFrame } = await import('../email-body-frame');
const { clearAllHooks, uiHooks } = await import('@/lib/plugin-hooks');
const { resetLinkGateHolder } = await import('@/lib/link-gate-holder');

afterEach(() => {
  vi.unstubAllGlobals();
  act(() => clearAllHooks());
  resetLinkGateHolder();
});

function wired() {
  const email = {
    id: 'e1', threadId: 't1', mailboxIds: { a: true }, keywords: { $seen: true },
    from: [{ name: 'Sender', email: 'sender@t.example' }], to: [{ email: 'me@example.org' }],
    subject: 's', receivedAt: '2026-09-26T10:00:00Z', size: 1, preview: 'hi', hasAttachment: false,
    htmlBody: [{ partId: '1', type: 'text/html' }], textBody: [], attachments: [],
    bodyValues: { '1': { value: '<p>hi</p><a id="web" href="https://site.example/a">web</a><a id="mail" href="mailto:a@b.example">mail</a>' } },
  };
  const { container } = render(<ConversationEmailBody email={email as never} allowExternal={false} onAllowExternal={() => {}} />);
  const iframe = container.querySelector('iframe')!;
  const doc = iframe.contentDocument!;
  doc.body.innerHTML = /<body[^>]*>([\s\S]*)<\/body>/.exec(iframe.getAttribute('srcdoc')!)![1];
  fireEvent.load(iframe);
  return doc;
}

describe('a link check that registers after the frame was wired', () => {
  it('wires an ordinary message without rendering the frame again', () => {
    const ref = createRef<HTMLIFrameElement>();
    const srcDoc = '<a data-bulwark-href="https://site.example/a">web</a>';
    renders.frame = 0;
    render(<EmailBodyFrame frameRef={ref} srcDoc={srcDoc} title="body" emailId="e1" style={{}}
      printable recolorDark={false} ownDarkStyles={false} remoteContentAllowed={false}
      reading={{} as never} fit={{ enabled: false }} downloadsOffRef={{ current: false }}
      selectionMenu={{ openRef: { current: () => false } }} onCidLink={() => {}} cidParts={new Map()} />);
    const iframe = ref.current!;
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = srcDoc;
    fireEvent.load(iframe);
    expect(doc.querySelector('a')!.href).toBe('https://site.example/a');
    expect(renders.frame).toBe(1);
  });

  it('leaves the status and menu to the browser while links carry their own address', () => {
    const doc = wired();
    const web = doc.getElementById('web')!;
    fireEvent.mouseOver(web);
    expect(screen.queryByRole('status')).toBeNull();
    expect(fireEvent.contextMenu(web)).toBe(true);
    const check = actRegister();
    fireEvent.focusIn(web);
    expect(screen.getByRole('status')).toHaveTextContent('https://site.example/a');
    act(() => check.dispose());
    expect(screen.queryByRole('status')).toBeNull();
    expect(fireEvent.contextMenu(web)).toBe(true);
  });

  it('clips a long host from its start independently of the path', () => {
    const doc = wired();
    const web = doc.getElementById('web')!;
    const host = 'https://accounts.example.com.' + 'a'.repeat(60) + '.attacker.test';
    web.setAttribute('href', host + '/login');
    actRegister();
    fireEvent.mouseOver(web);
    const authority = screen.getByText(host);
    expect(authority).toHaveAttribute('dir', 'ltr');
    expect(authority.parentElement).toHaveAttribute('dir', 'rtl');
    expect(authority.parentElement).toHaveClass('truncate', 'shrink-0');
    expect(screen.getByRole('status')).toHaveTextContent(host + '/login');
  });

  it('updates the same empty live region on first focus, switching links and leaving', () => {
    const doc = wired();
    const web = doc.getElementById('web')!;
    const other = doc.createElement('a');
    other.href = 'https://other.example/b';
    doc.body.appendChild(other);
    actRegister();
    const status = screen.getByRole('status');
    expect(status).toBeEmptyDOMElement();
    act(() => web.focus());
    expect(status).toHaveTextContent('https://site.example/a');
    expect(doc.activeElement).toBe(web);
    act(() => other.focus());
    expect(status).toHaveTextContent('https://other.example/b');
    expect(doc.activeElement).toBe(other);
    act(() => other.blur());
    expect(screen.getByRole('status')).toBe(status);
    expect(status).toBeEmptyDOMElement();
  });

  it('offers separate commands for selected text and the link address', () => {
    const doc = wired();
    actRegister();
    const link = doc.getElementById('web')!;
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const menu = () => {
      doc.getSelection()!.selectAllChildren(link);
      expect(fireEvent.contextMenu(link, { clientX: 10, clientY: 20 })).toBe(false);
      expect(screen.getByTestId('reader-selection-copy')).toBeVisible();
      expect(screen.getByTestId('reader-copy-link')).toBeVisible();
    };
    menu();
    fireEvent.click(screen.getByTestId('reader-selection-copy'));
    expect(writeText).toHaveBeenNthCalledWith(1, 'web');
    menu();
    fireEvent.click(screen.getByTestId('reader-copy-link'));
    expect(writeText).toHaveBeenNthCalledWith(2, 'https://site.example/a');
  });

  it('shows the destination outside the mail on hover and focus, and copies it from the menu', () => {
    const doc = wired();
    actRegister();
    const web = doc.getElementById('web')!;
    const gated = web.getAttribute('href');
    expect(gated).toMatch(/\/open-link#/);
    web.innerHTML = '<strong title="Other address">Click</strong>';
    fireEvent.mouseOver(web.firstChild!);
    expect(screen.getByRole('status')).toHaveTextContent('https://site.example/a');
    fireEvent.mouseOut(web.firstChild!);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    fireEvent.focusIn(web);
    expect(screen.getByRole('status')).toHaveTextContent('https://site.example/a');
    fireEvent.focusOut(web);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();

    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    expect(fireEvent.contextMenu(web.firstChild!)).toBe(false);
    fireEvent.click(screen.getByTestId('reader-copy-link'));
    expect(writeText).toHaveBeenCalledWith('https://site.example/a');
    expect(web.getAttribute('href')).toBe(gated);
  });

  it('sends the frame\'s web links through the open-link page, and gives them back when it goes', () => {
    const doc = wired();
    const web = doc.getElementById('web')!;
    expect(web.getAttribute('href')).toBe('https://site.example/a');

    const check = actRegister();
    expect(web.getAttribute('href')).toMatch(/\/open-link#[0-9a-f]{32}$/);
    expect(doc.getElementById('mail')!.getAttribute('href')).toBe('mailto:a@b.example');

    act(() => check.dispose());
    expect(web.getAttribute('href')).toBe('https://site.example/a');
  });
});

function actRegister() {
  let check!: { dispose: () => void };
  act(() => { check = uiHooks.onBeforeExternalLink.register('check', () => true); });
  return check;
}

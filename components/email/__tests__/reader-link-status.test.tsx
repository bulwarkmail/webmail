import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ReaderLinkStatus } from '../reader-link-status';

function routed(html = '<a href="https://site.example/a">web</a>') {
  const view = render(<section data-reader-pane><button>action</button><iframe /></section>);
  const pane = view.container.querySelector('section')!;
  const iframe = pane.querySelector('iframe')!;
  const doc = iframe.contentDocument!;
  doc.body.innerHTML = html;
  const frame = { iframe, doc, mode: 'routed' as const, srcDoc: html };
  const status = render(<ReaderLinkStatus frame={frame} />);
  return { pane, iframe, doc, ...status };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('routed link status polling', () => {
  it('skips frames without web links even inside an active pane', () => {
    const { pane } = routed('<a href="mailto:a@b.example">mail</a><a href="#here">here</a>');
    fireEvent.pointerEnter(pane);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('runs only while the visible pane contains the pointer or focus and cleans up on unmount', async () => {
    const { pane, unmount } = routed();
    expect(vi.getTimerCount()).toBe(0);
    fireEvent.pointerEnter(pane);
    expect(vi.getTimerCount()).toBe(1);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    expect(vi.getTimerCount()).toBe(0);
    hidden.mockReturnValue(false);
    fireEvent(document, new Event('visibilitychange'));
    expect(vi.getTimerCount()).toBe(1);
    const action = pane.querySelector('button')!;
    act(() => action.focus());
    fireEvent.pointerLeave(pane);
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => action.blur());
    expect(vi.getTimerCount()).toBe(0);
    fireEvent.pointerEnter(pane);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    fireEvent.pointerEnter(pane);
    act(() => action.focus());
    fireEvent(document, new Event('visibilitychange'));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not start while hidden and stops when the document is replaced', () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const { pane, iframe } = routed();
    fireEvent.pointerEnter(pane);
    expect(vi.getTimerCount()).toBe(0);
    hidden.mockReturnValue(false);
    fireEvent(document, new Event('visibilitychange'));
    expect(vi.getTimerCount()).toBe(1);
    vi.spyOn(iframe, 'contentDocument', 'get').mockReturnValue(document.implementation.createHTMLDocument());
    act(() => { vi.advanceTimersByTime(120); });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts on frame focus alone and clears the address and timer on exit', async () => {
    const { iframe, doc } = routed();
    await act(async () => {
      doc.querySelector('a')!.focus();
      // jsdom sets activeElement to the frame but skips the parent blur.
      window.dispatchEvent(new Event('blur'));
    });
    expect(document.activeElement).toBe(iframe);
    act(() => { vi.advanceTimersByTime(120); });
    expect(screen.getByRole('status')).toHaveTextContent('https://site.example/a');
    const outside = render(<button>outside</button>);
    act(() => outside.getByText('outside').focus());
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(vi.getTimerCount()).toBe(0);
  });
});

// #2213: Firefox returns null from iframe.contentWindow.getComputedStyle() while
// the iframe (or an ancestor such as mvAwaitingConversation / an inactive Pro
// tab) is display:none. Wiring the frame then used to crash inside
// applyEmailDarkMode after removing bulwark-dark-pending and marking the
// document converted, leaving black #1a1a1a text on the dark background once
// the container became visible again.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { createRef } from 'react';
import { EmailBodyFrame } from '../email-body-frame';
import { DARK_PENDING_CLASS, applyEmailDarkMode, contrastRatio, parseColor } from '@/lib/email-dark-mode';

type ObserverEntry = { target: Element; callback: ResizeObserverCallback };

const observed: ObserverEntry[] = [];

class TrackingResizeObserver {
  private callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }
  observe(target: Element) {
    observed.push({ target, callback: this.callback });
  }
  unobserve(target: Element) {
    for (let i = observed.length - 1; i >= 0; i--) {
      if (observed[i].target === target && observed[i].callback === this.callback) observed.splice(i, 1);
    }
  }
  disconnect() {
    for (let i = observed.length - 1; i >= 0; i--) {
      if (observed[i].callback === this.callback) observed.splice(i, 1);
    }
  }
}

function triggerResize(target: Element) {
  for (const entry of [...observed]) {
    if (entry.target === target) entry.callback([], {} as ResizeObserver);
  }
}

afterEach(() => {
  observed.length = 0;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('hidden iframe in Firefox (null getComputedStyle)', () => {
  it('defers dark-mode wiring while hidden and recolours text once the frame becomes visible', () => {
    vi.stubGlobal('ResizeObserver', TrackingResizeObserver);
    const ref = createRef<HTMLIFrameElement>();
    const srcDoc = '<p id="msg" style="color:#1a1a1a">Hello from inbox</p><a id="lnk" data-bulwark-href="https://example.test/x">link</a>';

    render(
      <EmailBodyFrame
        frameRef={ref}
        srcDoc={srcDoc}
        title="body"
        emailId="e1"
        style={{}}
        printable
        recolorDark
        ownDarkStyles={false}
        remoteContentAllowed={false}
        reading={{ textFactor: 1, minFontSize: 0, overrideStyles: false, pauseImages: false } as never}
        fit={{ enabled: false }}
        downloadsOffRef={{ current: false }}
        selectionMenu={{ openRef: { current: () => false } }}
        onCidLink={() => {}} cidParts={new Map()}
      />,
    );

    const iframe = ref.current!;
    const doc = iframe.contentDocument!;
    const win = doc.defaultView!;
    doc.documentElement.className = DARK_PENDING_CLASS;
    doc.body.innerHTML = srcDoc;

    // Simulate Firefox returning null from getComputedStyle while display:none.
    const realGetComputedStyle = win.getComputedStyle.bind(win);
    let hidden = true;
    vi.spyOn(win, 'getComputedStyle').mockImplementation(((el: Element, pseudo?: string | null) => {
      if (hidden) return null as unknown as CSSStyleDeclaration;
      return realGetComputedStyle(el, pseudo);
    }) as typeof win.getComputedStyle);

    // Load fires while the wrapper is hidden (e.g. mvAwaitingConversation on Calendar -> Inbox).
    fireEvent.load(iframe);

    // Must stay pending rather than stripping the class and leaving dark text.
    expect(doc.documentElement.classList.contains(DARK_PENDING_CLASS)).toBe(true);

    // Container becomes visible again: ResizeObserver fires and getComputedStyle works.
    hidden = false;
    triggerResize(iframe);

    expect(doc.documentElement.classList.contains(DARK_PENDING_CLASS)).toBe(false);
    const msg = doc.getElementById('msg')!;
    const text = parseColor(realGetComputedStyle(msg).color, doc)!;
    const darkBg = { r: 20, g: 20, b: 20, a: 1 };
    expect(contrastRatio(text, darkBg)).toBeGreaterThan(4.5);
    expect(doc.getElementById('lnk')!.getAttribute('href')).toBe('https://example.test/x');
  });

  it('applyEmailDarkMode does not mark a document converted or drop pending class when getComputedStyle returns null', () => {
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    try {
      const doc = frame.contentDocument!;
      const win = doc.defaultView!;
      doc.documentElement.className = DARK_PENDING_CLASS;
      doc.body.innerHTML = '<p id="p" style="color:#1a1a1a">Dark mode text</p>';

      const realGetComputedStyle = win.getComputedStyle.bind(win);
      let hidden = true;
      vi.spyOn(win, 'getComputedStyle').mockImplementation(((el: Element, pseudo?: string | null) => {
        if (hidden) return null as unknown as CSSStyleDeclaration;
        return realGetComputedStyle(el, pseudo);
      }) as typeof win.getComputedStyle);

      applyEmailDarkMode(doc, { canvas: { r: 20, g: 20, b: 20, a: 1 } });
      expect(doc.documentElement.classList.contains(DARK_PENDING_CLASS)).toBe(true);

      hidden = false;
      applyEmailDarkMode(doc, { canvas: { r: 20, g: 20, b: 20, a: 1 } });
      expect(doc.documentElement.classList.contains(DARK_PENDING_CLASS)).toBe(false);
      const text = parseColor(realGetComputedStyle(doc.getElementById('p')!).color, doc)!;
      expect(contrastRatio(text, { r: 20, g: 20, b: 20, a: 1 })).toBeGreaterThan(4.5);
    } finally {
      frame.remove();
    }
  });
});

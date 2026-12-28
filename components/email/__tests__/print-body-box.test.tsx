// @vitest-environment jsdom
// The message keeps to its own box on paper: jsdom has no layout, so the rule that does it is pinned.
import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessagePrint, type MessagePrintFields } from '../message-print';
import { fitPrintedBody } from '../message-print-fit';
import { printMessageInWindow } from '../message-print-window';

const fields: MessagePrintFields = { subject: 'Order', sender: 'a@b.example', to: '', cc: '', date: '', attachments: '', bodyHtml: '<p>x</p>', plain: false };
const boxed = (css: string, selector: string) => {
  const rule = new RegExp(`${selector.replace(/[.:]/g, '\\$&')} \\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  return ['display: flow-root', 'position: relative', 'transform: translate(0)', 'overflow-x: visible', 'overflow-y: clip', 'overflow-wrap: break-word'].filter((part) => !rule.includes(part));
};

describe('the body of a printout', () => {
  it('stays in its box in the print window', () => {
    const write = vi.fn();
    const win = { document: { write, close: () => {}, images: [], querySelectorAll: () => [], fonts: { ready: Promise.resolve() } }, addEventListener: () => {}, focus: () => {}, print: () => {}, close: () => {} };
    printMessageInWindow([fields, fields], { externalBlocked: true, openedWindow: win as never, labels: { from: 'From', to: 'To', cc: 'Cc', date: 'Date', attachments: 'Attachments' } });
    expect(boxed(write.mock.calls[0][0], '.body')).toEqual([]);
  });

  it('stays in its box in the page\'s own print copy', () => {
    render(<MessagePrint fields={fields} />);
    const css = document.querySelector('[data-message-print-body]')!.shadowRoot!.querySelector('style')!.textContent!;
    expect(boxed(css, ':host')).toEqual([]);
  });
});

describe('an invitation in the print window', () => {
  it('has its date, place and organiser on paper', () => {
    const write = vi.fn();
    const win = { document: { write, close: () => {}, images: [], querySelectorAll: () => [], fonts: { ready: Promise.resolve() } }, addEventListener: () => {}, focus: () => {}, print: () => {}, close: () => {} };
    const invitation = { heading: 'Invitation', rows: [['When', 'Monday, 10:00'], ['Where', 'Room <1>']] as Array<[string, string]> };
    printMessageInWindow({ ...fields, invitation }, { externalBlocked: true, openedWindow: win as never, labels: { from: 'From', to: 'To', cc: 'Cc', date: 'Date', attachments: 'Attachments' } });
    const page = new DOMParser().parseFromString(write.mock.calls[0][0], 'text/html');
    const text = page.querySelector('[data-print-invitation]')?.textContent;
    expect(text).toContain('Invitation');
    expect(text).toContain('When: Monday, 10:00');
    expect(text).toContain('Where: Room <1>');
  });
});

describe('a body that is wider than anything readable', () => {
  // A least width beats a greatest one, and the right side would run off the paper.
  it('lets go of the least width a layout asks for, in both printouts', () => {
    const write = vi.fn();
    const win = { document: { write, close: () => {}, images: [], querySelectorAll: () => [], fonts: { ready: Promise.resolve() } }, addEventListener: () => {}, focus: () => {}, print: () => {}, close: () => {} };
    printMessageInWindow([fields], { externalBlocked: true, openedWindow: win as never, labels: { from: 'From', to: 'To', cc: 'Cc', date: 'Date', attachments: 'Attachments' } });
    render(<MessagePrint fields={fields} />);
    const copy = document.querySelector('[data-message-print-body]')!.shadowRoot!.querySelector('style')!.textContent!;
    expect(write.mock.calls[0][0]).toMatch(/\.body\[data-print-squeeze\] \* \{ min-width: 0 !important; max-width: 100% !important;/);
    expect(copy).toMatch(/:host\(\[data-print-squeeze\]\) \* \{ min-width: 0 !important; max-width: 100% !important;/);
  });
});

describe('a body that is fitted to the sheet', () => {
  /** A body whose content reaches `right` pixels from its left edge, and `before` pixels in front of it. */
  function body(html: string, right: number, before = 0): HTMLElement {
    document.body.innerHTML = `<div data-print-root="" style="color: red"><div class="body">${html}</div></div>`;
    const box = document.querySelector<HTMLElement>('.body')!;
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(680);
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(right);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return new DOMRect(this === box ? 0 : -before, 0, 680 + before, 10);
    });
    return box;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('keeps its size and its text when it fits', () => {
    const html = '<p>A <b>short</b> line and https://example.com/page</p>';
    const box = body(html, 680);
    fitPrintedBody(box);
    expect(box.outerHTML).toBe(`<div class="body" style="">${html}</div>`);
    expect(box.parentElement!.getAttribute('style')).toBe('color: red');
  });

  it('lets a long address break, in a table too', () => {
    const address = `https://links.example/?url=${'a%2F'.repeat(40)}`;
    const box = body(`<table><tbody><tr><td>See ${address} now</td></tr></tbody></table>`, 680);
    fitPrintedBody(box);
    const word = box.querySelector<HTMLElement>('td > span')!;
    expect(word.textContent).toBe(address);
    expect(word.style.getPropertyValue('overflow-wrap')).toBe('anywhere');
    expect(box.textContent).toBe(`See ${address} now`);
  });

  it('is printed smaller when it is wider, also to the left', () => {
    for (const wide of [() => body('<table></table>', 1360), () => body('<table dir="rtl"></table>', 680, 680)]) {
      const box = wide();
      fitPrintedBody(box);
      expect(box.style.minWidth).toBe('1360px');
      expect(box.style.getPropertyValue('zoom')).toBe('0.5');
      expect(box.hasAttribute('data-print-squeeze')).toBe(false);
      vi.restoreAllMocks();
    }
  });

  it('breaks words before it gets too small to read', () => {
    const box = body('<table></table>', 5000);
    fitPrintedBody(box);
    expect(box.style.minWidth).toBe('1400px');
    expect(box.hasAttribute('data-print-squeeze')).toBe(true);
    // The next message in the same box starts over.
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(680);
    fitPrintedBody(box);
    expect([box.style.minWidth, box.style.getPropertyValue('zoom'), box.hasAttribute('data-print-squeeze')]).toEqual(['', '', false]);
  });
});

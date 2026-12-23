// @vitest-environment jsdom
// The message keeps to its own box on paper: jsdom has no layout, so the rule that does it is pinned.
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MessagePrint, type MessagePrintFields } from '../message-print';
import { printMessageInWindow } from '../message-print-window';

const fields: MessagePrintFields = { subject: 'Order', sender: 'a@b.example', to: '', cc: '', date: '', attachments: '', bodyHtml: '<p>x</p>', plain: false };
const boxed = (css: string, selector: string) => {
  const rule = new RegExp(`${selector.replace(/[.:]/g, '\\$&')} \\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  return ['position: relative', 'overflow: hidden', 'contain: paint', 'min-width: min-content'].filter((part) => !rule.includes(part));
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

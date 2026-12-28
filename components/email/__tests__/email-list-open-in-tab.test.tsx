import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { EmailList } from '../email-list';

// Tabs: Enter on a row and a middle click open its message in a tab. Enter is the row's own
// key, a click on it, so the list has to take it first.

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-email-drag', () => ({ useEmailDrag: () => ({ dragHandlers: {}, isDragging: false }) }));
vi.mock('@/components/ui/avatar', () => ({ Avatar: () => null }));

const initial = useEmailStore.getState();
const inbox = { id: 'inbox', name: 'inbox', role: 'inbox', accountId: 'c', totalEmails: 1, unreadEmails: 0, totalThreads: 1, unreadThreads: 0 } as Mailbox;
const mail = { id: 'm1', threadId: 't1', blobId: 'b1', mailboxIds: { inbox: true }, keywords: { $seen: true }, subject: 'Plans', receivedAt: '2026-10-01T09:00:00Z', from: [{ email: 'a@example.invalid' }], size: 1, hasAttachment: false } as Email;

beforeEach(() => {
  useAuthStore.setState({ activeAccountId: 'test', client: { getAccountId: () => 'c', getSieveAccountId: () => null, getCapabilities: () => ({}) }, getClientForAccount: () => undefined } as never);
  useEmailStore.setState(initial, true);
  useEmailStore.setState({ emails: [mail], mailboxes: [inbox], selectedMailbox: 'inbox', totalEmails: 1 });
  // Give jsdom's virtualized rows a layout so they render.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(600);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const height = this.hasAttribute('data-index') ? 60 : 300;
    return { x: 0, y: 0, width: 600, height, top: 0, left: 0, right: 600, bottom: height, toJSON: () => ({}) } as DOMRect;
  });
});
afterEach(() => vi.restoreAllMocks());

function show(tabs: boolean) {
  const onOpenInTab = vi.fn();
  const onEmailSelect = vi.fn();
  const { container } = render(<EmailList emails={[mail]} onEmailSelect={onEmailSelect} onOpenInTab={tabs ? onOpenInTab : undefined} />);
  return { row: container.querySelector<HTMLElement>('[data-row-key]')!, onOpenInTab, onEmailSelect };
}

describe('a row of the list in Pro', () => {
  it('opens in a tab in front with Enter, and behind with a middle click, selecting nothing', () => {
    const { row, onOpenInTab, onEmailSelect } = show(true);
    fireEvent.keyDown(row, { key: 'Enter' });
    fireEvent(row, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    expect(onOpenInTab.mock.calls.map(([email, where]) => [(email as Email).id, where])).toEqual([['m1', 'front'], ['m1', 'background']]);
    expect(onEmailSelect).not.toHaveBeenCalled();
  });

  it('opens behind with Shift and a double click, and leaves the ticks as they were', () => {
    const { row, onOpenInTab, onEmailSelect } = show(true);
    fireEvent.click(row, { shiftKey: true, detail: 1 });
    fireEvent.click(row, { shiftKey: true, detail: 2 });
    fireEvent.doubleClick(row, { shiftKey: true, detail: 2 });
    expect(onOpenInTab.mock.calls.map(([email, where]) => [(email as Email).id, where])).toEqual([['m1', 'background']]);
    expect(useEmailStore.getState().selectedEmailKeys.size).toBe(0);
    expect(onEmailSelect).not.toHaveBeenCalled();
  });

  it('leaves Enter to a button in the row, and with a modifier', () => {
    const { row, onOpenInTab } = show(true);
    fireEvent.keyDown(row, { key: 'Enter', ctrlKey: true });
    const inside = row.querySelector('button, input');
    if (inside) fireEvent.keyDown(inside, { key: 'Enter' });
    expect(onOpenInTab).not.toHaveBeenCalled();
  });

  it('is a click with Enter outside Pro, as before', () => {
    const { row, onEmailSelect } = show(false);
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(onEmailSelect).toHaveBeenCalledTimes(1);
  });
});

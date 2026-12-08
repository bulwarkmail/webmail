import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useAccountStore } from '@/stores/account-store';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { EmailList } from '../email-list';

// #1985: a conversation row shows a star while any of its messages has one.
// Its star buttons say so, and hand the whole conversation over so the star
// comes off every message, not only the newest one.

vi.mock('@/stores/toast-store', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-email-drag', () => ({ useEmailDrag: () => ({ dragHandlers: {}, isDragging: false }) }));
vi.mock('@/components/ui/avatar', () => ({ Avatar: () => null }));

const initial = useEmailStore.getState();
const initialAccounts = useAccountStore.getState();
const inbox = { id: 'inbox', name: 'inbox', role: 'inbox', accountId: 'c',
  totalEmails: 2, unreadEmails: 0, totalThreads: 1, unreadThreads: 0,
  myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetKeywords: true } } as Mailbox;

const mail = (id: string, receivedAt: string, keywords: Record<string, boolean>): Email => ({
  id, threadId: 't1', blobId: `b-${id}`, mailboxIds: { inbox: true }, keywords: { $seen: true, ...keywords },
  subject: 'Planning', receivedAt, from: [{ email: 'someone@example.invalid' }], size: 1, hasAttachment: false,
} as Email);

// Only the older message carries the star.
const older = mail('older', '2026-10-01T08:00:00Z', { $flagged: true });
const newest = mail('newest', '2026-10-01T09:00:00Z', {});

beforeEach(() => {
  useAuthStore.setState({ activeAccountId: 'test', client: { getAccountId: () => 'c', getSieveAccountId: () => null, getCapabilities: () => ({}) }, getClientForAccount: () => undefined } as never);
  useSettingsStore.setState({
    interfaceLayout: 'default', disableThreading: false, hoverActions: ['star'],
    emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }, { id: 'home', label: 'Home', color: 'green' }],
    nestedTags: false,
  } as never);
  useEmailStore.setState(initial, true);
  useAccountStore.setState(initialAccounts, true);
  useEmailStore.setState({ emails: [newest, older], mailboxes: [inbox], selectedMailbox: 'inbox', totalEmails: 2 });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(600);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const height = this.hasAttribute('data-index') ? 60 : 300;
    return { x: 0, y: 0, width: 600, height, top: 0, left: 0, right: 600, bottom: height, toJSON: () => ({}) } as DOMRect;
  });
});
afterEach(() => { vi.restoreAllMocks(); });

const conversationRow = (container: HTMLElement) => container.querySelector('[data-thread-keys="newest older"]') as HTMLElement;

describe('the star of a collapsed conversation row (#1985)', () => {
  it('reads as starred on the hover button and covers every message', () => {
    const onToggleStar = vi.fn();
    const { container } = render(<EmailList emails={[newest, older]} onToggleStar={onToggleStar} />);

    fireEvent.pointerOver(conversationRow(container));
    const star = container.querySelector('[data-testid="hover-action-star"]') as HTMLElement;
    expect(star.getAttribute('title')).toBe('unstar');
    fireEvent.click(star);
    expect(onToggleStar).toHaveBeenCalledTimes(1);
    const [email, conversation] = onToggleStar.mock.calls[0];
    expect((email as Email).id).toBe('newest');
    expect((conversation as Email[]).map((e) => e.id).sort()).toEqual(['newest', 'older']);
  });

  it('offers Unstar in the row menu and covers every message', () => {
    const onToggleStar = vi.fn();
    const { container } = render(<EmailList emails={[newest, older]} onToggleStar={onToggleStar} />);

    fireEvent.contextMenu(conversationRow(container));
    fireEvent.click(screen.getByTestId('ctx-unstar'));
    expect(onToggleStar).toHaveBeenCalledTimes(1);
    const [, conversation] = onToggleStar.mock.calls[0];
    expect((conversation as Email[]).map((e) => e.id).sort()).toEqual(['newest', 'older']);
  });
});

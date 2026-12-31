import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { mailOrigin, markOrigin } from '@/lib/mail-origin';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';

// A row's menu can stay open while the list behind it changes.

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-email-drag', () => ({ useEmailDrag: () => ({ dragHandlers: {}, isDragging: false }) }));
vi.mock('@/components/ui/avatar', () => ({ Avatar: () => null }));
const menu = vi.hoisted(() => ({ props: null as Record<string, ((...args: unknown[]) => void) | undefined> | null }));
vi.mock('../email-context-menu', () => ({
  EmailContextMenu: (props: Record<string, unknown>) => { menu.props = props as typeof menu.props; return null; },
}));

const { EmailList } = await import('../email-list');

const client = makeClientDouble({ getAccountId: () => 'a' });
const message = (id: string, account: string) => markOrigin({
  id, threadId: 't', subject: `${account} ${id}`, receivedAt: `2026-11-11T1${id === 'm1' ? 1 : 0}:00:00Z`, keywords: {}, mailboxIds: { in: true },
  from: [{ email: 'sam@example.org' }], to: [], size: 1, hasAttachment: false, preview: '',
}, mailOrigin(client.getServerUrl(), 'a', account)) as unknown as Email;
const box = (id: string, accountId: string) => ({
  id, originalId: 'in', name: id, role: 'inbox', accountId, isShared: accountId !== 'a', totalEmails: 2, unreadEmails: 2, totalThreads: 1, unreadThreads: 1,
  sortOrder: 0, isSubscribed: true, myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true },
}) as unknown as Mailbox;
const before = [message('m1', 'a'), message('m5', 'a')];
const after = [message('m1', 'b'), message('m7', 'b')];

beforeEach(() => {
  for (const [name, value] of [['offsetHeight', 300], ['offsetWidth', 600]] as const) vi.spyOn(HTMLElement.prototype, name, 'get').mockReturnValue(value);
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(600);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const height = this.hasAttribute('data-index') ? 60 : 300;
    return { x: 0, y: 0, width: 600, height, top: 0, left: 0, right: 600, bottom: height, toJSON: () => ({}) } as DOMRect;
  });
  useSettingsStore.setState({ interfaceLayout: 'default' } as never);
  useAuthStore.setState({
    client, activeAccountId: 'me', isAuthenticated: true,
    getClientForAccount: ((id: string) => (id === 'me' ? client : undefined)) as never, getAllConnectedClients: (() => new Map([['me', client]])) as never,
  });
  useEmailStore.setState({ ...useEmailStore.getInitialState(), emails: before, mailboxes: [box('in', 'a'), box('b:in', 'b')], selectedMailbox: 'in', totalEmails: 2 }, true);
});
afterEach(() => { vi.restoreAllMocks(); menu.props = null; });

const entries: Array<[string, ...unknown[]]> = [
  ['onMarkAsRead', true], ['onToggleStar'], ['onTogglePinned'], ['onDelete'], ['onArchive'], ['onMarkAsSpam'], ['onUndoSpam'], ['onSetTag', 'x'], ['onMoveToMailbox', 'p'],
];

describe.each([['one row per conversation', false], ['one row per message', true]])('the menu of a row, %s', (_name, disableThreading) => {
  describe.each([['on its way', before], ['in', after]])('with the next list %s', (_state, listed) => {
    it.each(entries)('%s is about the message it was opened for', (entry, ...args) => {
      useSettingsStore.setState({ disableThreading });
      const named: string[] = [];
      const note = (...given: unknown[]) => { named.push(...given.flat().filter((g): g is Email => !!g && typeof g === 'object' && 'subject' in g).map((email) => email.subject!)); };
      const handlers = Object.fromEntries(entries.map(([name]) => [name, note]));
      const view = render(<EmailList emails={before} {...handlers} />);
      fireEvent.contextMenu(screen.getByText('a m1'));
      act(() => { useEmailStore.setState({ selectedMailbox: 'b:in', emails: listed }); });
      view.rerender(<EmailList emails={listed} {...handlers} />);
      act(() => { menu.props?.[entry]?.(...args); });
      expect(named).toContain('a m1');
      expect(named.filter((subject) => subject.startsWith('b'))).toEqual([]);
    });
  });
});

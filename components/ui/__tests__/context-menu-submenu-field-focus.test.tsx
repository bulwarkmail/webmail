import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextMenu, ContextMenuItem, ContextMenuSubMenu } from '../context-menu';
import { MoveFolderList } from '@/components/email/move-target-list';
import { CalendarColorPicker } from '@/components/settings/calendar-management-settings';
import type { Mailbox } from '@/lib/jmap/types';
import { buildMoveMenu } from '@/lib/move-menu';

// Hovering another entry closes an open submenu after a moment, but not
// while a field in it has the focus: a color input's system dialog may be
// up (#1366). The Move list's filter takes the focus as the list opens;
// empty, it kept the list open over every other entry of the menu.

const writable = { mayAddItems: true } as Mailbox['myRights'];
const box = (id: string, name: string) =>
  ({
    id, name, sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
    myRights: writable, isSubscribed: true, accountId: 'A', accountName: 'me@example.org', isShared: false,
  }) as Mailbox;

// More folders than MOVE_FILTER_THRESHOLD: the list gets its filter.
const folders = Array.from({ length: 15 }, (_, i) => box(`f${i}`, `Folder ${i}`));

function Menu({ children }: { children: React.ReactNode }) {
  return (
    <ContextMenu isOpen position={{ x: 10, y: 10 }} onClose={() => {}}>
      <ContextMenuItem label="Reply" onClick={() => {}} />
      {children}
    </ContextMenu>
  );
}

const openSubmenu = (testId: string) => act(() => { fireEvent.mouseEnter(screen.getByTestId(testId).parentElement!); });
const hoverReply = () => act(() => { fireEvent.mouseEnter(screen.getByRole('menuitem', { name: 'Reply' })); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** Longer than the menu's hover close delay (150 ms). */
const afterCloseDelay = () => wait(250);

beforeEach(() => {
  // The close delay and the frames the filter waits for its box run on fake timers.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  // jsdom lays nothing out: the filter takes the focus once it has a box.
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue({ length: 1 } as unknown as DOMRectList);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a submenu with a focused field, when another entry is hovered', () => {
  it('closes the Move list while its filter is empty, and keeps it once something is typed', async () => {
    render(
      <Menu>
        <ContextMenuSubMenu label="Move to" testId="move">
          <MoveFolderList model={buildMoveMenu(folders, {})} onPick={vi.fn()} />
        </ContextMenuSubMenu>
      </Menu>,
    );

    openSubmenu('move');
    await wait(50);
    expect(screen.getByTestId('move-filter')).toHaveFocus();
    hoverReply();
    await afterCloseDelay();
    expect(screen.queryByTestId('move-filter')).toBeNull();
    expect(screen.getByTestId('move')).toHaveAttribute('aria-expanded', 'false');

    openSubmenu('move');
    await wait(50);
    const filter = screen.getByTestId('move-filter') as HTMLInputElement;
    expect(filter).toHaveFocus();
    fireEvent.change(filter, { target: { value: 'folder 1' } });
    hoverReply();
    await afterCloseDelay();
    expect(filter.isConnected).toBe(true);
    expect(filter.value).toBe('folder 1');

    fireEvent.change(filter, { target: { value: '' } });
    hoverReply();
    await afterCloseDelay();
    expect(filter.isConnected).toBe(false);
  });

  it('stays open while its color input has the focus (#1366)', async () => {
    render(
      <Menu>
        <ContextMenuSubMenu label="Change color" testId="color">
          <CalendarColorPicker value="#3b82f6" onChange={vi.fn()} allowCustom />
        </ContextMenuSubMenu>
      </Menu>,
    );

    openSubmenu('color');
    const input = screen.getByTitle('Custom color').querySelector('input[type="color"]') as HTMLInputElement;
    input.focus();
    hoverReply();
    await afterCloseDelay();
    expect(input.isConnected).toBe(true);
  });

  it('stays open while any other field in it has the focus, even an empty one', async () => {
    render(
      <Menu>
        <ContextMenuSubMenu label="New label" testId="new">
          <input type="text" aria-label="Name" />
        </ContextMenuSubMenu>
      </Menu>,
    );

    // Without the focus in it, it closes.
    openSubmenu('new');
    hoverReply();
    await afterCloseDelay();
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();

    openSubmenu('new');
    const input = screen.getByRole('textbox', { name: 'Name' });
    input.focus();
    hoverReply();
    await afterCloseDelay();
    expect(input.isConnected).toBe(true);
  });
});

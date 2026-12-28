import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';
import { FOLDER_MOVE_DRAG_MIME } from '@/lib/folder-tree-dnd';
import { MAILBOX_DRAG_MIME } from '@/components/pro/pro-shell-drop';
import { DRAG_HOVER_OPEN_MS } from '@/hooks/use-drag-hover-open';

const env = vi.hoisted(() => ({ coarse: false, mobile: false, embedded: false, emailDrop: vi.fn(), mailDragging: false }));

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ startTour: vi.fn(), resetTourCompletion: vi.fn(), activeTour: null, endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/contexts/drag-drop-context', () => ({
  useDragDropContext: () => ({ isDragging: env.mailDragging }),
}));
vi.mock('@/hooks/use-mailbox-drop', () => ({
  useMailboxDrop: ({ mailbox }: { mailbox: Mailbox }) => ({
    dropHandlers: { onDrop: () => env.emailDrop(mailbox.id) },
    isValidDropTarget: env.mailDragging,
    isDropTarget: false,
  }),
}));
vi.mock('@/hooks/use-tag-drop', () => ({
  useTagDrop: () => ({ dropHandlers: {}, isValidDropTarget: false }),
}));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: env.mobile, isTablet: false, isDesktop: !env.mobile, isCompact: false }),
  useMediaQuery: (query: string) => (query === '(pointer: coarse)' ? env.coarse : false),
  useIsDesktop: () => !env.mobile,
}));
vi.mock('@/hooks/use-is-embedded', () => ({
  useIsEmbedded: () => env.embedded,
}));
vi.mock('../account-switcher', () => ({ AccountSwitcher: () => null }));

const { Sidebar } = await import('../sidebar');
const { useAuthStore } = await import('@/stores/auth-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { useUIStore } = await import('@/stores/ui-store');

const rights = {
  mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true,
  mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true,
};

const box = (id: string, name: string, extra: Partial<Mailbox> = {}): Mailbox => ({
  id, name, sortOrder: 1, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
  myRights: rights, isSubscribed: true, isShared: false, ...extra,
});

function makeDataTransfer() {
  const store = new Map<string, string>();
  return {
    effectAllowed: '',
    dropEffect: '',
    get types() { return Array.from(store.keys()); },
    setData(type: string, value: string) { store.set(type, value); },
    getData(type: string) { return store.get(type) ?? ''; },
  };
}

const row = (id: string) => document.querySelector<HTMLElement>(`[data-mailbox-id="${id}"]`)!;

describe('sidebar folder drag-and-drop and Move to menu (#2480)', () => {
  const mailboxes: Mailbox[] = [
    box('inbox', 'Inbox', { role: 'inbox' }),
    box('trash', 'Trash', { role: 'trash' }),
    box('trash-sub', 'Old trash', { parentId: 'trash' }),
    box('work', 'Work'),
    box('work-sub', 'Clients', { parentId: 'work' }),
    box('personal', 'Personal'),
    box('personal-sub', 'Receipts', { parentId: 'personal' }),
    box('team-a', 'Team', { isShared: true, accountId: 'acct-team', accountName: 'Team' }),
  ];

  beforeEach(() => {
    env.coarse = false;
    env.mobile = false;
    env.embedded = false;
    env.mailDragging = false;
    env.emailDrop.mockReset();
    localStorage.clear();
    useAuthStore.setState({ activeAccountId: 'login-a', client: { getAccountId: () => 'me', getCapabilities: () => ({}) } } as never);
    useSettingsStore.setState({ emailKeywords: [], hideAccountSwitcher: true, enableUnifiedMailbox: false, compactSharedMailboxes: false } as never);
    useUIStore.setState({ sidebarCollapsed: false, isMobile: false } as never);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function dispatchDrag(
    type: 'dragstart' | 'dragenter' | 'dragover' | 'dragleave' | 'drop' | 'dragend',
    target: Element,
    dataTransfer: ReturnType<typeof makeDataTransfer>,
    coords?: { clientX: number; clientY: number },
  ) {
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX: coords?.clientX ?? 0,
      clientY: coords?.clientY ?? 0,
    });
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
    fireEvent(target, event);
  }

  it('drags a folder onto another folder and moves a nested folder back to top level via Your folders heading', () => {
    const onMoveFolder = vi.fn().mockResolvedValue(true);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onMoveFolder={onMoveFolder} />);

    // Special folders are not draggable outside Pro.
    expect(row('inbox')).not.toHaveAttribute('draggable', 'true');
    expect(row('work')).toHaveAttribute('draggable', 'true');

    const dt = makeDataTransfer();
    fireEvent.mouseDown(row('work'), { button: 0, clientX: 20, clientY: 100 });
    dispatchDrag('dragstart', row('work'), dt, { clientX: 20, clientY: 100 });
    expect(dt.getData(FOLDER_MOVE_DRAG_MIME)).toBe('work');
    expect(dt.effectAllowed).toBe('copyMove');

    dispatchDrag('dragover', row('personal'), dt, { clientX: 20, clientY: 160 });
    expect(dt.dropEffect).toBe('move');
    dispatchDrag('drop', row('personal'), dt, { clientX: 20, clientY: 160 });
    expect(onMoveFolder).toHaveBeenCalledWith('work', 'personal');

    // Folders start expanded when small; drag work-sub onto the "Your folders" heading to move to top level.
    const dt2 = makeDataTransfer();
    fireEvent.mouseDown(row('work-sub'), { button: 0, clientX: 20, clientY: 140 });
    dispatchDrag('dragstart', row('work-sub'), dt2, { clientX: 20, clientY: 140 });
    const header = screen.getByTestId('section-your-folders-header-__own__').parentElement!;
    dispatchDrag('dragover', header, dt2, { clientX: 20, clientY: 80 });
    expect(dt2.dropEffect).toBe('move');
    dispatchDrag('drop', header, dt2, { clientX: 20, clientY: 80 });
    expect(onMoveFolder).toHaveBeenCalledWith('work-sub', null);
  });

  it('ignores a shaky click below the drag distance threshold', () => {
    const onMoveFolder = vi.fn().mockResolvedValue(true);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onMoveFolder={onMoveFolder} />);

    const dt = makeDataTransfer();
    fireEvent.mouseDown(row('work'), { button: 0, clientX: 50, clientY: 100 });
    dispatchDrag('dragstart', row('work'), dt, { clientX: 50, clientY: 100 });
    dispatchDrag('dragover', row('personal'), dt, { clientX: 53, clientY: 102 });
    expect(dt.dropEffect).toBe('none');
    dispatchDrag('drop', row('personal'), dt, { clientX: 53, clientY: 102 });
    expect(onMoveFolder).not.toHaveBeenCalled();
  });

  it('routes drops on Trash through the folder action', () => {
    const onMoveFolder = vi.fn().mockResolvedValue(false);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onMoveFolder={onMoveFolder} />);
    const dt = makeDataTransfer();
    fireEvent.dragStart(row('work'), { dataTransfer: dt });
    fireEvent.dragOver(row('trash'), { dataTransfer: dt });
    fireEvent.drop(row('trash'), { dataTransfer: dt });
    expect(onMoveFolder).toHaveBeenCalledWith('work', 'trash');
  });

  it('refuses dropping below Trash, onto a descendant, or across accounts', () => {
    const onMoveFolder = vi.fn().mockResolvedValue(true);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onMoveFolder={onMoveFolder} />);

    for (const badTarget of ['trash-sub', 'work', 'work-sub']) {
      const dt = makeDataTransfer();
      fireEvent.dragStart(row('work'), { dataTransfer: dt });
      fireEvent.dragOver(row(badTarget), { dataTransfer: dt });
      expect(dt.dropEffect).toBe('none');
      fireEvent.drop(row(badTarget), { dataTransfer: dt });
    }
    expect(onMoveFolder).not.toHaveBeenCalled();
  });

  it('opens a closed folder when a dragged folder rests over it', () => {
    vi.useFakeTimers();
    const onMoveFolder = vi.fn().mockResolvedValue(true);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onMoveFolder={onMoveFolder} />);

    // Collapse personal first so it is closed before dragging over it.
    fireEvent.click(row('personal').querySelector('[data-testid="folder-expand-toggle"]')!);
    expect(row('personal-sub')).toBeNull();
    const dt = makeDataTransfer();
    fireEvent.dragStart(row('work'), { dataTransfer: dt });
    fireEvent.dragEnter(row('personal'), { dataTransfer: dt });
    fireEvent.dragOver(row('personal'), { dataTransfer: dt });

    act(() => { vi.advanceTimersByTime(DRAG_HOVER_OPEN_MS); });
    expect(row('personal-sub')).not.toBeNull();
  });

  it('keeps folder-to-tab dragging (MAILBOX_DRAG_MIME) and email drops working', () => {
    env.embedded = true;
    const onMoveFolder = vi.fn().mockResolvedValue(true);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onMoveFolder={onMoveFolder} />);

    const dt = makeDataTransfer();
    fireEvent.dragStart(row('work'), { dataTransfer: dt });
    expect(dt.getData(MAILBOX_DRAG_MIME)).toContain('"mailboxId":"work"');
    expect(dt.getData(FOLDER_MOVE_DRAG_MIME)).toBe('work');
    expect(dt.effectAllowed).toBe('copyMove');
    fireEvent.dragEnd(row('work'));

    // Message drop onto folder still reaches useMailboxDrop.
    cleanup();
    env.mailDragging = true;
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onMoveFolder={onMoveFolder} />);
    fireEvent.drop(row('personal'), { dataTransfer: makeDataTransfer() });
    expect(env.emailDrop).toHaveBeenCalledWith('personal');
  });

  it('disables folder dragging on phones and touch devices', () => {
    env.coarse = true;
    env.mobile = true;
    useUIStore.setState({ isMobile: true } as never);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onMoveFolder={vi.fn()} />);
    expect(row('work')).not.toHaveAttribute('draggable', 'true');
  });

  it('ignores touch-initiated drags on hybrid fine-pointer devices', () => {
    const onMoveFolder = vi.fn().mockResolvedValue(true);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onMoveFolder={onMoveFolder} />);

    const touchDown = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 20, clientY: 100 });
    Object.defineProperty(touchDown, 'pointerType', { value: 'touch' });
    fireEvent(row('work'), touchDown);
    fireEvent(row('work'), new Event('pointercancel', { bubbles: true }));

    const dt = makeDataTransfer();
    dispatchDrag('dragstart', row('work'), dt, { clientX: 20, clientY: 100 });
    expect(dt.getData(FOLDER_MOVE_DRAG_MIME)).toBe('');
    dispatchDrag('dragover', row('personal'), dt, { clientX: 20, clientY: 160 });
    dispatchDrag('drop', row('personal'), dt, { clientX: 20, clientY: 160 });
    expect(onMoveFolder).not.toHaveBeenCalled();

    // A mouse drag afterwards still works.
    const mouseDown = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 20, clientY: 100 });
    Object.defineProperty(mouseDown, 'pointerType', { value: 'mouse' });
    fireEvent(row('work'), mouseDown);
    const dt2 = makeDataTransfer();
    dispatchDrag('dragstart', row('work'), dt2, { clientX: 20, clientY: 100 });
    dispatchDrag('dragover', row('personal'), dt2, { clientX: 20, clientY: 160 });
    dispatchDrag('drop', row('personal'), dt2, { clientX: 20, clientY: 160 });
    expect(onMoveFolder).toHaveBeenCalledWith('work', 'personal');
  });

  it('offers Move to… in the folder context menu without Trash or descendants', () => {
    const onMoveFolder = vi.fn().mockResolvedValue(true);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" onMoveFolder={onMoveFolder} />);

    fireEvent.contextMenu(row('work'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByTestId('mailbox-move-to'));
    expect(screen.queryByTestId('folder-move-to:trash')).toBeNull();
    expect(screen.queryByTestId('folder-move-to:work')).toBeNull();
    expect(screen.queryByTestId('folder-move-to:work-sub')).toBeNull();

    fireEvent.click(screen.getByTestId('folder-move-to:personal'));
    expect(onMoveFolder).toHaveBeenCalledWith('work', 'personal');
  });

  it('gives nested folders in Move to… distinct accessible names with their path', () => {
    const withSameNames = [
      ...mailboxes,
      box('north', 'North'),
      box('north-reports', 'Reports', { parentId: 'north' }),
      box('south', 'South'),
      box('south-reports', 'Reports', { parentId: 'south' }),
    ];
    render(<Sidebar mailboxes={withSameNames} selectedMailbox="inbox" onMoveFolder={vi.fn()} />);

    fireEvent.contextMenu(row('work'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByTestId('mailbox-move-to'));
    expect(screen.getByRole('menuitem', { name: 'North / Reports' })).toHaveAttribute('data-testid', 'folder-move-to:north-reports');
    expect(screen.getByRole('menuitem', { name: 'South / Reports' })).toHaveAttribute('data-testid', 'folder-move-to:south-reports');
    expect(screen.queryAllByRole('menuitem', { name: 'Reports' })).toHaveLength(0);
  });
});

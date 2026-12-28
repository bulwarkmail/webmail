import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { useKeyboardShortcuts, type KeyboardShortcutHandlers } from '../use-keyboard-shortcuts';
import { useSettingsStore } from '@/stores/settings-store';
import type { KeySet } from '@/stores/settings-state';

/** Key pressed, handler run, for both sets of keys. */

const NAMES = [
  'onNextEmail', 'onPreviousEmail', 'onOpenEmail', 'onCloseEmail', 'onNextUnread', 'onPreviousUnread', 'onNextUnreadConversation',
  'onPageMessage', 'onPageOrUnread', 'onReply', 'onReplyAll', 'onForward', 'onEditAsNew', 'onSaveAs', 'onViewSource', 'onToggleStar',
  'onArchive', 'onDelete', 'onDeleteForever', 'onMarkAsUnread', 'onMarkAsRead', 'onToggleRead', 'onMarkConversationRead', 'onMarkFolderRead',
  'onToggleSpam', 'onMarkSpam', 'onTag', 'onCompose', 'onFocusSearch', 'onSearchFilters', 'onShowHelp', 'onRefresh', 'onRenameFolder',
  'onSelectAll', 'onSelectConversation', 'onExtendSelection', 'onToggleThreadExpansion', 'onExpandAll', 'onCollapseAll', 'onLayoutCommand',
] as const satisfies readonly (keyof KeyboardShortcutHandlers)[];

const CTRL = { ctrlKey: true };
const SHIFT = { shiftKey: true };
type Row = [key: string, init: KeyboardEventInit, ran: (typeof NAMES)[number] | null, arg?: unknown];

const BULWARK: Row[] = [
  ['j', {}, 'onNextEmail'], ['k', {}, 'onPreviousEmail'], ['ArrowDown', {}, 'onNextEmail'], ['ArrowUp', {}, 'onPreviousEmail'],
  ['ArrowDown', SHIFT, 'onExtendSelection', 1], ['K', SHIFT, 'onExtendSelection', -1],
  ['Enter', {}, 'onOpenEmail'], ['o', {}, 'onOpenEmail'], ['Escape', {}, 'onCloseEmail'], ['n', {}, 'onNextUnread'], ['N', SHIFT, null],
  ['r', {}, 'onReply'], ['R', SHIFT, 'onReplyAll'], ['a', {}, 'onReplyAll'], ['f', {}, 'onForward'], ['F', SHIFT, 'onForward'],
  ['s', {}, 'onToggleStar'], ['e', {}, 'onArchive'], ['#', SHIFT, 'onDelete'], ['d', {}, 'onDelete'], ['Delete', {}, 'onDelete'],
  ['Delete', SHIFT, 'onDelete'], ['Backspace', {}, 'onDelete'], ['u', {}, 'onMarkAsUnread'], ['I', SHIFT, 'onMarkAsRead'], ['i', {}, null],
  ['!', SHIFT, 'onToggleSpam'], ['c', {}, 'onCompose'], ['/', {}, 'onFocusSearch'], ['?', SHIFT, 'onShowHelp'], ['G', SHIFT, 'onRefresh'], ['g', {}, null],
  ['x', {}, 'onToggleThreadExpansion'], [' ', {}, 'onPageMessage', 1], [' ', SHIFT, 'onPageMessage', -1], ['a', CTRL, 'onSelectAll'],
  ['F2', {}, null],
  ['r', CTRL, null], ['e', { altKey: true }, null], ['m', {}, null], ['F8', {}, null], ['1', {}, null],
];

const THUNDERBIRD: Row[] = [
  ['f', {}, 'onNextEmail'], ['b', {}, 'onPreviousEmail'], ['ArrowDown', {}, 'onNextEmail'], ['ArrowUp', SHIFT, 'onExtendSelection', -1],
  ['n', {}, 'onNextUnread'], ['p', {}, 'onPreviousUnread'], ['t', {}, 'onNextUnreadConversation'],
  [' ', {}, 'onPageOrUnread', 1], [' ', SHIFT, 'onPageOrUnread', -1], ['Enter', {}, 'onOpenEmail'], ['o', CTRL, 'onOpenEmail'],
  ['a', {}, 'onArchive'], ['j', {}, 'onMarkSpam', true], ['J', SHIFT, 'onMarkSpam', false], ['m', {}, 'onToggleRead'],
  ['r', {}, 'onMarkConversationRead'], ['s', {}, 'onToggleStar'], ['1', {}, 'onTag', 1], ['9', {}, 'onTag', 9], ['0', {}, 'onTag', null],
  ['C', SHIFT, 'onMarkFolderRead'], ['*', SHIFT, 'onExpandAll'], ['\\', {}, 'onCollapseAll'],
  ['Delete', {}, 'onDelete'], ['Delete', SHIFT, 'onDeleteForever'], ['Backspace', {}, null],
  ['r', CTRL, 'onReply'], ['R', { ...CTRL, ...SHIFT }, 'onReplyAll'], ['l', { altKey: true }, 'onForward'], ['e', CTRL, 'onEditAsNew'],
  ['n', { altKey: true }, 'onCompose'], ['K', { ...CTRL, ...SHIFT }, 'onLayoutCommand', 'quick-filter'], ['F', { ...CTRL, ...SHIFT }, 'onSearchFilters'],
  ['u', CTRL, 'onViewSource'], ['s', CTRL, 'onSaveAs'], ['a', CTRL, 'onSelectAll'], ['A', { ...CTRL, ...SHIFT }, 'onSelectConversation'],
  ['F2', {}, 'onRenameFolder'], ['F8', {}, 'onLayoutCommand', 'reading-pane'], ['F11', {}, 'onLayoutCommand', 'side-panel'], ['?', SHIFT, 'onShowHelp'],
  // Bulwark's, and what a browser keeps.
  ['#', SHIFT, null], ['e', {}, null], ['c', {}, null], ['/', {}, null], ['x', {}, null], ['n', CTRL, null], ['l', CTRL, null], ['1', { altKey: true }, null],
];

let list: HTMLElement;
let handlers: Record<(typeof NAMES)[number], Mock<(arg?: unknown) => void>>;

function mount(keySet: KeySet, options: Partial<Parameters<typeof useKeyboardShortcuts>[0]> = {}) {
  useSettingsStore.setState({ keySet });
  renderHook(() => useKeyboardShortcuts({ emails: [], selectedEmailId: 'e1', handlers, ...options }));
}

function press(key: string, init: KeyboardEventInit = {}, target: EventTarget = list) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

const ran = () => NAMES.filter((name) => handlers[name].mock.calls.length > 0);

beforeEach(() => {
  list = document.createElement('div');
  list.id = 'message-list';
  document.body.appendChild(list);
  handlers = Object.fromEntries(NAMES.map((name) => [name, vi.fn<(arg?: unknown) => void>()])) as typeof handlers;
});

afterEach(() => {
  document.body.innerHTML = '';
  useSettingsStore.setState({ keySet: 'bulwark' });
  delete (window as unknown as { bulwarkDesktop?: unknown }).bulwarkDesktop;
  vi.restoreAllMocks();
});

const name = ([key, init, handler]: Row) => `${Object.keys(init).join('+')} ${JSON.stringify(key)} runs ${handler}`;

describe.each([['bulwark', BULWARK], ['thunderbird', THUNDERBIRD]] as const)('the keys of %s', (keySet, rows) => {
  it.each(rows.map((row) => [name(row), row] as const))('%s', (_, [key, init, handler, arg]) => {
    mount(keySet);
    press(key, init);
    expect(ran()).toEqual(handler ? [handler] : []);
    if (handler && arg !== undefined) expect(handlers[handler]).toHaveBeenCalledWith(arg);
  });

  it('stay out of a field and an open dialog', () => {
    mount(keySet);
    const field = document.body.appendChild(document.createElement('input'));
    for (const [key, init] of rows) press(key, init, field);
    const dialog = document.body.appendChild(document.createElement('div'));
    dialog.setAttribute('aria-modal', 'true');
    for (const [key, init] of rows) press(key, init);
    expect(ran()).toEqual([]);
  });

  it('single ones go with the setting, the others stay', () => {
    mount(keySet, { singleKeyShortcuts: false });
    for (const [key, init] of rows) if (key.length === 1 && !init.ctrlKey && !init.altKey) press(key, init);
    expect(ran()).toEqual([]);
    press('Delete');
    expect(ran()).toEqual(['onDelete']);
  });
});

it('F2 in bulwark runs onRenameFolder in the folder list or when nothing is focused, never in the message list', () => {
  mount('bulwark');
  const nav = document.body.appendChild(document.createElement('nav'));
  nav.setAttribute('data-folder-nav', '');
  const folderBtn = nav.appendChild(document.createElement('button'));

  const onList = press('F2', {}, list);
  expect(onList.defaultPrevented).toBe(false);
  expect(ran()).toEqual([]);

  folderBtn.focus();
  const onFolder = press('F2', {}, folderBtn);
  expect(onFolder.defaultPrevented).toBe(true);
  expect(handlers.onRenameFolder).toHaveBeenCalledTimes(1);

  folderBtn.blur();
  const onBody = press('F2', {}, document.body);
  expect(onBody.defaultPrevented).toBe(true);
  expect(handlers.onRenameFolder).toHaveBeenCalledTimes(2);
});

describe('Thunderbird\'s keys', () => {
  it('a held Delete takes one message', () => {
    mount('thunderbird');
    press('Delete');
    expect(press('Delete', { repeat: true }).defaultPrevented).toBe(true);
    press('Delete', { repeat: true, shiftKey: true });
    expect(handlers.onDelete).toHaveBeenCalledTimes(1);
    expect(handlers.onDeleteForever).not.toHaveBeenCalled();
  });

  it('a \\ typed with AltGr counts as the character', () => {
    mount('thunderbird');
    press('\\', { ctrlKey: true, altKey: true, modifierAltGraph: true });
    expect(ran()).toEqual(['onCollapseAll']);
  });

  it('reply keys don\'t fall through to the browser with nothing selected', () => {
    mount('thunderbird', { selectedEmailId: undefined });
    expect(press('r', CTRL).defaultPrevented).toBe(true);
    expect(ran()).toEqual([]);
  });

  it('the desktop app has the keys a browser keeps, by system', () => {
    (window as unknown as { bulwarkDesktop: unknown }).bulwarkDesktop = { version: 1, platform: 'win32' };
    mount('thunderbird');
    press('n', CTRL);
    press('m', CTRL);
    press('l', CTRL);
    press('l', { altKey: true });
    expect(handlers.onCompose).toHaveBeenCalledTimes(2);
    expect(handlers.onForward).toHaveBeenCalledTimes(1);
  });

  it('Backspace deletes on a Mac, where F2 renames nothing', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    mount('thunderbird');
    press('Backspace');
    press('F2');
    expect(ran()).toEqual(['onDelete']);
  });
});

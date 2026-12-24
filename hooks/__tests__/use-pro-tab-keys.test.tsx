import { act, cleanup, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useProTabAnnouncements, useProTabKeys } from '@/hooks/use-pro-tab-keys';
import { mergedDesktopState, resetDesktopCommands, runDesktopCommand } from '@/lib/desktop/commands';
import type { BulwarkDesktopBridge } from '@/lib/desktop/types';
import { useProTabStore, type ProTab } from '@/stores/pro-tab-store';

const said = vi.hoisted(() => vi.fn());
vi.mock('@/lib/announce', () => ({ announce: said }));

const tab = (id: string, kind: ProTab['kind'] = 'email', paneId: ProTab['paneId'] = 'main'): ProTab => ({
  id, kind, labelKey: kind, closeable: kind !== 'mail', paneId, ...(kind === 'email' ? { title: `Subject ${id}`, emailData: { accountId: 'x', clientAccountId: 'l', emailId: id, mailboxId: null, title: id } } : {}),
});
const store = () => useProTabStore.getState();
const press = (key: string, over: object = {}, target: Element | Window = window) => act(() => { fireEvent.keyDown(target, { key, altKey: true, ...over }); });

beforeEach(() => {
  said.mockClear();
  useProTabStore.setState({
    tabs: [tab('mail', 'mail'), tab('a'), tab('b'), tab('beside', 'email', 'split')], activeTabId: 'mail', activeSplitTabId: 'beside', focusedPaneId: 'main',
    splitOrientation: 'vertical', splitSide: 'right', loadedTabIds: ['mail', 'beside'], tabHistory: ['mail'], closedTabs: [],
  });
});
afterEach(() => {
  cleanup();
  window.bulwarkDesktop = undefined;
  resetDesktopCommands();
});

describe('the tabs from the keyboard', () => {
  beforeEach(() => { renderHook(() => useProTabKeys(true)); });

  it('next, previous, close and reopen', () => {
    press('PageDown');
    expect(store().activeTabId).toBe('a');
    press('PageUp');
    press('PageUp');
    expect(store().activeTabId).toBe('b');
    press('W', { shiftKey: true });
    expect(store().tabs.some((t) => t.id === 'b')).toBe(false);
    press('Z', { shiftKey: true });
    expect(store().tabs.some((t) => t.emailData?.emailId === 'b')).toBe(true);
  });

  it('moves the tab along the strip and to the other side, and goes there', () => {
    act(() => store().setActiveTab('a'));
    press('PageDown', { shiftKey: true });
    expect(store().tabs.filter((t) => t.paneId === 'main').map((t) => t.id)).toEqual(['mail', 'b', 'a']);
    press('M', { shiftKey: true });
    expect(store().tabs.find((t) => t.id === 'a')?.paneId).toBe('split');
    press('O', { shiftKey: true });
    expect(store().focusedPaneId).toBe('main');
  });

  it('works while typing, never closes the Mail tab, and leaves Alt with a digit alone', () => {
    const field = document.body.appendChild(document.createElement('input'));
    press('PageDown', {}, field);
    expect(store().activeTabId).toBe('a');
    act(() => store().setActiveTab('mail'));
    press('W', { shiftKey: true }, field);
    press('2', { code: 'Digit2' });
    expect(store().tabs).toHaveLength(4);
    expect(store().activeTabId).toBe('mail');
    field.remove();
  });

  it('keeps out while a dialog is open', () => {
    const dialog = document.body.appendChild(document.createElement('div'));
    dialog.setAttribute('aria-modal', 'true');
    press('PageDown');
    expect(store().activeTabId).toBe('mail');
    dialog.remove();
  });
});

describe('the desktop app\'s menu lines', () => {
  beforeEach(() => {
    window.bulwarkDesktop = { version: 1, platform: 'linux', menu: { setState: vi.fn(), onCommand: () => () => {} } } as unknown as BulwarkDesktopBridge;
  });

  it('close the front tab, and leave the window to the app when Mail is the only one', () => {
    act(() => store().setActiveTab('a'));
    renderHook(() => useProTabKeys(true));
    expect(mergedDesktopState()).toMatchObject({ 'file.close': true, 'tabs.next': true, 'tabs.reopen': false });
    act(() => { runDesktopCommand('file.close'); });
    expect(store().tabs.map((t) => t.id)).toEqual(['mail', 'b', 'beside']);
    expect(mergedDesktopState()['tabs.reopen']).toBe(true);
    act(() => { runDesktopCommand('file.close'); });
    expect(store().tabs).toHaveLength(3);
    act(() => { store().closeTab('b'); store().closeTab('beside'); });
    expect(mergedDesktopState()['file.close']).toBeUndefined();
  });
});

describe('what a screen reader hears', () => {
  it('a tab that opened, in front or behind, and what is in front after one closed', () => {
    renderHook(() => useProTabAnnouncements(true));
    act(() => { store().openEmailTab({ accountId: 'x', emailId: 'n1', mailboxId: null, title: 'New one' }); });
    expect(said).toHaveBeenLastCalledWith('opened');
    act(() => { store().openEmailTab({ accountId: 'x', emailId: 'n2', mailboxId: null, title: 'Behind' }, { background: true }); });
    expect(said).toHaveBeenLastCalledWith('opened_behind');
    act(() => store().closeTab(store().activeTabId));
    expect(said).toHaveBeenLastCalledWith('closed');
    said.mockClear();
    act(() => store().setActiveTab('a'));
    act(() => store().updateTabTitle('a', 'Renamed'));
    expect(said).not.toHaveBeenCalled();
  });
});

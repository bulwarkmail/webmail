import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useCloseOnBack } from '@/hooks/use-close-on-back';
import { ProTabIdContext } from '@/hooks/use-pane-context';
import { confirmLeave, hasUnsavedChanges, interceptLeave, registerLeaveGuard, useLeaveGuard } from '@/lib/leave-guard';
import { useProTabStore } from '@/stores/pro-tab-store';

const cleanups: Array<() => void> = [];
afterEach(() => { cleanups.splice(0).forEach((off) => off()); });

function guard(dirty: { value: boolean }, answer: boolean) {
  const confirm = vi.fn(async () => {
    if (answer) dirty.value = false;
    return answer;
  });
  cleanups.push(registerLeaveGuard({ isDirty: () => dirty.value, confirm }));
  return confirm;
}

function link() {
  const a = document.createElement('a');
  const onClick = vi.fn((e: MouseEvent) => { interceptLeave(e as unknown as { preventDefault(): void; currentTarget: EventTarget | null }); });
  a.addEventListener('click', onClick);
  document.body.appendChild(a);
  cleanups.push(() => a.remove());
  return { a, onClick };
}

describe('leave guard', () => {
  it('lets a click through when nothing is unsaved', () => {
    guard({ value: false }, true);
    const e = { preventDefault: vi.fn(), currentTarget: null };
    expect(interceptLeave(e)).toBe(false);
    expect(e.preventDefault).not.toHaveBeenCalled();
  });

  it('stops the click, asks, and clicks again once the changes are let go', async () => {
    const confirm = guard({ value: true }, true);
    const { a, onClick } = link();
    const click = new MouseEvent('click', { cancelable: true });
    a.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(confirm).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(onClick).toHaveBeenCalledTimes(2));
    expect(hasUnsavedChanges()).toBe(false);
  });

  it('stays put when the user keeps editing', async () => {
    const confirm = guard({ value: true }, false);
    const { a, onClick } = link();
    a.dispatchEvent(new MouseEvent('click', { cancelable: true }));
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(hasUnsavedChanges()).toBe(true);
  });

  it('leaves only once the asking dialog has taken its history entry back off', async () => {
    // The confirm dialog holds a history entry while it is open (Back closes
    // it) and steps Back off it as it closes. Leaving before that Back lands
    // would be undone by it.
    const dialog = renderHook((props: { open: boolean }) => useCloseOnBack({ onBack: () => {}, active: props.open }), {
      initialProps: { open: true },
    });
    await vi.waitFor(() => expect((window.history.state as Record<string, unknown> | null)?.__closeOnBack).toBeTruthy());
    const order: string[] = [];
    window.addEventListener('popstate', () => order.push('back landed'), { once: true, capture: true });
    cleanups.push(registerLeaveGuard({
      isDirty: () => true,
      confirm: async () => { dialog.rerender({ open: false }); return true; },
    }));
    const a = document.createElement('a');
    a.addEventListener('click', (e) => { if (!interceptLeave(e)) order.push('left'); });
    document.body.appendChild(a);
    cleanups.push(() => { a.remove(); dialog.unmount(); });
    a.click();
    await vi.waitFor(() => expect(order).toContain('left'));
    expect(order).toEqual(['back landed', 'left']);
  });

  it('asks only the editors that have changes', async () => {
    const clean = guard({ value: false }, true);
    const dirty = guard({ value: true }, true);
    expect(await confirmLeave()).toBe(true);
    expect(clean).not.toHaveBeenCalled();
    expect(dirty).toHaveBeenCalledOnce();
  });
});

describe('closing the tab of an editor', () => {
  const store = () => useProTabStore.getState();
  const has = (id: string) => store().tabs.some((tab) => tab.id === id);
  /** An editor in a Calendar tab that lies behind another one. */
  function editorTab(dirty: boolean, answer: boolean) {
    const id = store().openTab('calendar');
    store().openTab('contacts');
    const confirm = vi.fn(async () => answer);
    const editor = renderHook(() => useLeaveGuard((closingTab) => dirty && !!closingTab, confirm), {
      wrapper: ({ children }: { children: ReactNode }) => createElement(ProTabIdContext.Provider, { value: id }, children),
    });
    cleanups.push(() => { editor.unmount(); for (const tab of store().tabs) store().closeTab(tab.id); });
    return { id, confirm };
  }

  it('asks with the tab in front, and keeps it when the user keeps editing', async () => {
    const { id, confirm } = editorTab(true, false);
    store().requestCloseTab(id);
    expect(confirm).toHaveBeenCalledOnce();
    expect(store().activeTabId).toBe(id);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(has(id)).toBe(true);
  });

  it('closes it once the changes are let go', async () => {
    const { id, confirm } = editorTab(true, true);
    store().requestCloseTab(id);
    expect(has(id)).toBe(true);
    await vi.waitFor(() => expect(has(id)).toBe(false));
    expect(confirm).toHaveBeenCalledOnce();
  });

  it('closes it without a question when nothing is unsaved', () => {
    const { id, confirm } = editorTab(false, false);
    store().requestCloseTab(id);
    expect(has(id)).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
  });
});

import { useState } from 'react';
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { historySettled, useCloseOnBack } from '@/hooks/use-close-on-back';
import { PaneIdContext, ProTabFocusContext } from '@/hooks/use-pane-context';
import { historyEntryTab, rememberReaderForRedirect, useBrowserNavigation } from '@/hooks/use-browser-navigation';
import { useProHistory } from '@/hooks/use-pro-history';
import { registerProMailRestore, useProMailPlaceStore } from '@/stores/pro-mail-place-store';
import { useProTabStore, type ProTab } from '@/stores/pro-tab-store';

// Back and Forward belong to the Pro shell: they go to the tab the user was on, and in
// the Mail tab to the folder and message that was open. Before, a hidden Mail tab moved.

const tab = (id: string, kind: ProTab['kind'], paneId: ProTab['paneId'] = 'main'): ProTab => ({ id, kind, labelKey: kind, closeable: kind !== 'mail', paneId });
const restoreMail = vi.fn();
let stop = () => {};

const front = () => {
  const s = useProTabStore.getState();
  return s.focusedPaneId === 'split' ? s.activeSplitTabId : s.activeTabId;
};
const mailAt = (mailboxId: string, emailId: string | null = null) => act(() => useProMailPlaceStore.getState().setPlace({ mailboxId, emailId, login: 'a', emailKey: emailId }));
const go = async (direction: 'back' | 'forward') => {
  await act(async () => {
    const landed = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    window.history[direction]();
    await landed;
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
};

/**
 * The shell with a layer open in the Calendar tab, in one tree: the layer lets go and the
 * other tab's entry is written in one commit. `letsGo`: the layer looks at its tab itself.
 */
function renderShellWithLayer(onBack: () => void, letsGo = false) {
  const Layer = ({ active }: { active: boolean }) => {
    useCloseOnBack({ onBack, active });
    return null;
  };
  const Shell = () => {
    useProHistory(true);
    const calendarInFront = useProTabStore((state) => state.activeTabId === 'cal');
    return (
      <PaneIdContext.Provider value="main">
        <ProTabFocusContext.Provider value={calendarInFront}><Layer active={calendarInFront || !letsGo} /></ProTabFocusContext.Provider>
      </PaneIdContext.Provider>
    );
  };
  render(<Shell />);
}
const layerEntry = () => (window.history.state as Record<string, unknown>).__closeOnBack;

beforeEach(() => {
  restoreMail.mockReset();
  window.history.replaceState(null, '', '/pro');
  useProTabStore.setState({
    tabs: [tab('mail', 'mail'), tab('cal', 'calendar'), tab('msg', 'email', 'split')],
    activeTabId: 'mail', activeSplitTabId: 'msg', focusedPaneId: 'main', splitSide: 'right',
    loadedTabIds: ['mail', 'cal', 'msg'], tabHistory: ['mail'],
  });
  useProMailPlaceStore.setState({ place: null });
  stop = registerProMailRestore(restoreMail);
});
afterEach(() => {
  stop();
  cleanup();
});

describe('Back and Forward in the Pro shell', () => {
  it('go through the tabs the user was on, in either pane', async () => {
    mailAt('inbox');
    renderHook(() => useProHistory(true));
    act(() => useProTabStore.getState().setActiveTab('cal'));
    act(() => useProTabStore.getState().setActiveTab('msg'));
    await go('back');
    expect(front()).toBe('cal');
    await go('back');
    expect(front()).toBe('mail');
    await go('forward');
    expect(front()).toBe('cal');
    await go('forward');
    expect(front()).toBe('msg');
    expect(useProTabStore.getState().focusedPaneId).toBe('split');
  });

  it('go to the folder and message the Mail tab had, with its login', async () => {
    mailAt('inbox');
    renderHook(() => useProHistory(true));
    mailAt('inbox', 'm1');
    mailAt('archive');
    await go('back');
    expect(restoreMail).toHaveBeenLastCalledWith(expect.objectContaining({ mailboxId: 'inbox', emailId: 'm1', login: 'a' }));
    await go('back');
    expect(restoreMail).toHaveBeenLastCalledWith(expect.objectContaining({ mailboxId: 'inbox', emailId: null }));
  });

  it('add nothing while the hidden Mail tab changes', async () => {
    mailAt('inbox');
    renderHook(() => useProHistory(true));
    act(() => useProTabStore.getState().setActiveTab('cal'));
    const entries = window.history.length;
    mailAt('inbox', 'arrived');
    mailAt('archive');
    expect(window.history.length).toBe(entries);
    expect(historyEntryTab()).toEqual({ id: 'cal', pane: 'main' });
  });

  it('stay put on an entry whose tab was closed', async () => {
    mailAt('inbox');
    renderHook(() => useProHistory(true));
    act(() => useProTabStore.getState().setActiveTab('cal'));
    act(() => useProTabStore.getState().setActiveTab('mail'));
    act(() => useProTabStore.getState().closeTab('cal'));
    await go('back');
    expect(front()).toBe('mail');
    expect(restoreMail).not.toHaveBeenCalled();
  });

  it('close an open layer first and leave the tab where it is', async () => {
    mailAt('inbox');
    renderHook(() => useProHistory(true));
    act(() => useProTabStore.getState().setActiveTab('cal'));
    const onBack = vi.fn();
    renderHook(() => useCloseOnBack({ onBack }));
    await waitFor(() => expect((window.history.state as Record<string, unknown>).__closeOnBack).toBeTruthy());
    await go('back');
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(front()).toBe('cal');
  });

  // The new tab's entry copied the layer's mark, and the layer went back over it.
  it.each([['that lets go by itself, as the event form', true], ['that knows nothing of tabs, as a preview', false]])('leave a tab for good with an open layer %s, and close the layer first once it is in front again', async (_, letsGo) => {
    mailAt('inbox');
    const onBack = vi.fn();
    renderShellWithLayer(onBack, letsGo);
    act(() => useProTabStore.getState().setActiveTab('cal'));
    await waitFor(() => expect(layerEntry()).toBeTruthy());
    const entries = window.history.length;

    const back = vi.spyOn(window.history, 'back');
    act(() => useProTabStore.getState().setActiveTab('mail'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(back).not.toHaveBeenCalled();
    expect(historyEntryTab()?.id).toBe('mail');
    expect(front()).toBe('mail');
    // The open form keeps its step so returning to it preserves Forward.
    expect(window.history.length).toBe(entries + 1);
    back.mockRestore();

    await go('back');
    expect(front()).toBe('cal');
    expect(onBack).not.toHaveBeenCalled();
    await waitFor(() => expect(layerEntry()).toBeTruthy());
    await go('back');
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(front()).toBe('cal');
  });

  // The page loads on the entry Calendar already has, and only the tab in front is loaded.
  it.each(['set', 'mail'])('leave a tab with an open layer for good after a reload, to the tab "%s"', async (to) => {
    useProTabStore.setState((state) => ({ tabs: [...state.tabs, tab('set', 'settings')], activeTabId: 'cal' }));
    const nothing = { mailboxId: null, emailId: null, threadId: null, composerOpen: false, sidebarOpen: false, login: null, emailKey: null };
    window.history.replaceState({ __mailNav: { ...nothing, tab: { id: 'cal', pane: 'main' }, navId: 1 } }, '');
    const onBack = vi.fn();
    renderShellWithLayer(onBack);
    await waitFor(() => expect(layerEntry()).toBeTruthy());

    const back = vi.spyOn(window.history, 'back');
    act(() => useProTabStore.getState().setActiveTab(to));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(back).not.toHaveBeenCalled();
    back.mockRestore();
    expect(front()).toBe(to);
    expect(layerEntry()).toBeUndefined();
    // Mail has loaded and says where it is.
    if (to === 'mail') mailAt('inbox');
    expect(historyEntryTab()?.id).toBe(to);

    await go('back');
    expect(front()).toBe('cal');
    expect(onBack).not.toHaveBeenCalled();
    await waitFor(() => expect(layerEntry()).toBeTruthy());
    window.history.forward();
    await waitFor(() => expect(front()).toBe(to));
    expect(onBack).not.toHaveBeenCalled();
    await go('back');
    await waitFor(() => expect(layerEntry()).toBeTruthy());
    await go('back');
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(front()).toBe('cal');
  });

  it('keeps a tab picked while the closed form is still going back', async () => {
    mailAt('inbox');
    renderHook(() => useProHistory(true));
    act(() => useProTabStore.getState().setActiveTab('cal'));
    const form = renderHook(() => useCloseOnBack({ onBack: vi.fn() }));
    await waitFor(() => expect(layerEntry()).toBeTruthy());
    const back = vi.spyOn(window.history, 'back').mockImplementationOnce(() => {});
    form.unmount();
    await Promise.resolve();
    expect(back).toHaveBeenCalledOnce();
    back.mockRestore();
    act(() => useProTabStore.getState().setActiveTab('mail'));
    window.history.back();
    await historySettled();
    expect(historyEntryTab()?.id).toBe('mail');
    await go('back');
    expect(front()).toBe('cal');
  });

  it('goes forward from a form that Back brought into view without dismissing it', async () => {
    mailAt('inbox');
    const onBack = vi.fn();
    renderShellWithLayer(onBack, true);
    act(() => useProTabStore.getState().setActiveTab('cal'));
    await waitFor(() => expect(layerEntry()).toBeTruthy());
    act(() => useProTabStore.getState().setActiveTab('mail'));
    await go('back');
    await waitFor(() => expect(layerEntry()).toBeTruthy());
    window.history.forward();
    await waitFor(() => expect(front()).toBe('mail'));
    expect(onBack).not.toHaveBeenCalled();
  });

  it.each([false, true])('keeps the Mail steps across a round trip to Calendar (preview open: %s)', async (preview) => {
    const exit = vi.fn();
    const closePreview = vi.fn();
    function Reader({ showPreview }: { showPreview: boolean }) {
      useCloseOnBack({ onBack: exit, onForward: vi.fn() });
      useCloseOnBack({ active: showPreview, onBack: closePreview });
      return null;
    }
    function Shell({ showPreview }: { showPreview: boolean }) {
      useProHistory(true);
      const focused = useProTabStore((state) => state.activeTabId === 'mail');
      return (
        <PaneIdContext.Provider value="main">
          <ProTabFocusContext.Provider value={focused}><Reader showPreview={showPreview} /></ProTabFocusContext.Provider>
        </PaneIdContext.Provider>
      );
    }
    mailAt('inbox', 'm1');
    const view = render(<Shell showPreview={false} />);
    await waitFor(() => expect(layerEntry()).toBeTruthy());
    const full = layerEntry();
    mailAt('inbox', 'm2');
    if (preview) {
      view.rerender(<Shell showPreview />);
      await waitFor(() => expect(layerEntry()).not.toBe(full));
    }
    const top = layerEntry();
    act(() => useProTabStore.getState().setActiveTab('cal'));
    for (let visit = 0; visit < 2; visit++) {
      if (visit) {
        await go('forward');
        expect(front()).toBe('cal');
      }
      await go('back');
      expect(front()).toBe('mail');
      await waitFor(() => expect(layerEntry()).toBe(top));
      expect(exit).not.toHaveBeenCalled();
      expect(closePreview).not.toHaveBeenCalled();
    }
    if (preview) {
      await go('back');
      expect(closePreview).toHaveBeenCalledOnce();
      expect(layerEntry()).toBe(full);
    }
    await go('back');
    expect(restoreMail).toHaveBeenLastCalledWith(expect.objectContaining({ emailId: 'm1' }));
    expect(exit).not.toHaveBeenCalled();
    await go('back');
    expect(exit).toHaveBeenCalledOnce();
  });

  it.each([2, 3])('walks %i messages and the full-screen toggle separately in both directions', async (count) => {
    mailAt('inbox', 'm1');
    renderHook(() => useProHistory(true));
    const reader = renderHook(() => {
      const [full, setFull] = useState(true);
      useCloseOnBack({ active: full, onBack: () => setFull(false), onForward: () => setFull(true) });
      return full;
    });
    await waitFor(() => expect(layerEntry()).toBeTruthy());
    for (let i = 2; i <= count; i++) mailAt('inbox', 'm' + i);

    for (let i = count - 1; i >= 1; i--) {
      await go('back');
      expect(restoreMail).toHaveBeenLastCalledWith(expect.objectContaining({ emailId: 'm' + i }));
      expect(reader.result.current).toBe(true);
    }
    await go('back');
    expect(reader.result.current).toBe(false);
    expect(restoreMail).toHaveBeenLastCalledWith(expect.objectContaining({ emailId: 'm1' }));

    for (let i = 1; i <= count; i++) {
      await go('forward');
      expect(restoreMail).toHaveBeenLastCalledWith(expect.objectContaining({ emailId: 'm' + i }));
      expect(reader.result.current).toBe(true);
    }
  });

  it('resumes the full-screen step after the Pro redirect without adding an inbox step', async () => {
    mailAt('inbox', 'm1');
    const shell = renderHook(() => useProHistory(true));
    const layer = renderHook(() => useCloseOnBack({ onBack: vi.fn(), onForward: vi.fn() }));
    await waitFor(() => expect(layerEntry()).toBeTruthy());
    mailAt('inbox', 'm2');
    const entries = window.history.length;
    const id = layerEntry();
    rememberReaderForRedirect();
    layer.unmount();
    shell.unmount();

    // On reload Next replaces the entry with the shell's own router state.
    window.history.replaceState({ router: 'pro' }, '', '/pro');
    mailAt('inbox');
    renderHook(() => useProHistory(true));
    mailAt('inbox', 'm2');
    expect(restoreMail).toHaveBeenLastCalledWith(expect.objectContaining({ emailId: 'm2', fullscreen: true }));
    const onBack = vi.fn();
    const reader = renderHook(() => useCloseOnBack({ onBack, onForward: vi.fn() }));
    await waitFor(() => expect(reader.result.current.armed()).toBe(true));
    expect(layerEntry()).toBe(id);
    expect(window.history.length).toBe(entries);
    expect(window.history.state.router).toBe('pro');
    await go('back');
    expect(restoreMail).toHaveBeenLastCalledWith(expect.objectContaining({ emailId: 'm1' }));
    expect(onBack).not.toHaveBeenCalled();
    await go('back');
    expect(onBack).toHaveBeenCalledOnce();
  });

  it.each([2, 3])('skips the full-screen step both ways after reading %i messages and using Exit on the second', async (count) => {
    mailAt('inbox', 'm1');
    renderHook(() => useProHistory(true));
    const onForward = vi.fn();
    const layer = renderHook((active: boolean) => useCloseOnBack({ active, onBack: vi.fn(), onForward }), { initialProps: true });
    await waitFor(() => expect(layerEntry()).toBeTruthy());
    mailAt('inbox', 'm2');
    if (count === 3) {
      mailAt('inbox', 'm3');
      await go('back');
    }
    layer.rerender(false);
    expect(layerEntry()).toBeUndefined();
    for (const id of ['m1', null]) {
      await go('back');
      await waitFor(() => expect(restoreMail).toHaveBeenLastCalledWith(expect.objectContaining({ emailId: id })));
    }
    for (const id of ['m1', 'm2', 'm3'].slice(0, count)) {
      await go('forward');
      await waitFor(() => expect(restoreMail).toHaveBeenLastCalledWith(expect.objectContaining({ emailId: id })));
    }
    expect(onForward).not.toHaveBeenCalled();
  });

  it('keep a message opened over an open layer when the layer closes', async () => {
    mailAt('inbox', 'm1');
    renderHook(() => useProHistory(true));
    const onBack = vi.fn();
    const { rerender } = renderHook((props: { active: boolean }) => useCloseOnBack({ onBack, ...props }), { initialProps: { active: true } });
    await waitFor(() => expect((window.history.state as Record<string, unknown>).__closeOnBack).toBeTruthy());
    mailAt('inbox', 'm2');
    const back = vi.spyOn(window.history, 'back');
    rerender({ active: false });
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(back).not.toHaveBeenCalled();
    back.mockRestore();
  });
});

describe('a page inside a Pro tab', () => {
  it('writes no entry of its own and does not hear Back', async () => {
    const onRestore = vi.fn();
    const props = { mailboxId: 'inbox', emailId: null as string | null, threadId: null, composerOpen: false, sidebarOpen: false, onRestore, owner: false };
    window.history.pushState({ __mailNav: { ...props, onRestore: undefined, navId: 1 } }, '');
    window.history.pushState(null, '');
    const entries = window.history.length;
    const { rerender } = renderHook((p: typeof props) => useBrowserNavigation(p), { initialProps: props });
    rerender({ ...props, emailId: 'm1' });
    expect(window.history.length).toBe(entries);
    await go('back');
    expect(onRestore).not.toHaveBeenCalled();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { useAccountStore } from '@/stores/account-store';
import { ProTabBar, revealInStrip } from '@/components/pro/pro-tab-bar';
import { PRO_TAB_DRAG_MIME } from '@/components/pro/pro-shell-drop';
import { EMAIL_IDS_DRAG_MIME, EMAIL_SOURCES_DRAG_MIME } from '@/lib/email-drag-payload';
import { useProTabStore, type ProTab } from '@/stores/pro-tab-store';

/** jsdom's built-in DataTransfer doesn't fully support setData/getData in synthetic drag events. */
class MockDataTransfer {
  private _data: Record<string, string> = {};
  types: string[] = [];
  effectAllowed = '';
  dropEffect = '';

  setData(type: string, data: string) {
    this._data[type] = data;
    if (!this.types.includes(type)) this.types.push(type);
  }

  getData(type: string): string {
    return this._data[type] ?? '';
  }

  setDragImage(_image: Element, _x: number, _y: number) {}
}

const HOME: ProTab = { id: 'home-mail', kind: 'mail', labelKey: 'mail', closeable: false, paneId: 'main' };
const CAL: ProTab = { id: 'cal', kind: 'calendar', labelKey: 'calendar', closeable: true, paneId: 'main' };
const TASKS: ProTab = { id: 'tasks', kind: 'tasks', labelKey: 'tasks', closeable: true, paneId: 'main' };
const EM: ProTab = {
  id: 'em', kind: 'email', labelKey: '', title: 'Some subject', closeable: true, paneId: 'split',
  emailData: { accountId: 'acc', emailId: 'msg-1', mailboxId: null, title: 'Some subject' },
};

function seedStore(tabs: ProTab[]) {
  useProTabStore.setState({
    tabs,
    activeTabId: tabs.find((t) => t.paneId === 'main')!.id,
    activeSplitTabId: tabs.find((t) => t.paneId === 'split')?.id ?? null,
    focusedPaneId: 'main',
    splitSide: 'right',
    loadedTabIds: tabs.map((t) => t.id),
  });
}

describe('ProTabBar (per-pane strip)', () => {
  beforeEach(() => {
    seedStore([HOME, CAL, EM]);
  });

  it("renders only its own pane's tabs", () => {
    render(
      <ProTabBar
        paneId="main"
        tabs={[HOME, CAL]}
        activeTabId={HOME.id}
        isFocused
        onActivate={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(screen.queryByText('Some subject')).toBeNull();
  });

  it('clicking a tab activates it; middle-click closes closeable tabs', () => {
    const onActivate = vi.fn();
    const onClose = vi.fn();
    render(
      <ProTabBar
        paneId="main"
        tabs={[HOME, CAL]}
        activeTabId={HOME.id}
        isFocused
        onActivate={onActivate}
        onClose={onClose}
      />,
    );
    const calTab = screen.getAllByRole('tab')[1];
    fireEvent.click(calTab);
    expect(onActivate).toHaveBeenCalledWith('cal');
    fireEvent.mouseDown(calTab, { button: 1 });
    expect(onClose).toHaveBeenCalledWith('cal');
    // The pinned home tab has no close affordance.
    fireEvent.mouseDown(screen.getAllByRole('tab')[0], { button: 1 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('dropping a dragged tab on another tab reorders through the store', () => {
    seedStore([HOME, CAL, TASKS, EM]);
    render(
      <ProTabBar
        paneId="main"
        tabs={[HOME, CAL, TASKS]}
        activeTabId={HOME.id}
        isFocused
        onActivate={() => {}}
        onClose={() => {}}
      />,
    );
    const [, calEl, tasksEl] = screen.getAllByRole('tab');
    const dt = new MockDataTransfer();
    fireEvent.dragStart(tasksEl, { dataTransfer: dt });
    expect(dt.getData(PRO_TAB_DRAG_MIME)).toBe('tasks');
    // Over the left half of a tab: the dragged one goes before it.
    calEl.getBoundingClientRect = () => ({ left: 0, right: 100, top: 0, bottom: 36, width: 100, height: 36, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    const over = createEvent.dragOver(calEl, { dataTransfer: dt });
    Object.defineProperty(over, 'clientX', { value: 10 });
    fireEvent(calEl, over);
    fireEvent.drop(calEl, { dataTransfer: dt });
    expect(useProTabStore.getState().tabs.filter((t) => t.paneId === 'main').map((t) => t.id)).toEqual(['home-mail', 'tasks', 'cal']);
  });

  it('dropping a tab from the other pane onto this strip moves it across panes', () => {
    render(
      <ProTabBar
        paneId="main"
        tabs={[HOME, CAL]}
        activeTabId={HOME.id}
        isFocused
        onActivate={() => {}}
        onClose={() => {}}
      />,
    );
    const dt = new MockDataTransfer();
    dt.setData(PRO_TAB_DRAG_MIME, 'em');
    fireEvent.drop(screen.getAllByRole('tab')[1], { dataTransfer: dt });
    const s = useProTabStore.getState();
    expect(s.tabs.find((t) => t.id === 'em')?.paneId).toBe('main');
    // The split emptied, so it collapsed.
  });

  it('dropping dragged emails on the strip reports their separate sources even when ids repeat', () => {
    const onEmailDrop = vi.fn();
    render(
      <ProTabBar
        paneId="main"
        tabs={[HOME, CAL]}
        activeTabId={HOME.id}
        isFocused
        onActivate={() => {}}
        onClose={() => {}}
        onEmailDrop={onEmailDrop}
      />,
    );
    const dt = new MockDataTransfer();
    const sources = [
      { emailId: 'm1', clientAccountId: 'login-a', accountId: 'primary' },
      { emailId: 'm1', clientAccountId: 'login-b', accountId: 'primary' },
    ];
    dt.setData(EMAIL_IDS_DRAG_MIME, JSON.stringify(['m1', 'm1']));
    const tab = screen.getAllByRole('tab')[0];
    expect(fireEvent.drop(tab, { dataTransfer: dt })).toBe(false);
    expect(onEmailDrop).not.toHaveBeenCalled();
    dt.setData(EMAIL_SOURCES_DRAG_MIME, JSON.stringify(sources));
    fireEvent.drop(tab, { dataTransfer: dt });
    expect(onEmailDrop).toHaveBeenCalledWith(sources);
  });

  it("marks the focused pane's active tab with the accent edge", () => {
    const { container, rerender } = render(
      <ProTabBar
        paneId="main"
        tabs={[HOME, CAL]}
        activeTabId={HOME.id}
        isFocused
        onActivate={() => {}}
        onClose={() => {}}
      />,
    );
    expect(container.querySelector('.bg-primary')).not.toBeNull();
    rerender(
      <ProTabBar
        paneId="main"
        tabs={[HOME, CAL]}
        activeTabId={HOME.id}
        isFocused={false}
        onActivate={() => {}}
        onClose={() => {}}
      />,
    );
    expect(container.querySelector('.bg-primary')).toBeNull();
  });
});

// MO-06: the tab order was drag-only.
describe('ProTabBar keyboard', () => {
  beforeEach(() => {
    seedStore([HOME, CAL, EM]);
  });

  function renderBar(onActivate = vi.fn()) {
    render(
      <ProTabBar paneId="main" tabs={[HOME, CAL]} activeTabId={HOME.id} isFocused onActivate={onActivate} onClose={() => {}} />,
    );
    return onActivate;
  }

  it('makes the active tab a Tab stop', () => {
    renderBar();
    const [home, cal] = screen.getAllByRole('tab');
    expect(home).toHaveAttribute('tabindex', '0');
    expect(cal).toHaveAttribute('tabindex', '-1');
  });

  it('moves the tab with Alt+Shift+ArrowRight', () => {
    seedStore([HOME, CAL, TASKS, EM]);
    render(<ProTabBar paneId="main" tabs={[HOME, CAL, TASKS]} activeTabId={CAL.id} isFocused onActivate={() => {}} onClose={() => {}} />);
    fireEvent.keyDown(screen.getAllByRole('tab')[1], { key: 'ArrowRight', altKey: true, shiftKey: true });
    const mainTabs = useProTabStore.getState().tabs.filter((t) => t.paneId === 'main').map((t) => t.id);
    expect(mainTabs).toEqual(['home-mail', 'tasks', 'cal']);
  });

  it('goes to the next tab with ArrowRight without moving it', () => {
    const onActivate = renderBar();
    fireEvent.keyDown(screen.getAllByRole('tab')[0], { key: 'ArrowRight' });
    expect(onActivate).toHaveBeenCalledWith('cal');
    expect(useProTabStore.getState().tabs.map((t) => t.id)).toEqual(['home-mail', 'cal', 'em']);
  });
});

describe('ProTabBar overflow', () => {
  const rect = (left: number, right: number) => ({ left, right, top: 0, bottom: 36, width: right - left, height: 36, x: left, y: 0, toJSON: () => ({}) });

  beforeEach(() => {
    seedStore([HOME, CAL, EM]);
  });

  it('scrolls the strip to a tab past its end, and back to one before its start', () => {
    const strip = document.createElement('div');
    const tab = document.createElement('div');
    strip.getBoundingClientRect = () => rect(100, 500) as DOMRect;
    strip.scrollLeft = 50;

    tab.getBoundingClientRect = () => rect(480, 576) as DOMRect;
    revealInStrip(strip, tab);
    expect(strip.scrollLeft).toBe(126);

    tab.getBoundingClientRect = () => rect(60, 156) as DOMRect;
    revealInStrip(strip, tab);
    expect(strip.scrollLeft).toBe(86);

    tab.getBoundingClientRect = () => rect(200, 296) as DOMRect;
    revealInStrip(strip, tab);
    expect(strip.scrollLeft).toBe(86);
  });

  it('brings the tab that becomes active into view', () => {
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-tab-scroller')) return rect(0, 300) as DOMRect;
      return (this.dataset.tabId === 'cal' ? rect(290, 386) : rect(0, 96)) as DOMRect;
    });
    const bar = (activeTabId: string) => (
      <ProTabBar paneId="main" tabs={[HOME, CAL]} activeTabId={activeTabId} isFocused onActivate={() => {}} onClose={() => {}} />
    );
    const { rerender } = render(bar(HOME.id));
    const strip = document.querySelector<HTMLElement>('[data-tab-scroller]')!;
    expect(strip.scrollLeft).toBe(0);
    rerender(bar(CAL.id));
    expect(strip.scrollLeft).toBe(86);
    spy.mockRestore();
  });

  it('moves along the strip with a vertical mouse wheel, the other way in RTL', () => {
    const { container } = render(
      <div style={{ direction: 'rtl' }}>
        <ProTabBar paneId="main" tabs={[HOME, CAL]} activeTabId={HOME.id} isFocused onActivate={() => {}} onClose={() => {}} />
      </div>,
    );
    const strip = container.querySelector<HTMLElement>('[data-tab-scroller]')!;
    strip.style.direction = 'rtl';
    fireEvent.wheel(strip, { deltaY: 40 });
    expect(strip.scrollLeft).toBe(-40);
    strip.style.direction = 'ltr';
    fireEvent.wheel(strip, { deltaY: 40 });
    expect(strip.scrollLeft).toBe(0);
  });

  it('inserts on the side of the tab the pointer is on in RTL', () => {
    seedStore([HOME, CAL, TASKS, EM]);
    const { container } = render(
      <ProTabBar paneId="main" tabs={[HOME, CAL, TASKS]} activeTabId={HOME.id} isFocused onActivate={() => {}} onClose={() => {}} />,
    );
    const target = container.querySelector<HTMLElement>('[data-tab-id=tasks]')!;
    target.style.direction = 'rtl';
    target.getBoundingClientRect = () => rect(0, 100) as DOMRect;
    const dataTransfer = new MockDataTransfer();
    dataTransfer.setData(PRO_TAB_DRAG_MIME, 'cal');
    // The left half of a tab is its far end in RTL.
    const over = createEvent.dragOver(target, { dataTransfer });
    Object.defineProperty(over, 'clientX', { value: 10 });
    fireEvent(target, over);
    fireEvent.drop(target, { dataTransfer });
    const order = useProTabStore.getState().tabs.filter((t) => t.paneId === 'main').map((t) => t.id);
    expect(order).toEqual(['home-mail', 'tasks', 'cal']);
  });
});

describe('the strip for keyboards and screen readers', () => {
  const strip = (props: Partial<React.ComponentProps<typeof ProTabBar>> = {}) => render(
    <ProTabBar paneId="main" tabs={[HOME, CAL]} activeTabId={HOME.id} isFocused onActivate={() => {}} onClose={() => {}} {...props} />,
  );
  beforeEach(() => seedStore([HOME, CAL, EM]));

  it('is a named tab list that owns its tabs, with every close button outside a tab', () => {
    strip({ side: 'left' });
    const list = screen.getByRole('tablist', { name: 'strip_left' });
    const tabs = screen.getAllByRole('tab');
    expect(list.getAttribute('aria-owns')).toBe(tabs.map((tab) => tab.id).join(' '));
    expect(list.children).toHaveLength(0);
    const close = screen.getByRole('button', { name: 'close_tab' });
    expect(close.closest('[role="tab"], [role="tablist"]')).toBeNull();
    expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['true', 'false']);
  });

  it('ties a tab to its panel only once that is there', () => {
    act(() => useProTabStore.setState({ loadedTabIds: [HOME.id] }));
    strip();
    expect(screen.getAllByRole('tab').map((tab) => tab.getAttribute('aria-controls'))).toEqual(['pro-panel-home-mail', null]);
  });

  it('Home, End and the arrows move along, Delete closes what can be closed', () => {
    const onActivate = vi.fn();
    const onClose = vi.fn();
    strip({ onActivate, onClose });
    const [home, cal] = screen.getAllByRole('tab');
    fireEvent.keyDown(home, { key: 'End' });
    expect(onActivate).toHaveBeenLastCalledWith('cal');
    fireEvent.keyDown(cal, { key: 'Home' });
    expect(onActivate).toHaveBeenLastCalledWith('home-mail');
    fireEvent.keyDown(home, { key: 'Delete' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(cal, { key: 'Delete' });
    expect(onClose).toHaveBeenCalledWith('cal');
  });
});

describe('the menu of a tab', () => {
  beforeEach(() => {
    seedStore([HOME, CAL, EM]);
    useProTabStore.setState({ closedTabs: [] });
  });
  const openMenu = (index: number, tabs = [HOME, CAL]) => {
    render(<ProTabBar paneId={tabs[0].paneId} tabs={tabs} activeTabId={tabs[0].id} isFocused onActivate={() => {}} onClose={useProTabStore.getState().requestCloseTab} />);
    fireEvent.contextMenu(screen.getAllByRole('tab')[index], { clientX: 5, clientY: 5 });
  };

  it('closes the tab, but not the fixed Mail tab', () => {
    openMenu(1);
    fireEvent.click(screen.getByTestId('pro-tab-close'));
    expect(useProTabStore.getState().tabs.map((tab) => tab.id)).toEqual(['home-mail', 'em']);
    cleanup();
    seedStore([HOME, CAL, EM]);
    openMenu(0);
    expect(screen.getByTestId('pro-tab-close')).toBeDisabled();
  });

  it('moves the tab to the other side and back', () => {
    openMenu(1);
    fireEvent.click(screen.getByTestId('pro-tab-move-side'));
    expect(useProTabStore.getState().tabs.find((tab) => tab.id === 'cal')?.paneId).toBe('split');
  });

  it('has the closed tabs by name, and opens the one picked', () => {
    act(() => useProTabStore.getState().closeTab('em'));
    openMenu(0);
    fireEvent.click(screen.getByTestId('pro-tab-closed'));
    fireEvent.click(screen.getByText('Some subject'));
    expect(useProTabStore.getState().tabs.some((tab) => tab.emailData?.emailId === 'msg-1')).toBe(true);
  });
});

describe('whose tab it is', () => {
  const account = (id: string, avatarColor: string) => ({ id, email: id, label: `Label of ${id}`, avatarColor, isConnected: true }) as never;
  const mine = { ...EM, paneId: 'main' as const, emailData: { ...EM.emailData!, clientAccountId: 'b' } };
  const show = () => render(<ProTabBar paneId="main" tabs={[HOME, mine]} activeTabId={HOME.id} isFocused onActivate={() => {}} onClose={() => {}} />);
  afterEach(() => useAccountStore.setState({ accounts: [] }));

  it('shows with several accounts, on messages and not on apps', () => {
    useAccountStore.setState({ accounts: [account('a', '#111111'), account('b', '#22aa22')] });
    show();
    const [home, message] = screen.getAllByRole('tab');
    expect(home.querySelector('[data-account-dot]')).toBeNull();
    expect(message.querySelector('[data-account-dot]')).not.toBeNull();
    expect(message).toHaveAccessibleName('Some subject, Label of b');
    expect(message.title).toBe('Some subject\nLabel of b');
  });

  it('does not with a single one', () => {
    useAccountStore.setState({ accounts: [account('b', '#22aa22')] });
    show();
    expect(screen.getAllByRole('tab')[1].querySelector('[data-account-dot]')).toBeNull();
  });

  it('shows a close button on every tab but Mail, which is its icon beside others', () => {
    const strip = (tabs: ProTab[], shown: ProTab[]) => {
      useProTabStore.setState({ tabs });
      const { container, unmount } = render(<ProTabBar paneId="main" tabs={shown} activeTabId={HOME.id} isFocused onActivate={() => {}} onClose={() => {}} />);
      const seen = [...container.querySelectorAll('[data-pro-tab]')].map((el) => [!!el.querySelector('.sr-only'), !!el.querySelector('[data-tab-close]')]);
      unmount();
      return seen;
    };
    expect(strip([HOME], [HOME])).toEqual([[false, false]]);
    expect(strip([HOME, CAL], [HOME, CAL])).toEqual([[true, false], [false, true]]);
    // Alone beside the other side it can go back there.
    expect(strip([HOME, EM], [HOME])).toEqual([[true, true]]);
  });

  it('takes the tooltip away with a press, until the pointer has left', () => {
    render(<ProTabBar paneId="main" tabs={[HOME, CAL]} activeTabId={HOME.id} isFocused onActivate={() => {}} onClose={() => {}} />);
    const tab = screen.getAllByRole('tab')[1];
    const tip = tab.title;
    expect(tip).not.toBe('');
    fireEvent.pointerDown(tab);
    expect(tab.title).toBe('');
    fireEvent.pointerLeave(tab);
    expect(tab.title).toBe(tip);
  });

  describe('the address a tab carries', () => {
    const start = (tab: ProTab) => {
      useProTabStore.setState({ tabs: [HOME, tab] });
      const { unmount } = render(<ProTabBar paneId="main" tabs={[HOME, tab]} activeTabId={HOME.id} isFocused onActivate={() => {}} onClose={() => {}} />);
      const dataTransfer = new MockDataTransfer();
      fireEvent.dragStart(document.querySelector(`[data-tab-id="${tab.id}"]`)!, { dataTransfer });
      unmount();
      return dataTransfer;
    };

    it('is its link, with the login named, for the browser\'s tab bar', () => {
      const mail = start({ ...EM, paneId: 'main', emailData: { ...EM.emailData!, clientAccountId: 'login-a' } });
      const link = new URL(mail.getData('text/uri-list'));
      expect(link.origin).toBe(window.location.origin);
      expect(link.pathname).toMatch(/\/mail\/message\/msg-1$/);
      expect(link.searchParams.get('account')).toBe('login-a');
      expect(link.searchParams.get('owner')).toBe('acc');
      expect(mail.getData('text/plain')).toBe(mail.getData('text/uri-list'));
      expect(mail.effectAllowed).toBe('copyMove');
      expect(mail.getData(PRO_TAB_DRAG_MIME)).toBe('em');
      expect(start(CAL).getData('text/uri-list')).toMatch(/\/calendar$/);
    });

    it('is left out for a message being written', () => {
      const draft = start({ id: 'new', kind: 'compose', labelKey: '', title: 'New', closeable: true, paneId: 'main' });
      expect(draft.types).toEqual([PRO_TAB_DRAG_MIME]);
      expect(draft.effectAllowed).toBe('move');
    });
  });

  it('gives each tab title dir=auto so Latin subjects truncate at the end in RTL (#2535)', () => {
    useProTabStore.setState({ tabs: [HOME, EM] });
    render(<ProTabBar paneId="main" tabs={[HOME, EM]} activeTabId={EM.id} isFocused onActivate={() => {}} onClose={() => {}} />);
    const title = screen.getByText('Some subject');
    expect(title).toHaveAttribute('dir', 'auto');
  });
});

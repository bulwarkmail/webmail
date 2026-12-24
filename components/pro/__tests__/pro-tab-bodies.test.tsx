import { useEffect, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useIsFocusedProTab, useIsTabInFront, useOwnsKeyboard, usePaneId } from '@/hooks/use-pane-context';
import { useProTabStore, type ProTab } from '@/stores/pro-tab-store';
import { ProTabBodies } from '../pro-tab-bodies';

// Every tab body lives in one list and is placed over its pane with CSS, so a
// tab that changes panes keeps its component, its DOM node and what was typed.

const unmounted = vi.fn();

function Body({ tab }: { tab: ProTab }) {
  const [text, setText] = useState('');
  const pane = usePaneId();
  const inFront = useIsTabInFront();
  const focused = useIsFocusedProTab();
  const keys = useOwnsKeyboard();
  useEffect(() => () => unmounted(tab.id), [tab.id]);
  return (
    <div data-testid={`body-${tab.id}`} data-pane={pane} data-in-front={String(inFront)} data-focused={String(focused)} data-keys={String(keys)}>
      <input aria-label={tab.id} value={text} onChange={(e) => setText(e.target.value)} />
    </div>
  );
}

function Shell({ covered }: { covered?: boolean }) {
  const state = useProTabStore();
  return (
    <ProTabBodies
      tabs={state.tabs}
      activeTabId={state.activeTabId}
      activeSplitTabId={state.activeSplitTabId}
      focusedPaneId={state.focusedPaneId}
      splitSide={state.splitSide}
      splitRatio={state.splitRatio}
      loadedTabIds={state.loadedTabIds}
      covered={covered}
      onPaneFocus={state.setFocusedPane}
      renderBody={(tab) => <Body tab={tab} />}
    />
  );
}

const tab = (id: string, kind: ProTab['kind'], paneId: ProTab['paneId'] = 'main'): ProTab => ({
  id, kind, labelKey: kind, closeable: kind !== 'mail', paneId,
});

function setTabs(tabs: ProTab[], active: string, split: string | null = null) {
  useProTabStore.setState({
    tabs, activeTabId: active, activeSplitTabId: split, focusedPaneId: 'main',
    splitOrientation: split ? 'vertical' : null, splitSide: 'right',
    loadedTabIds: tabs.map((t) => t.id), tabHistory: [active],
  });
}

beforeEach(() => {
  unmounted.mockClear();
});

describe('ProTabBodies', () => {
  it('keeps what was typed when a tab moves to the other pane and back', () => {
    setTabs([tab('home', 'mail'), tab('draft', 'compose'), tab('cal', 'calendar')], 'draft');
    render(<Shell />);
    const field = screen.getByLabelText('draft') as HTMLInputElement;
    fireEvent.change(field, { target: { value: 'Half a sentence' } });

    act(() => useProTabStore.getState().moveTabToPane('draft', 'split'));
    expect(screen.getByLabelText('draft')).toBe(field);
    expect(field.value).toBe('Half a sentence');
    expect(screen.getByTestId('body-draft').dataset.pane).toBe('split');

    act(() => useProTabStore.getState().moveTabToPane('draft', 'main'));
    expect(screen.getByLabelText('draft')).toBe(field);
    expect(field.value).toBe('Half a sentence');
    expect(unmounted).not.toHaveBeenCalled();
  });

  it('never moves a body in the document when tabs are reordered: a frame in it would load again', () => {
    setTabs([tab('home', 'mail'), tab('b', 'compose'), tab('a', 'calendar')], 'home');
    const { container } = render(<Shell />);
    const order = () => [...container.querySelectorAll('[data-testid^="body-"]')].map((el) => el.getAttribute('data-testid'));
    const before = order();
    act(() => useProTabStore.getState().reorderTab('a', 'home', 'before'));
    act(() => useProTabStore.getState().moveTabToPane('b', 'split', { side: 'left' }));
    expect(order()).toEqual(before);
    expect(unmounted).not.toHaveBeenCalled();
  });

  it('tells a body whether it is in front of its pane, and which single one has the keys', () => {
    setTabs([tab('home', 'mail'), tab('files', 'files'), tab('msg', 'email', 'split')], 'home', 'msg');
    render(<Shell />);
    const at = (id: string) => screen.getByTestId(`body-${id}`).dataset;
    expect(at('home')).toMatchObject({ inFront: 'true', focused: 'true', keys: 'true' });
    expect(at('msg')).toMatchObject({ inFront: 'true', focused: 'false', keys: 'false' });
    expect(at('files')).toMatchObject({ inFront: 'false', focused: 'false', keys: 'false' });
  });

  it('keeps every tab under a sidebar app, none of them in front', () => {
    setTabs([tab('home', 'mail'), tab('draft', 'compose')], 'draft');
    const { rerender } = render(<Shell />);
    const field = screen.getByLabelText('draft') as HTMLInputElement;
    fireEvent.change(field, { target: { value: 'Half a sentence' } });
    rerender(<Shell covered />);
    expect(screen.getByTestId('body-draft').dataset).toMatchObject({ inFront: 'false', focused: 'false', keys: 'false' });
    rerender(<Shell />);
    expect(screen.getByLabelText('draft')).toBe(field);
    expect(field.value).toBe('Half a sentence');
    expect(unmounted).not.toHaveBeenCalled();
  });

  it('makes the pane active that the keyboard focus moves into', () => {
    setTabs([tab('home', 'mail'), tab('msg', 'email', 'split')], 'home', 'msg');
    render(<Shell />);
    act(() => screen.getByLabelText('msg').focus());
    expect(useProTabStore.getState().focusedPaneId).toBe('split');
    act(() => screen.getByLabelText('home').focus());
    expect(useProTabStore.getState().focusedPaneId).toBe('main');
  });
});

describe('outside the Pro shell', () => {
  it('a page is in front and has the keys', () => {
    render(<Body tab={tab('page', 'mail')} />);
    expect(screen.getByTestId('body-page').dataset).toMatchObject({ inFront: 'true', focused: 'false', keys: 'true' });
  });
});

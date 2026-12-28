import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaneIdContext, ProTabFocusContext } from '@/hooks/use-pane-context';
import { mergedDesktopState, resetDesktopCommands, runDesktopCommand, useDesktopCommands } from '../commands';
import type { BulwarkDesktopBridge, DesktopMenuState } from '../types';

// In the Pro shell every open tab is mounted. A menu command belongs to the one
// the user is in, and one the menu shows as off doesn't run.

function Surface({ run, state }: { run: () => void; state: DesktopMenuState }) {
  useDesktopCommands({ 'message.delete': run }, state);
  return null;
}

function Tab({ focused, children }: { focused: boolean; children: React.ReactNode }) {
  return (
    <PaneIdContext.Provider value="main">
      <ProTabFocusContext.Provider value={focused}>{children}</ProTabFocusContext.Provider>
    </PaneIdContext.Provider>
  );
}

beforeEach(() => {
  window.bulwarkDesktop = { version: 1, platform: 'linux', menu: { setState: vi.fn(), onCommand: () => () => {} } } as unknown as BulwarkDesktopBridge;
});
afterEach(() => {
  cleanup();
  window.bulwarkDesktop = undefined;
  resetDesktopCommands();
});

describe('menu commands with several tabs mounted', () => {
  it('run in the focused tab, not in the one mounted last', () => {
    const shown = vi.fn();
    const hidden = vi.fn();
    const tabs = (front: 'a' | 'b') => (
      <>
        <Tab focused={front === 'a'}><Surface run={shown} state={{ 'message.delete': true }} /></Tab>
        <Tab focused={front === 'b'}><Surface run={hidden} state={{ 'message.delete': true }} /></Tab>
      </>
    );
    const { rerender } = render(tabs('a'));
    act(() => { runDesktopCommand('message.delete'); });
    expect(shown).toHaveBeenCalledTimes(1);
    expect(hidden).not.toHaveBeenCalled();

    rerender(tabs('b'));
    act(() => { runDesktopCommand('message.delete'); });
    expect(shown).toHaveBeenCalledTimes(1);
    expect(hidden).toHaveBeenCalledTimes(1);
  });

  it('take their state from the focused tab too', () => {
    render(
      <>
        <Tab focused={false}><Surface run={vi.fn()} state={{ 'message.delete': true }} /></Tab>
        <Tab focused><Surface run={vi.fn()} state={{ 'message.delete': false }} /></Tab>
      </>,
    );
    expect(mergedDesktopState()).toEqual({ 'message.delete': false });
  });
});

describe('a command that is off', () => {
  it.each([[false], [{ enabled: false, checked: true }]])('does not run (%j)', (off) => {
    const run = vi.fn();
    render(<Surface run={run} state={{ 'message.delete': off }} />);
    expect(runDesktopCommand('message.delete')).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });
});

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComposerDraftData } from '@/components/email/email-composer';

// One draft, one composer: two on the same one replace each other's version of it, and
// the one left over after a send could send it again.
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@/components/email/email-composer', () => ({ EmailComposer: () => <div data-testid="composer" /> }));

const { ProComposeTabBody } = await import('../pro-compose-tab-body');
const { useProTabStore } = await import('@/stores/pro-tab-store');

const initialData = { draftId: 'd1', draftLocalAccountId: 'a', subject: 'Half', mode: 'compose' } as ComposerDraftData;
const data = { sessionId: 1, mode: 'compose' as const, title: 'Half', initialData };

/** Web Locks as another window sees them: one holder, the rest wait. */
function fakeLocks() {
  const holders = new Map<string, Promise<unknown>>();
  return {
    request: (name: string, { signal }: { signal: AbortSignal }, run: () => Promise<void>) => new Promise<void>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')));
      const wait = holders.get(name) ?? Promise.resolve();
      const turn = wait.then(() => (signal.aborted ? undefined : run()));
      holders.set(name, turn);
      void turn.then(() => resolve());
    }),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: fakeLocks() });
  useProTabStore.setState({ tabs: [{ id: 'mail', kind: 'mail', labelKey: 'mail', closeable: false, paneId: 'main' }], activeTabId: 'mail', activeSplitTabId: null, focusedPaneId: 'main', splitOrientation: null, loadedTabIds: [], tabHistory: [], closedTabs: [] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, 'locks');
});
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('a draft that is open already', () => {
  it('comes to the front instead of opening a second tab', () => {
    const { openComposeTab } = useProTabStore.getState();
    const first = openComposeTab(data);
    useProTabStore.getState().setActiveTab('mail');
    expect(openComposeTab({ ...data, sessionId: 2 })).toBe(first);
    expect(useProTabStore.getState()).toMatchObject({ activeTabId: first, tabs: [{ id: 'mail' }, { id: first }] });
  });

  it('opens beside a draft with the same id in another account', () => {
    const { openComposeTab } = useProTabStore.getState();
    openComposeTab(data);
    openComposeTab({ ...data, initialData: { ...initialData, draftLocalAccountId: 'b' } });
    expect(useProTabStore.getState().tabs).toHaveLength(3);
  });

  it('is not opened again while another window has it, and is once that one lets go', async () => {
    let letGo = () => {};
    void navigator.locks.request('bulwark-draft:a:d1', { signal: new AbortController().signal }, () => new Promise<void>((resolve) => { letGo = resolve; }));
    render(<ProComposeTabBody tabId="t" data={data} />);
    await wait(2000);
    expect(screen.queryByTestId('composer')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('draft_elsewhere_title');
    letGo();
    await act(async () => { screen.getByRole('button').click(); });
    await wait(10);
    expect(screen.getByTestId('composer')).toBeTruthy();
  });

  it('opens at once with text only this window has', () => {
    void navigator.locks.request('bulwark-draft:a:d1', { signal: new AbortController().signal }, () => new Promise<void>(() => {}));
    render(<ProComposeTabBody tabId="t" data={{ ...data, initialData: { ...initialData, unsaved: true } }} />);
    expect(screen.getByTestId('composer')).toBeTruthy();
  });
});

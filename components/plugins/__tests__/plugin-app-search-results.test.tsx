import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PluginAppSearchResults, usePluginAppSearchResults, APP_SEARCH_PAUSE_MS } from '../plugin-app-search-results';
import { checkAppSearchResults, type AppSearchHook, type ProvidedAppSearchResult } from '@/lib/plugin-app-search-results';
import { setActionDispatcher } from '@/lib/plugin-sandbox/actions';
import { usePluginStore } from '@/stores/plugin-store';

// The app search block: a click the app opens stays with the app; any other
// click goes back to the plugin as onAction.

const dispatch = vi.fn().mockResolvedValue(undefined);

beforeEach(() => {
  dispatch.mockClear();
  setActionDispatcher(dispatch);
  usePluginStore.setState({ plugins: [{ id: 'docs', name: 'Docs Index' }] } as never);
});

afterEach(() => {
  cleanup();
  setActionDispatcher(null);
});

type Entry = ProvidedAppSearchResult & { ref?: string };
const results: Entry[] = [
  { pluginId: 'docs', key: 'own', title: 'Lease 2026', snippet: '', ref: 'r1' },
  { pluginId: 'docs', key: 'none', title: 'A note', snippet: '' },
];

function renderBlock(onOpen?: (result: Entry) => boolean) {
  render(<PluginAppSearchResults surface="test-search-results" results={results} pending={false} context={{ query: 'q' }} onOpen={onOpen} />);
}

describe('PluginAppSearchResults', () => {
  it('leaves a click the app opens to the app', () => {
    const onOpen = vi.fn((r: Entry) => !!r.ref);
    renderBlock(onOpen);
    fireEvent.click(screen.getByRole('button', { name: /Lease 2026/ }));
    expect(onOpen).toHaveBeenCalledWith(results[0]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('gives the plugin a click the app does not open', () => {
    const onOpen = vi.fn((r: Entry) => !!r.ref);
    renderBlock(onOpen);
    fireEvent.click(screen.getByRole('button', { name: /A note/ }));
    expect(onOpen).toHaveBeenCalledWith(results[1]);
    expect(dispatch).toHaveBeenCalledWith('docs', 'test-search-results', 'none', { query: 'q' });
  });

  it('gives the plugin every click where the app opens nothing', () => {
    renderBlock();
    fireEvent.click(screen.getByRole('button', { name: /Lease 2026/ }));
    expect(dispatch).toHaveBeenCalledWith('docs', 'test-search-results', 'own', { query: 'q' });
  });
});

// The app says "nothing matches" only once the plugins have answered: the hook
// is pending from the very render in which the text changes, not from the
// effect after it (that left one frame of "No contacts match").
describe('usePluginAppSearchResults', () => {
  function fakeHook() {
    const answers: Array<(value: unknown) => void> = [];
    const hook: AppSearchHook = {
      size: 1,
      ask: () => [{ pluginId: 'docs', answer: new Promise((resolve) => { answers.push((value) => resolve({ value })); }) }],
      check: (pluginId, value) => checkAppSearchResults(pluginId, value),
    };
    return { hook, answers };
  }
  const seen: Array<{ query: string; pending: boolean; titles: string[] }> = [];
  function Probe({ hook, query, scope = 'here' }: { hook: AppSearchHook; query: string; scope?: string }) {
    const { results, pending } = usePluginAppSearchResults(hook, query, scope, {}, true);
    seen.push({ query, pending, titles: results.map((r) => r.title) });
    return null;
  }
  beforeEach(() => { seen.length = 0; vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('is pending in every render from the first key until the plugin answers', async () => {
    const { hook, answers } = fakeHook();
    const view = render(<Probe hook={hook} query="" />);
    expect(seen.every((r) => !r.pending)).toBe(true);
    seen.length = 0;
    view.rerender(<Probe hook={hook} query="stone" />);
    expect(seen[0]).toEqual({ query: 'stone', pending: true, titles: [] });
    await act(async () => { vi.advanceTimersByTime(APP_SEARCH_PAUSE_MS); });
    expect(seen.every((r) => r.pending)).toBe(true);
    await act(async () => { answers[0]([{ key: 'a', title: 'Ben Lab', snippet: '' }]); });
    expect(seen[seen.length - 1]).toEqual({ query: 'stone', pending: false, titles: ['Ben Lab'] });
  });

  it('keeps the entries while the text changes in the same scope, pending again at once; drops them for another scope', async () => {
    const { hook, answers } = fakeHook();
    const view = render(<Probe hook={hook} query="stone" />);
    await act(async () => { vi.advanceTimersByTime(APP_SEARCH_PAUSE_MS); });
    await act(async () => { answers[0]([{ key: 'a', title: 'Ben Lab', snippet: '' }]); });
    seen.length = 0;
    view.rerender(<Probe hook={hook} query="stonew" />);
    expect(seen[0]).toEqual({ query: 'stonew', pending: true, titles: ['Ben Lab'] });
    seen.length = 0;
    view.rerender(<Probe hook={hook} query="stonew" scope="there" />);
    expect(seen[0]).toEqual({ query: 'stonew', pending: true, titles: [] });
  });

  it('clears at once when the box is emptied', async () => {
    const { hook, answers } = fakeHook();
    const view = render(<Probe hook={hook} query="stone" />);
    await act(async () => { vi.advanceTimersByTime(APP_SEARCH_PAUSE_MS); });
    await act(async () => { answers[0]([{ key: 'a', title: 'Ben Lab', snippet: '' }]); });
    seen.length = 0;
    view.rerender(<Probe hook={hook} query="" />);
    expect(seen[0]).toEqual({ query: '', pending: false, titles: [] });
  });

  it('is not left pending when a plugin starts answering after the text was typed', async () => {
    const { hook } = fakeHook();
    const late = { ...hook, size: 0 };
    const view = render(<Probe hook={late} query="stone" />);
    await act(async () => { vi.advanceTimersByTime(APP_SEARCH_PAUSE_MS); });
    late.size = 1;
    seen.length = 0;
    view.rerender(<Probe hook={late} query="stone" />);
    await act(async () => { vi.advanceTimersByTime(APP_SEARCH_PAUSE_MS); });
    expect(seen[seen.length - 1]).toEqual({ query: 'stone', pending: false, titles: [] });
  });
});

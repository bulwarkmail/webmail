import { beforeEach, describe, expect, it } from 'vitest';
import { useGlobalSearchStore } from '@/stores/global-search-store';

describe('global-search-store', () => {
  beforeEach(() => {
    useGlobalSearchStore.setState({ isOpen: false, query: '', scope: 'all', accountId: null });
  });

  it('opens with an optional initial query and closes without losing it', () => {
    const s = useGlobalSearchStore.getState();
    s.openPalette('report');
    expect(useGlobalSearchStore.getState()).toMatchObject({ isOpen: true, query: 'report' });
    useGlobalSearchStore.getState().closePalette();
    expect(useGlobalSearchStore.getState()).toMatchObject({ isOpen: false, query: 'report' });
    // It holds commands too now, so each opening starts empty.
    useGlobalSearchStore.getState().openPalette();
    expect(useGlobalSearchStore.getState().query).toBe('');
  });

  it('rejects unknown scopes', () => {
    useGlobalSearchStore.getState().setScope('mail');
    expect(useGlobalSearchStore.getState().scope).toBe('mail');
    useGlobalSearchStore.getState().setScope('bogus' as never);
    expect(useGlobalSearchStore.getState().scope).toBe('all');
  });

  it('persists only the scope', () => {
    useGlobalSearchStore.setState({ isOpen: true, query: 'secret', scope: 'files', accountId: 'a' });
    const raw = localStorage.getItem('global-search');
    expect(raw).toBeTruthy();
    const persisted = JSON.parse(raw as string);
    expect(persisted.state).toEqual({ scope: 'files' });
  });
});

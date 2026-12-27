import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { noteNotTold } from '@/lib/jmap/not-told';
import { useToastStore } from '@/stores/toast-store';
import { useNotToldNotices } from '../use-not-told-notices';

describe('useNotToldNotices', () => {
  it('says who was not told of a change, each reason once, and nothing when the server says nothing', () => {
    useToastStore.setState({ toasts: [] });
    const { unmount } = renderHook(() => useNotToldNotices());
    noteNotTold({ updated: { a: null, b: null }, notTold: { a: 'no address', b: 'no address' } });
    noteNotTold({ updated: { a: null } });
    const shown = useToastStore.getState().toasts.map((toast) => [toast.type, toast.title, toast.message]);
    expect(shown).toEqual([['warning', 'not_told', 'No address']]);
    unmount();
  });
});

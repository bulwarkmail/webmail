import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { emitPushStateChange } from '@/lib/push-events';
import { useFilesPushRefresh } from '../use-files-push-refresh';

// A file added in another client (WebDAV) came in as a FileNode push change,
// and the Files view kept showing the old folder until Refresh. (#2087)
describe('the Files view on a pushed FileNode change', () => {
  const client = {} as IJMAPClient;
  const push = (types: Record<string, string>, role: 'active' | 'background' = 'active') =>
    emitPushStateChange({ '@type': 'StateChange', changed: { x: types } } as never, client, role);

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('lists the folder again, once for a burst of changes', () => {
    const refresh = vi.fn();
    renderHook(() => useFilesPushRefresh(refresh, true));
    push({ FileNode: 's1' });
    push({ FileNode: 's2' });
    vi.advanceTimersByTime(1000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('ignores other data, other logins, and a page that lists nothing yet', () => {
    const refresh = vi.fn();
    const { rerender } = renderHook(({ on }) => useFilesPushRefresh(refresh, on), { initialProps: { on: true } });
    push({ Mailbox: 's1', Email: 's2' });
    push({ FileNode: 's3' }, 'background');
    vi.advanceTimersByTime(1000);
    rerender({ on: false });
    push({ FileNode: 's4' });
    vi.advanceTimersByTime(1000);
    expect(refresh).not.toHaveBeenCalled();
  });
});

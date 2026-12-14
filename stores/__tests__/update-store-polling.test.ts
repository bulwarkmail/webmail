import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A visitor who is not signed in gets no update status, and the store lives
// on through the sign-in. The first signed-in view has to ask again, or the
// admin's update dot stays dark until the next poll.

vi.mock('@/lib/browser-navigation', () => ({ apiFetch: vi.fn() }));
vi.mock('@/lib/lite', () => ({ IS_LITE: false }));

import { apiFetch } from '@/lib/browser-navigation';
import { useUpdateStore } from '@/stores/update-store';

const fetchMock = vi.mocked(apiFetch);
const STATUS = {
  schema: 1 as const, current: '1.9.0', latest: '1.9.2', updateAvailable: true, severity: 'security' as const,
  url: 'https://example.org/release', advisory: null, checkedAt: '2026-12-01T00:00:00Z',
};
const answer = (status: typeof STATUS | null) =>
  new Response(JSON.stringify({ status, lastCheckedAt: null, lastSuccessAt: null }), { status: 200 });

async function settle() {
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  useUpdateStore.setState({ status: null, loading: false, lastFetchedAt: null });
});

afterEach(() => {
  useUpdateStore.getState().stopPolling();
  vi.useRealTimers();
});

describe('update status polling', () => {
  it('asks again when a view opens while there is no status', async () => {
    fetchMock.mockImplementationOnce(async () => answer(null));
    useUpdateStore.getState().startPolling();
    await settle();
    expect(useUpdateStore.getState().status).toBeNull();

    // Signed in since: the next view to open gets the status at once.
    fetchMock.mockImplementationOnce(async () => answer(STATUS));
    useUpdateStore.getState().startPolling();
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(useUpdateStore.getState().status).toEqual(STATUS);
  });

  it('leaves a status it has to the poll', async () => {
    fetchMock.mockImplementation(async () => answer(STATUS));
    useUpdateStore.getState().startPolling();
    await settle();
    useUpdateStore.getState().startPolling();
    useUpdateStore.getState().startPolling();
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('shares one request between views that open together', async () => {
    fetchMock.mockImplementation(async () => answer(null));
    useUpdateStore.getState().startPolling();
    useUpdateStore.getState().startPolling();
    useUpdateStore.getState().startPolling();
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

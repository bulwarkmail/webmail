import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', async (importOriginal) => ({ ...(await importOriginal<object>()), apiFetch: fetchMock }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));

import { AppTopBannerSlot } from '@/components/plugins/app-top-banner-slot';
import { EmbeddedContext } from '@/hooks/use-is-embedded';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { usePolicyStore } from '@/stores/policy-store';

// The line that says the organisation's settings couldn't be loaded. It is
// there exactly while the page holds to the strict values.

const notice = () => screen.queryByTestId('policy-missing-notice');
const fetchPolicy = () => act(() => usePolicyStore.getState().fetchPolicy());

beforeEach(() => {
  localStorage.clear();
  fetchMock.mockReset();
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY }, rawPolicy: { ...DEFAULT_POLICY }, loaded: false, fetching: false, source: 'none', partial: false, missing: false });
});

afterEach(() => act(() => usePolicyStore.getState().setSignedIn(false)));

describe('the line about organisation settings that did not load', () => {
  it('comes with a failure, stays through further tries and goes with the answer', async () => {
    usePolicyStore.getState().setSignedIn(true);
    render(<AppTopBannerSlot />);
    expect(notice()).toBeNull();

    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await fetchPolicy();
    const line = notice();
    expect(line).toHaveTextContent('missing');
    expect(line).toHaveAttribute('role', 'status');
    await fetchPolicy();
    expect(notice()).toBe(line);

    fetchMock.mockResolvedValue(new Response(JSON.stringify(DEFAULT_POLICY)));
    await fetchPolicy();
    expect(notice()).toBeNull();
  });

  it("isn't there for a page nobody is signed in to, nor in a pane of the Pro shell, which shows it once itself", async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const { unmount } = render(<AppTopBannerSlot />);
    await fetchPolicy();
    expect(notice()).toBeNull();
    unmount();

    usePolicyStore.setState({ missing: true });
    render(<EmbeddedContext.Provider value={true}><AppTopBannerSlot /></EmbeddedContext.Provider>);
    expect(notice()).toBeNull();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GIVE_UP_MS,
  SHOW_DELAY_MS,
  finishNavigationProgress,
  isNavigationProgressShown,
  pageDrawn,
  startNavigationProgress,
  subscribeNavigationProgress,
} from '../navigation-progress';
import { onRouterTransitionStart } from '@/instrumentation-client';

describe('navigation progress', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.history.replaceState(null, '', '/en/mail');
    pageDrawn();
  });

  afterEach(() => {
    finishNavigationProgress();
    vi.useRealTimers();
  });

  it('shows once a navigation to another page takes longer than the delay', () => {
    startNavigationProgress('/en/settings');
    vi.advanceTimersByTime(SHOW_DELAY_MS - 1);
    expect(isNavigationProgressShown()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(isNavigationProgressShown()).toBe(true);
  });

  it('never shows for a navigation that finishes within the delay', () => {
    startNavigationProgress('/en/settings');
    vi.advanceTimersByTime(SHOW_DELAY_MS - 1);
    finishNavigationProgress();
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    expect(isNavigationProgressShown()).toBe(false);
  });

  it('ignores a navigation that only changes the search or hash of the page', () => {
    startNavigationProgress('/en/mail?folder=inbox#top');
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    expect(isNavigationProgressShown()).toBe(false);
  });

  it('shows for Back and Forward, whose address is in the address bar before the page has drawn', () => {
    window.history.replaceState(null, '', '/en/calendar');
    startNavigationProgress(`${window.location.origin}/en/calendar`);
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    expect(isNavigationProgressShown()).toBe(true);
  });

  it('hides when a later navigation returns to the current page', () => {
    startNavigationProgress('/en/settings');
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    startNavigationProgress('/en/mail');
    expect(isNavigationProgressShown()).toBe(false);
  });

  it('hides after the give-up time when the page never changes', () => {
    startNavigationProgress('/en/settings');
    vi.advanceTimersByTime(GIVE_UP_MS - 1);
    expect(isNavigationProgressShown()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(isNavigationProgressShown()).toBe(false);
  });

  it("starts from Next's router transition hook", () => {
    onRouterTransitionStart('/en/settings');
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    expect(isNavigationProgressShown()).toBe(true);
  });

  it('tells subscribers when it shows and hides, and stops after unsubscribing', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeNavigationProgress(listener);
    startNavigationProgress('/en/settings');
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    finishNavigationProgress();
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    startNavigationProgress('/en/settings');
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

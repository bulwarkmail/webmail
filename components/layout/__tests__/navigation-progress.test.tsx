import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NavigationProgress } from '../navigation-progress';
import { SHOW_DELAY_MS, finishNavigationProgress, startNavigationProgress } from '@/lib/navigation-progress';

const nav = vi.hoisted(() => ({ pathname: '/en/mail' }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));

describe('NavigationProgress', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    nav.pathname = '/en/mail';
    window.history.replaceState(null, '', '/en/mail');
  });

  afterEach(() => {
    act(() => finishNavigationProgress());
    vi.useRealTimers();
  });

  it('shows a labelled progress bar while a slow navigation runs and hides it when the page changes', () => {
    const { rerender } = render(<NavigationProgress />);
    expect(screen.queryByRole('progressbar')).toBeNull();

    act(() => {
      startNavigationProgress('/en/settings');
      vi.advanceTimersByTime(SHOW_DELAY_MS);
    });
    expect(screen.getByRole('progressbar', { name: 'loading' })).toBeInTheDocument();

    nav.pathname = '/en/settings';
    rerender(<NavigationProgress />);
    expect(screen.queryByRole('progressbar')).toBeNull();
  });
});

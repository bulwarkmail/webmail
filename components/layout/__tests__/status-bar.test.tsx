import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StatusBar } from '../status-bar';
import { useActivity } from '@/lib/activity';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';

const part = (name: string) => document.querySelector<HTMLElement>(`[data-status-part="${name}"]`);

function Sends({ now }: { now: boolean }) {
  useActivity('sending', now);
  return null;
}

describe('StatusBar', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useEmailStore.setState({ isLoading: false, isLoadingMore: false, isLoadingEmail: false, quota: null });
  });
  afterEach(() => {
    vi.useRealTimers();
    useAuthStore.setState({ connectionLost: false });
  });

  it('says what takes a while and not what is over at once, a message on its way before a list loading', () => {
    const { rerender } = render(<><StatusBar /><Sends now={false} /></>);
    act(() => useEmailStore.setState({ isLoading: true }));
    act(() => { vi.advanceTimersByTime(200); });
    act(() => useEmailStore.setState({ isLoading: false }));
    act(() => { vi.advanceTimersByTime(1000); });
    expect(part('activity')).toHaveAttribute('data-state', 'idle');

    act(() => useEmailStore.setState({ isLoading: true }));
    rerender(<><StatusBar /><Sends now /></>);
    act(() => { vi.advanceTimersByTime(400); });
    expect(part('activity')).toHaveAttribute('data-state', 'sending');
    rerender(<><StatusBar /></>);
    act(() => { vi.advanceTimersByTime(400); });
    expect(part('activity')).toHaveAttribute('data-state', 'loading');
  });

  it('says when the connection is being brought back', () => {
    render(<StatusBar />);
    expect(part('connection')).toHaveAttribute('data-state', 'online');
    act(() => useAuthStore.setState({ connectionLost: true }));
    expect(part('connection')).toHaveAttribute('data-state', 'reconnecting');
  });

  it('shows the storage only where the server has a limit, with the numbers on a click', () => {
    render(<StatusBar />);
    expect(part('quota')).toBeNull();
    act(() => useEmailStore.setState({ quota: { used: 95, total: 100 } as never }));
    expect(document.querySelector('[data-quota-level]')).toHaveAttribute('data-quota-level', 'full');
    fireEvent.click(screen.getByRole('button', { name: 'storage' }));
    expect(screen.getByText('storage_free')).toBeInTheDocument();
  });
});

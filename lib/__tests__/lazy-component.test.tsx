import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '@/components/error/error-boundary';
import { lazyComponent } from '@/lib/lazy-component';
import { useToastStore } from '@/stores/toast-store';

// A part of the app whose code can't be fetched: no connection, or its file is gone after a deploy.

const Part = ({ onClose: _onClose }: { onClose?: () => void }) => <p>part</p>;
const failure = () => Object.assign(new Error('Failed to load chunk /_next/static/chunks/a.js'), { name: 'ChunkLoadError' });
const setOnline = (online: boolean) => Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });

function Page({ children }: { children: React.ReactNode }) {
  return <ErrorBoundary fallback={() => <p>page gone</p>}><p>page</p>{children}</ErrorBoundary>;
}

describe('a part that does not load', () => {
  beforeEach(() => {
    // React reports what a boundary caught.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    useToastStore.setState({ toasts: [] });
    setOnline(false);
  });
  afterEach(() => {
    cleanup();
    setOnline(true);
    vi.restoreAllMocks();
  });

  it('closes with a notice, leaves the page, and is fetched again the next time', async () => {
    const load = vi.fn(async () => Part).mockRejectedValueOnce(failure());
    const Lazy = lazyComponent(load);
    let open = (_open: boolean) => {};
    function Opener() {
      const [isOpen, setOpen] = useState(true);
      open = setOpen;
      return isOpen ? <Lazy onClose={() => setOpen(false)} /> : <p>closed</p>;
    }
    render(<Page><Opener /></Page>);
    await screen.findByText('closed');
    expect(screen.getByText('page')).toBeTruthy();
    expect(useToastStore.getState().toasts.map((toast) => toast.title)).toEqual(['action_offline']);
    act(() => open(true));
    await screen.findByText('part');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('comes once there is a connection when nothing can close it', async () => {
    const Lazy = lazyComponent(vi.fn(async () => Part).mockRejectedValueOnce(failure()));
    render(<Page><Lazy /></Page>);
    await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(1));
    expect(screen.queryByText('part')).toBeNull();
    setOnline(true);
    act(() => { window.dispatchEvent(new Event('online')); });
    await screen.findByText('part');
  });

  it('says nothing about the connection when there is one', async () => {
    setOnline(true);
    const closed = vi.fn();
    const Lazy = lazyComponent<{ onClose: () => void }>(vi.fn(async () => Part).mockRejectedValueOnce(failure()));
    render(<Page><Lazy onClose={closed} /></Page>);
    await waitFor(() => expect(closed).toHaveBeenCalledOnce());
    expect(useToastStore.getState().toasts).toEqual([]);
  });

  it('leaves an error of the part itself to the page', async () => {
    const Lazy = lazyComponent(async () => function Broken(): null { throw new Error('broken'); });
    render(<Page><Lazy /></Page>);
    await screen.findByText('page gone');
  });
});

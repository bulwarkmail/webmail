import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EdgeDrawer } from '@/components/layout/edge-drawer';
import { ToastContainer, type Toast } from '../toast';

// On a phone an open folder menu is as wide as the toasts, and they covered its folders.

const media = vi.hoisted(() => ({ phone: true }));
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@/hooks/use-media-query', () => ({ useMediaQuery: () => media.phone, narrowerThan: () => '' }));

const undo = { label: 'Undo', onClick: () => {} };
const archived: Toast = { id: 'archived', type: 'success', title: 'Archived', duration: 5000, action: undo };
const deleted: Toast = { id: 'deleted', type: 'success', title: 'Folder deleted', duration: 5000, action: undo };
const sending: Toast = { id: 'sending', type: 'success', title: 'Sending', duration: 5000, pauseOnHover: false, action: undo };
const onClose = vi.fn();

const page = (open: boolean, toasts: Toast[]) => (
  <>
    <EdgeDrawer open={open} onClose={() => {}}><button>Inbox</button></EdgeDrawer>
    <ToastContainer toasts={toasts} onClose={onClose} />
  </>
);
const steppedAside = (title: string) => !!screen.getByText(title).closest('.invisible');

beforeEach(() => {
  vi.useFakeTimers();
  media.phone = true;
  onClose.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('a toast on a phone with a drawer open', () => {
  it('steps aside with its countdown waiting, and is back with its Undo afterwards', () => {
    const { rerender } = render(page(false, [archived]));
    act(() => { vi.advanceTimersByTime(2000); });
    rerender(page(true, [archived]));
    expect(steppedAside('Archived')).toBe(true);
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(onClose).not.toHaveBeenCalled();
    rerender(page(false, [archived]));
    expect(steppedAside('Archived')).toBe(false);
    act(() => { vi.advanceTimersByTime(2500); });
    expect(onClose).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(2000); });
    expect(onClose).toHaveBeenCalledWith('archived');
  });

  it('shows when it comes from something done in the drawer', () => {
    const { rerender } = render(page(true, []));
    rerender(page(true, [deleted]));
    expect(steppedAside('Folder deleted')).toBe(false);
  });

  it('stays when its action stops working at a fixed time', () => {
    const { rerender } = render(page(false, [sending]));
    rerender(page(true, [sending]));
    expect(steppedAside('Sending')).toBe(false);
  });

  it('stays on a wider screen, beside the drawer', () => {
    media.phone = false;
    const { rerender } = render(page(false, [archived]));
    rerender(page(true, [archived]));
    expect(steppedAside('Archived')).toBe(false);
  });
});

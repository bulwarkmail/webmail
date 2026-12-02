import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';
import { ToastItem, type Toast } from '../toast';

const sent: Toast = { id: 't', type: 'success', title: 'Sent', duration: 8000 };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the countdown of a toast', () => {
  it('keeps counting down after the toast is clicked with the mouse', () => {
    const onClose = vi.fn();
    const { container } = render(<ToastItem onClose={onClose} toast={sent} />);
    const el = container.querySelector<HTMLElement>('.toast-item')!;
    act(() => {
      fireEvent.pointerDown(el, { pointerType: 'mouse' });
      el.focus();
      fireEvent.pointerUp(el, { pointerType: 'mouse' });
      fireEvent.click(el);
    });
    expect(document.activeElement).toBe(el);
    act(() => { vi.advanceTimersByTime(8400); });
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps counting down after the toast is tapped', () => {
    const onClose = vi.fn();
    const { container } = render(<ToastItem onClose={onClose} toast={sent} />);
    const el = container.querySelector<HTMLElement>('.toast-item')!;
    act(() => {
      fireEvent.pointerDown(el, { pointerType: 'touch', pointerId: 1 });
      fireEvent.pointerUp(el, { pointerType: 'touch', pointerId: 1 });
      fireEvent.mouseDown(el);
      el.focus();
      fireEvent.click(el);
    });
    expect(document.activeElement).toBe(el);
    act(() => { vi.advanceTimersByTime(8400); });
    expect(onClose).toHaveBeenCalled();
  });

  it('waits while the keyboard focus is on it', () => {
    const onClose = vi.fn();
    const { container } = render(<ToastItem onClose={onClose} toast={sent} />);
    act(() => { container.querySelector<HTMLElement>('.toast-item')!.focus(); });
    act(() => { vi.advanceTimersByTime(20000); });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps the time it had left through a pause, however often it redraws meanwhile', () => {
    const onClose = vi.fn();
    const item = (n: number) => <ToastItem key="t" onClose={onClose} toast={sent} onFocusLost={() => n} />;
    const { rerender, container } = render(item(0));
    act(() => { vi.advanceTimersByTime(2000); });
    const el = container.querySelector<HTMLElement>('.toast-item')!;
    act(() => { el.focus(); });
    for (let n = 1; n <= 4; n++) {
      act(() => { vi.advanceTimersByTime(3000); });
      rerender(item(n));
    }
    act(() => { el.blur(); });
    act(() => { vi.advanceTimersByTime(5000); });
    expect(onClose).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1500); });
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps counting through redraws while it runs', () => {
    const onClose = vi.fn();
    const item = (n: number) => <ToastItem key="t" onClose={onClose} toast={sent} onFocusLost={() => n} />;
    const { rerender } = render(item(0));
    for (let n = 1; n <= 6; n++) {
      act(() => { vi.advanceTimersByTime(1000); });
      rerender(item(n));
    }
    act(() => { vi.advanceTimersByTime(2500); });
    expect(onClose).toHaveBeenCalled();
  });

  it('leaves only once, however it redraws on the way out', () => {
    const onClose = vi.fn();
    const item = (n: number) => <ToastItem key="t" onClose={onClose} toast={sent} onFocusLost={() => n} />;
    const { rerender } = render(item(0));
    act(() => { vi.advanceTimersByTime(8000); });
    for (let n = 1; n <= 3; n++) {
      rerender(item(n));
      act(() => { vi.advanceTimersByTime(100); });
    }
    act(() => { vi.advanceTimersByTime(1000); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

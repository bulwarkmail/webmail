import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';
import { ToastItem } from '../toast';
import { TOAST_EASE, TOAST_LEAVE_MS, TOAST_MOVE_MS } from '@/lib/toast-motion';

afterEach(() => {
  vi.useRealTimers();
});

describe('one timing scale for every toast motion', () => {
  it('slides a toast in and out on the same scale', () => {
    const css = readFileSync(join(process.cwd(), 'app/globals.css'), 'utf8');
    expect(css).toMatch(/\.toast-enter\s*{\s*animation:\s*toast-enter var\(--toast-move\) var\(--toast-ease\) forwards;/);
    expect(css).toMatch(/\.toast-exit\s*{\s*animation:\s*toast-exit var\(--toast-leave\) var\(--toast-ease\) forwards;/);

    vi.useFakeTimers();
    const onClose = vi.fn();
    const { container } = render(<ToastItem onClose={onClose} toast={{ id: 't', type: 'success', title: 'Sent', duration: 1000 }} />);
    const item = container.querySelector<HTMLElement>('.toast-item')!;
    expect(item.style.getPropertyValue('--toast-move')).toBe(`${TOAST_MOVE_MS}ms`);
    expect(item.style.getPropertyValue('--toast-leave')).toBe(`${TOAST_LEAVE_MS}ms`);
    expect(item.style.getPropertyValue('--toast-ease')).toBe(TOAST_EASE);
    act(() => { vi.advanceTimersByTime(1000 + TOAST_LEAVE_MS - 1); });
    expect(onClose).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(onClose).toHaveBeenCalled();
  });

  it('flings a swiped toast away as fast as one that slides off', () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    const { container } = render(<ToastItem onClose={onClose} toast={{ id: 't', type: 'info', title: 'Moved', duration: 0 }} />);
    const el = container.querySelector<HTMLElement>('.toast-item')!;
    fireEvent.pointerDown(el, { pointerType: 'touch', pointerId: 1, clientX: 100, clientY: 10 });
    fireEvent.pointerMove(el, { pointerType: 'touch', pointerId: 1, clientX: 200, clientY: 12 });
    fireEvent.pointerUp(el, { pointerType: 'touch', pointerId: 1, clientX: 200, clientY: 12 });
    expect(el.style.transition).toContain(`${TOAST_LEAVE_MS}ms`);
    expect(el.style.transition).toContain(TOAST_EASE);
    act(() => { vi.advanceTimersByTime(TOAST_LEAVE_MS); });
    expect(onClose).toHaveBeenCalled();
  });
});

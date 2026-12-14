import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { ResizeHandle } from '@/components/layout/resize-handle';
import { usePaneWidth } from '../use-pane-width';

const LIMITS = { initial: 256, min: 180, max: 400 };
const KEY = 'test-sidebar-width';

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('usePaneWidth', () => {
  it('starts at the initial width when nothing is stored', () => {
    const { result } = renderHook(() => usePaneWidth(KEY, LIMITS));
    expect(result.current.width).toBe(256);
    expect(result.current.handleProps).toMatchObject({ value: 256, min: 180, max: 400 });
  });

  it('starts at the stored width, kept inside the limits', () => {
    localStorage.setItem(KEY, '300');
    expect(renderHook(() => usePaneWidth(KEY, LIMITS)).result.current.width).toBe(300);
    localStorage.setItem(KEY, '1000');
    expect(renderHook(() => usePaneWidth(KEY, LIMITS)).result.current.width).toBe(400);
    localStorage.setItem(KEY, '20');
    expect(renderHook(() => usePaneWidth(KEY, LIMITS)).result.current.width).toBe(180);
  });

  it('ignores a stored value that is not a number', () => {
    localStorage.setItem(KEY, 'wide');
    expect(renderHook(() => usePaneWidth(KEY, LIMITS)).result.current.width).toBe(256);
  });

  it('starts at the initial width when storage cannot be read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(renderHook(() => usePaneWidth(KEY, LIMITS)).result.current.width).toBe(256);
  });

  it('drags from the width at the start, inside the limits, and stores it at the end', () => {
    const { result } = renderHook(() => usePaneWidth(KEY, LIMITS));
    act(() => result.current.handleProps.onResizeStart());
    expect(result.current.isResizing).toBe(true);
    act(() => result.current.handleProps.onResize(30));
    expect(result.current.width).toBe(286);
    act(() => result.current.handleProps.onResize(500));
    expect(result.current.width).toBe(400);
    act(() => result.current.handleProps.onResize(-20));
    expect(result.current.width).toBe(236);
    expect(localStorage.getItem(KEY)).toBeNull();
    act(() => result.current.handleProps.onResizeEnd());
    expect(result.current.isResizing).toBe(false);
    expect(localStorage.getItem(KEY)).toBe('236');
  });

  it('puts back and stores the initial width on a double-click', () => {
    localStorage.setItem(KEY, '320');
    const { result } = renderHook(() => usePaneWidth(KEY, LIMITS));
    act(() => result.current.handleProps.onDoubleClick());
    expect(result.current.width).toBe(256);
    expect(localStorage.getItem(KEY)).toBe('256');
  });

  it('keeps working when storage cannot be written', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    const { result } = renderHook(() => usePaneWidth(KEY, LIMITS));
    act(() => result.current.handleProps.onResizeStart());
    act(() => result.current.handleProps.onResize(10));
    expect(() => act(() => result.current.handleProps.onResizeEnd())).not.toThrow();
    expect(() => act(() => result.current.handleProps.onDoubleClick())).not.toThrow();
    expect(result.current.width).toBe(256);
  });

  it('drives a ResizeHandle by keyboard', () => {
    function Pane() {
      const pane = usePaneWidth(KEY, LIMITS);
      return (
        <>
          <div data-testid="pane" style={{ width: `${pane.width}px` }} />
          <ResizeHandle pane="sidebar" {...pane.handleProps} />
        </>
      );
    }
    render(<Pane />);
    const handle = screen.getByRole('separator');
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(screen.getByTestId('pane').style.width).toBe('266px');
    expect(handle.getAttribute('aria-valuenow')).toBe('266');
  });
});

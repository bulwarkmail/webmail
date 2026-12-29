import { act, renderHook } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { useSwipeActions, SWIPE_COMMIT_DISTANCE } from "@/hooks/use-swipe-actions";

/** Build a minimal React.TouchEvent-like object with one touch point. */
function touch(x: number, y: number, identifier = 0) {
  const point = { identifier, clientX: x, clientY: y };
  return { touches: [point], changedTouches: [point] } as unknown as React.TouchEvent;
}

function touches(points: Array<{ id: number; x: number; y: number }>, changed?: Array<{ id: number; x: number; y: number }>) {
  const toPoint = (p: { id: number; x: number; y: number }) => ({ identifier: p.id, clientX: p.x, clientY: p.y });
  return {
    touches: points.map(toPoint),
    changedTouches: (changed ?? points).map(toPoint),
  } as unknown as React.TouchEvent;
}

function drag(result: { current: ReturnType<typeof useSwipeActions> }, from: number, to: number, y = 0) {
  act(() => result.current.swipeHandlers.onTouchStart(touch(from, y)));
  act(() => result.current.swipeHandlers.onTouchMove(touch(to, y)));
  act(() => result.current.swipeHandlers.onTouchEnd(touches([], [{ id: 0, x: to, y }])));
}

describe("useSwipeActions", () => {
  it("commits the right action when dragged right past the threshold", () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() =>
      useSwipeActions({ enabled: true, hasLeft: true, hasRight: true, onCommit }),
    );
    drag(result, 0, SWIPE_COMMIT_DISTANCE + 20);
    expect(onCommit).toHaveBeenCalledWith("right");
  });

  it("commits the left action when dragged left past the threshold", () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() =>
      useSwipeActions({ enabled: true, hasLeft: true, hasRight: true, onCommit }),
    );
    drag(result, 200, 200 - (SWIPE_COMMIT_DISTANCE + 20));
    expect(onCommit).toHaveBeenCalledWith("left");
  });

  it("does not commit a short drag", () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() =>
      useSwipeActions({ enabled: true, hasLeft: true, hasRight: true, onCommit }),
    );
    drag(result, 0, 30);
    expect(onCommit).not.toHaveBeenCalled();
    expect(result.current.offsetX).toBe(0);
  });

  it("does not commit toward a side with no action", () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() =>
      useSwipeActions({ enabled: true, hasLeft: false, hasRight: true, onCommit }),
    );
    // Big drag to the LEFT, but hasLeft is false.
    drag(result, 200, 200 - (SWIPE_COMMIT_DISTANCE + 40));
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("reports a tap to consume after a committed swipe", () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() =>
      useSwipeActions({ enabled: true, hasLeft: true, hasRight: true, onCommit }),
    );
    drag(result, 0, SWIPE_COMMIT_DISTANCE + 20);
    expect(result.current.consumeTap()).toBe(true);
    // Only once.
    expect(result.current.consumeTap()).toBe(false);
  });

  it("ignores a two-finger pinch that moves the first finger past the commit distance", () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() =>
      useSwipeActions({ enabled: true, hasLeft: true, hasRight: true, onCommit }),
    );
    act(() => result.current.swipeHandlers.onTouchStart(touches([{ id: 1, x: 200, y: 100 }, { id: 2, x: 240, y: 100 }])));
    act(() => result.current.swipeHandlers.onTouchMove(touches([{ id: 1, x: 200 - (SWIPE_COMMIT_DISTANCE + 30), y: 100 }, { id: 2, x: 350, y: 100 }])));
    expect(result.current.offsetX).toBe(0);
    act(() => result.current.swipeHandlers.onTouchEnd(touches([{ id: 2, x: 350, y: 100 }], [{ id: 1, x: 70, y: 100 }])));
    act(() => result.current.swipeHandlers.onTouchEnd(touches([], [{ id: 2, x: 350, y: 100 }])));
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("cancels a started swipe when a second finger touches down and never commits when fingers lift", () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() =>
      useSwipeActions({ enabled: true, hasLeft: true, hasRight: true, onCommit }),
    );
    // Finger 1 starts alone and begins swiping.
    act(() => result.current.swipeHandlers.onTouchStart(touch(200, 100, 1)));
    act(() => result.current.swipeHandlers.onTouchMove(touch(150, 100, 1)));
    expect(result.current.offsetX).toBeLessThan(0);

    // Finger 2 lands to pinch and fingers spread apart past the commit threshold.
    act(() => result.current.swipeHandlers.onTouchStart(touches([{ id: 1, x: 150, y: 100 }, { id: 2, x: 220, y: 100 }])));
    expect(result.current.offsetX).toBe(0);
    act(() => result.current.swipeHandlers.onTouchMove(touches([{ id: 1, x: 50, y: 100 }, { id: 2, x: 320, y: 100 }])));
    expect(result.current.offsetX).toBe(0);

    // Finger 2 lifts first; finger 1 moving alone afterwards still does not swipe.
    act(() => result.current.swipeHandlers.onTouchEnd(touches([{ id: 1, x: 50, y: 100 }], [{ id: 2, x: 320, y: 100 }])));
    act(() => result.current.swipeHandlers.onTouchMove(touch(20, 100, 1)));
    act(() => result.current.swipeHandlers.onTouchEnd(touches([], [{ id: 1, x: 20, y: 100 }])));
    expect(onCommit).not.toHaveBeenCalled();

    // A fresh single-finger swipe still works afterwards.
    drag(result, 200, 200 - (SWIPE_COMMIT_DISTANCE + 20));
    expect(onCommit).toHaveBeenCalledWith("left");
  });

  it("cancels when a second touch appears only during touchmove (landed on another row)", () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() =>
      useSwipeActions({ enabled: true, hasLeft: true, hasRight: true, onCommit }),
    );
    act(() => result.current.swipeHandlers.onTouchStart(touch(200, 100, 1)));
    act(() => result.current.swipeHandlers.onTouchMove(touch(80, 100, 1)));
    expect(Math.abs(result.current.offsetX)).toBeGreaterThanOrEqual(SWIPE_COMMIT_DISTANCE);

    // Second finger landed elsewhere, so this row sees 2 touches in touchmove.
    act(() => result.current.swipeHandlers.onTouchMove(touches([{ id: 1, x: 70, y: 100 }, { id: 2, x: 300, y: 160 }])));
    expect(result.current.offsetX).toBe(0);
    act(() => result.current.swipeHandlers.onTouchEnd(touches([], [{ id: 1, x: 70, y: 100 }])));
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("tracks the starting touch by identifier and ignores a different touch", () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() =>
      useSwipeActions({ enabled: true, hasLeft: true, hasRight: true, onCommit }),
    );
    act(() => result.current.swipeHandlers.onTouchStart(touch(200, 100, 1)));
    act(() => result.current.swipeHandlers.onTouchMove(touch(200 - (SWIPE_COMMIT_DISTANCE + 20), 100, 2)));
    act(() => result.current.swipeHandlers.onTouchEnd(touches([], [{ id: 2, x: 50, y: 100 }])));
    expect(onCommit).not.toHaveBeenCalled();
    expect(result.current.offsetX).toBe(0);
  });
});

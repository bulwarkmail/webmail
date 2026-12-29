import { fireEvent, render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { useSwipeActions } from "@/hooks/use-swipe-actions";

function Row({ enabled = true }: { enabled?: boolean }) {
  const { swipeHandlers, offsetX } = useSwipeActions({
    enabled,
    hasLeft: true,
    hasRight: true,
    onCommit: vi.fn(),
  });
  return (
    <div data-testid="row" data-offset={offsetX} style={{ touchAction: "pan-y pinch-zoom" }} {...swipeHandlers}>
      row
    </div>
  );
}

const at = (x: number, y: number) => ({ touches: [{ clientX: x, clientY: y }] });

function setup(enabled = true) {
  render(<Row enabled={enabled} />);
  const row = screen.getByTestId("row");
  fireEvent.touchStart(row, at(100, 100));
  return row;
}

describe("useSwipeActions scroll lock", () => {
  it("keeps the list still while a row is being swiped, even when the finger drifts vertically", () => {
    const row = setup();
    expect(fireEvent.touchMove(row, at(130, 104))).toBe(false);
    expect(fireEvent.touchMove(row, at(170, 140))).toBe(false);
    expect(Number(row.dataset.offset)).toBeGreaterThan(0);
  });

  it("holds the list still while a clearly horizontal drag is still building up", () => {
    const row = setup();
    expect(fireEvent.touchMove(row, at(108, 101))).toBe(false);
  });

  it("lets a vertical drag scroll the list", () => {
    const row = setup();
    expect(fireEvent.touchMove(row, at(102, 108))).toBe(true);
    expect(fireEvent.touchMove(row, at(104, 140))).toBe(true);
    expect(fireEvent.touchMove(row, at(160, 150))).toBe(true);
    expect(Number(row.dataset.offset)).toBe(0);
  });

  it("hands a touch that leans sideways and then turns vertical back to the list", () => {
    const row = setup();
    expect(fireEvent.touchMove(row, at(106, 101))).toBe(false);
    expect(fireEvent.touchMove(row, at(107, 120))).toBe(true);
    expect(fireEvent.touchMove(row, at(108, 160))).toBe(true);
    expect(fireEvent.touchMove(row, at(150, 170))).toBe(true);
    expect(Number(row.dataset.offset)).toBe(0);
  });

  it("does not move the row once the browser has already started scrolling", () => {
    const row = setup();
    fireEvent.touchMove(row, { ...at(130, 110), cancelable: false });
    fireEvent.touchMove(row, at(170, 115));
    expect(Number(row.dataset.offset)).toBe(0);
  });

  it("never blocks scrolling when swiping is off", () => {
    const row = setup(false);
    expect(fireEvent.touchMove(row, at(130, 104))).toBe(true);
  });

  it("lets a two-finger pinch through without blocking native movement", () => {
    const row = setup();
    const two = { touches: [{ identifier: 0, clientX: 200, clientY: 100 }, { identifier: 1, clientX: 240, clientY: 100 }] };
    fireEvent.touchStart(row, two);
    expect(fireEvent.touchMove(row, { touches: [{ identifier: 0, clientX: 50, clientY: 100 }, { identifier: 1, clientX: 350, clientY: 100 }] })).toBe(true);
    expect(Number(row.dataset.offset)).toBe(0);
  });

  it("shares one window listener between all rows and drops it with the last one", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const touchMoves = (spy: typeof add) => spy.mock.calls.filter(([type]) => type === "touchmove");
    try {
      const rows = [render(<Row />), render(<Row />), render(<Row />), render(<Row enabled={false} />)];
      expect(touchMoves(add)).toHaveLength(1);
      rows[0].unmount();
      rows[3].unmount();
      rows[1].unmount();
      expect(touchMoves(remove)).toHaveLength(0);
      rows[2].unmount();
      expect(touchMoves(remove)).toHaveLength(1);
      expect(touchMoves(remove)[0][1]).toBe(touchMoves(add)[0][1]);
      render(<Row />);
      expect(touchMoves(add)).toHaveLength(2);
    } finally {
      add.mockRestore();
      remove.mockRestore();
    }
  });
});

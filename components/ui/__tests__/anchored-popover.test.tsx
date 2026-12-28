import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { createRef } from "react";
import { AnchoredPopover, captureVisibleAnchorRect, pointAnchorRect, type PopoverAnchorRect } from "../anchored-popover";

const ANCHOR: PopoverAnchorRect = {
  top: 120,
  bottom: 152,
  left: 400,
  right: 480,
  width: 80,
  height: 32,
};

describe("AnchoredPopover", () => {
  beforeEach(() => {
    Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
  });

  it("renders a portalled dialog with caret and closes on outside press", () => {
    const onClose = vi.fn();
    render(
      <div>
        <button type="button">Outside</button>
        <AnchoredPopover anchorRect={ANCHOR} onClose={onClose} label="Test popover" testId="test-popover" caretTestId="test-caret">
          <span>Popover body</span>
        </AnchoredPopover>
      </div>,
    );

    const dialog = screen.getByTestId("test-popover");
    expect(dialog).toHaveAttribute("role", "dialog");
    expect(dialog).toHaveAttribute("aria-label", "Test popover");
    expect(screen.getByTestId("test-caret")).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByText("Popover body"));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.mouseDown(screen.getByText("Outside"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on a second click on its button, which doesn't open it again", () => {
    const onClose = vi.fn();
    const onOpen = vi.fn();
    const anchorRef = createRef<HTMLButtonElement>();
    render(
      <div>
        <button ref={anchorRef} type="button" onClick={onOpen}>Trigger</button>
        <AnchoredPopover anchorRect={ANCHOR} anchorRef={anchorRef} onClose={onClose} label="Test popover">
          <span>Popover body</span>
        </AnchoredPopover>
      </div>,
    );

    fireEvent.mouseDown(screen.getByText("Trigger"));
    fireEvent.click(screen.getByText("Trigger"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("closes on Escape, refocuses anchorRef, and stops Escape from bubbling to parent listeners", () => {
    const onClose = vi.fn();
    const parentKeyDown = vi.fn();
    const anchorRef = createRef<HTMLButtonElement>();

    render(
      <div onKeyDown={parentKeyDown}>
        <button ref={anchorRef} type="button">Trigger</button>
        <AnchoredPopover anchorRect={ANCHOR} anchorRef={anchorRef} onClose={onClose} label="Test popover" testId="test-popover">
          <input aria-label="Field" autoFocus />
        </AnchoredPopover>
      </div>,
    );

    const input = screen.getByLabelText("Field");
    input.focus();
    fireEvent.keyDown(input, { key: "Escape" });

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(parentKeyDown).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(anchorRef.current);
  });

  it("flips above the anchor when there is not enough room below", () => {
    const nearBottom: PopoverAnchorRect = {
      top: 740,
      bottom: 772,
      left: 400,
      right: 480,
      width: 80,
      height: 32,
    };
    render(
      <AnchoredPopover anchorRect={nearBottom} onClose={vi.fn()} label="Bottom popover" testId="bottom-popover">
        <span>Content</span>
      </AnchoredPopover>,
    );

    const dialog = screen.getByTestId("bottom-popover");
    expect(dialog.style.bottom).not.toBe("");
    expect(dialog.style.top).toBe("");
  });

  it("helpers return null for hidden or zero coordinates", () => {
    const el = document.createElement("button");
    expect(captureVisibleAnchorRect(el)).toBeNull();
    expect(pointAnchorRect(0, 0)).toBeNull();
    expect(pointAnchorRect(100, 200)).toEqual({
      top: 200,
      bottom: 204,
      left: 100,
      right: 104,
      width: 4,
      height: 4,
    });
  });
});

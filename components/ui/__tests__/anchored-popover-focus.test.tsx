import { createRef } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnchoredPopover } from '../anchored-popover';

// The link bubble was hidden with `visibility` until it had its place. Its fields inherit
// that and animate it (`transition-all`), so they were still hidden when they were given
// the focus, and a browser ignores that: typing went on into the message, and Escape
// closed the message. jsdom has no transitions, so this looks at how it is hidden.

afterEach(() => cleanup());

describe('AnchoredPopover', () => {
  it('starts in the field it is given, visible by then, without waiting for a frame', () => {
    const frame = vi.spyOn(window, 'requestAnimationFrame');
    const field = createRef<HTMLInputElement>();
    const seen: string[] = [];
    render(
      <AnchoredPopover
        anchorRect={{ top: 10, bottom: 20, left: 10, right: 20, width: 10, height: 10 }}
        onClose={() => {}}
        initialFocus={field}
        label="Insert link"
      >
        <input ref={field} onFocus={(e) => seen.push(e.currentTarget.closest('[role="dialog"]')!.getAttribute('style') ?? '')} />
      </AnchoredPopover>,
    );
    expect(document.activeElement).toBe(field.current);
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toMatch(/visibility|opacity/);
    expect(frame).not.toHaveBeenCalled();
  });

  it('is not hidden with visibility while it looks for its place', () => {
    // It measures its own height before it is placed: how it is hidden then is what counts.
    const unplaced: string[] = [];
    const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!;
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.getAttribute('role') === 'dialog') unplaced.push(this.getAttribute('style') ?? '');
        return 100;
      },
    });
    try {
      render(
        <AnchoredPopover anchorRect={{ top: 10, bottom: 20, left: 10, right: 20, width: 10, height: 10 }} onClose={() => {}} label="Info">
          <input />
        </AnchoredPopover>,
      );
    } finally {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height);
    }
    expect(unplaced[0]).toContain('opacity: 0');
    expect(unplaced[0]).not.toContain('visibility');
  });

  it('leaves the focus alone when no field is named', () => {
    render(
      <AnchoredPopover anchorRect={{ top: 10, bottom: 20, left: 10, right: 20, width: 10, height: 10 }} onClose={() => {}} label="Info">
        <button>Close</button>
      </AnchoredPopover>,
    );
    expect(document.activeElement).not.toBe(screen.getByText('Close'));
  });
});

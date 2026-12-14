import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import React, { useRef, useState } from 'react';
import { anchoredStyle, useAnchoredPosition, type AnchorPlacement } from '../use-anchored-position';

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
});
afterEach(() => {
  document.documentElement.dir = '';
});

describe('anchoredStyle', () => {
  it('opens beside the button, bottoms level, 8px away', () => {
    expect(anchoredStyle(rect(10, 700, 40, 40), 'beside', false)).toEqual({ position: 'fixed', left: 58, bottom: 60 });
    expect(anchoredStyle(rect(950, 700, 40, 40), 'beside', true)).toEqual({ position: 'fixed', right: 58, bottom: 60 });
  });

  it('keeps a popover beside the button 8px above the bottom edge', () => {
    expect(anchoredStyle(rect(10, 765, 40, 40), 'beside', false).bottom).toBe(8);
  });

  it('opens below the button, lined up with its start edge', () => {
    expect(anchoredStyle(rect(100, 50, 200, 30), 'below-start', false)).toEqual({ position: 'fixed', left: 100, top: 84 });
    expect(anchoredStyle(rect(100, 50, 200, 30), 'below-start', true)).toEqual({ position: 'fixed', right: 700, top: 84 });
  });

  it('opens below the button, lined up with its end edge and kept inside the window', () => {
    expect(anchoredStyle(rect(900, 10, 60, 30), 'below-end', false)).toEqual({ position: 'fixed', right: 40, top: 44 });
    expect(anchoredStyle(rect(960, 10, 60, 30), 'below-end', false).right).toBe(8);
    expect(anchoredStyle(rect(2, 10, 60, 30), 'below-end', true)).toEqual({ position: 'fixed', left: 8, top: 44 });
  });
});

describe('useAnchoredPosition', () => {
  function Popover({ placement }: { placement: AnchorPlacement }) {
    const [open, setOpen] = useState(false);
    const button = useRef<HTMLButtonElement>(null);
    const { style, update } = useAnchoredPosition(open, button, placement);
    return (
      <>
        <button ref={button} type="button" onClick={() => setOpen(true)}>open</button>
        <button type="button" onClick={update}>again</button>
        {open && <div data-testid="popover" style={style} />}
      </>
    );
  }

  it('is placed from the button on the render it opens on, in the document direction', () => {
    document.documentElement.dir = 'rtl';
    render(<Popover placement="below-start" />);
    const button = screen.getByText('open');
    button.getBoundingClientRect = () => rect(100, 50, 200, 30);
    act(() => { fireEvent.click(button); });
    const style = screen.getByTestId('popover').style;
    expect(style.position).toBe('fixed');
    expect(style.right).toBe('700px');
    expect(style.top).toBe('84px');
  });

  it('places it again on update', () => {
    render(<Popover placement="below-start" />);
    const button = screen.getByText('open');
    button.getBoundingClientRect = () => rect(100, 50, 200, 30);
    act(() => { fireEvent.click(button); });
    button.getBoundingClientRect = () => rect(120, 50, 200, 30);
    act(() => { fireEvent.click(screen.getByText('again')); });
    expect(screen.getByTestId('popover').style.left).toBe('120px');
  });
});

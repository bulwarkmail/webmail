import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { useRef, useState } from 'react';
import { useEscapeKey, useOutsidePress, type OutsidePressOptions } from '../use-dismiss';

function Popover({ onOutside, enabled = true, options }: { onOutside: (e: MouseEvent) => void; enabled?: boolean; options?: OutsidePressOptions }) {
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useOutsidePress(enabled, [button, panel], onOutside, options);
  return (
    <>
      <button ref={button} type="button">trigger</button>
      <div ref={panel} data-testid="panel">
        <span>inside</span>
      </div>
      <p>elsewhere</p>
    </>
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe('useOutsidePress', () => {
  it('calls the handler for a press outside every element and not for one inside', () => {
    const onOutside = vi.fn();
    render(<Popover onOutside={onOutside} />);
    fireEvent.mouseDown(screen.getByText('inside'));
    fireEvent.mouseDown(screen.getByText('trigger'));
    expect(onOutside).not.toHaveBeenCalled();
    fireEvent.mouseDown(screen.getByText('elsewhere'));
    expect(onOutside).toHaveBeenCalledTimes(1);
  });

  it('ignores presses while none of its elements is drawn', () => {
    const onOutside = vi.fn();
    function Closed() {
      const ref = useRef<HTMLDivElement>(null);
      useOutsidePress(true, [ref], onOutside);
      return null;
    }
    render(<Closed />);
    fireEvent.mouseDown(document.body);
    expect(onOutside).not.toHaveBeenCalled();
  });

  it('listens to nothing while disabled', () => {

    const onOutside = vi.fn();
    render(<Popover onOutside={onOutside} enabled={false} />);
    fireEvent.mouseDown(screen.getByText('elsewhere'));
    expect(onOutside).not.toHaveBeenCalled();
  });

  it('stops listening when unmounted', () => {
    const onOutside = vi.fn();
    const { unmount } = render(<Popover onOutside={onOutside} />);
    unmount();
    fireEvent.mouseDown(document.body);
    expect(onOutside).not.toHaveBeenCalled();
  });

  it('answers the press it was told to: pointerdown, not mousedown', () => {
    const onOutside = vi.fn();
    render(<Popover onOutside={onOutside} options={{ event: 'pointerdown' }} />);
    fireEvent.mouseDown(screen.getByText('elsewhere'));
    expect(onOutside).not.toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByText('elsewhere'));
    expect(onOutside).toHaveBeenCalledTimes(1);
  });

  it('in the capture phase still hears a press whose handler stops it', () => {
    const stopper = document.createElement('div');
    stopper.addEventListener('mousedown', (e) => e.stopPropagation());
    document.body.appendChild(stopper);
    const bubbling = vi.fn();
    const capturing = vi.fn();
    render(
      <>
        <Popover onOutside={bubbling} />
        <Popover onOutside={capturing} options={{ capture: true }} />
      </>,
    );
    fireEvent.mouseDown(stopper);
    expect(bubbling).not.toHaveBeenCalled();
    expect(capturing).toHaveBeenCalledTimes(1);
    stopper.remove();
  });

  it('deferred, ignores a press in the same tick as the open', () => {
    vi.useFakeTimers();
    const onOutside = vi.fn();
    render(<Popover onOutside={onOutside} options={{ defer: true }} />);
    fireEvent.mouseDown(screen.getByText('elsewhere'));
    expect(onOutside).not.toHaveBeenCalled();
    act(() => { vi.runAllTimers(); });
    fireEvent.mouseDown(screen.getByText('elsewhere'));
    expect(onOutside).toHaveBeenCalledTimes(1);
  });

  it('deferred and unmounted before the tick, never listens', () => {
    vi.useFakeTimers();
    const onOutside = vi.fn();
    const { unmount } = render(<Popover onOutside={onOutside} options={{ defer: true }} />);
    unmount();
    act(() => { vi.runAllTimers(); });
    fireEvent.mouseDown(document.body);
    expect(onOutside).not.toHaveBeenCalled();
  });

  it('calls the handler of the latest render without listening again', () => {
    const first = vi.fn();
    const second = vi.fn();
    const add = vi.spyOn(document, 'addEventListener');
    const { rerender } = render(<Popover onOutside={first} />);
    const calls = add.mock.calls.filter(([type]) => type === 'mousedown').length;
    rerender(<Popover onOutside={second} />);
    expect(add.mock.calls.filter(([type]) => type === 'mousedown').length).toBe(calls);
    fireEvent.mouseDown(screen.getByText('elsewhere'));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    add.mockRestore();
  });

  it('listens on the document the element is drawn in', () => {
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const frameDoc = frame.contentDocument!;
    const onOutside = vi.fn();
    function InFrame() {
      const ref = useRef<HTMLDivElement>(null);
      useOutsidePress(true, [ref], onOutside);
      return <div ref={ref}>framed</div>;
    }
    const host = frameDoc.createElement('div');
    frameDoc.body.appendChild(host);
    render(<InFrame />, { container: host });
    fireEvent.mouseDown(document.body);
    expect(onOutside).not.toHaveBeenCalled();
    fireEvent.mouseDown(frameDoc.body);
    expect(onOutside).toHaveBeenCalledTimes(1);
    frame.remove();
  });
});

describe('useEscapeKey', () => {
  function Closable({ onEscape }: { onEscape: (e: KeyboardEvent) => void }) {
    const [open, setOpen] = useState(true);
    useEscapeKey(open, (e) => { onEscape(e); setOpen(false); });
    return <p>{open ? 'open' : 'closed'}</p>;
  }

  it('answers Escape anywhere, once, and nothing else', () => {
    const onEscape = vi.fn();
    render(<Closable onEscape={onEscape} />);
    fireEvent.keyDown(document.body, { key: 'Enter' });
    expect(onEscape).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(screen.getByText('closed')).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onEscape).toHaveBeenCalledTimes(1);
  });

  it('stops listening when unmounted', () => {
    const onEscape = vi.fn();
    const { unmount } = render(<Closable onEscape={onEscape} />);
    unmount();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onEscape).not.toHaveBeenCalled();
  });
});

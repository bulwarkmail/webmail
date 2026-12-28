import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onFrameFocus } from '../frame-focus';

describe('the focus going into a frame', () => {
  let frame: HTMLIFrameElement;
  let stop: () => void;
  const entered = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    entered.mockClear();
    document.body.innerHTML = '<input><iframe tabindex="0"></iframe>';
    frame = document.querySelector('iframe')!;
    stop = onFrameFocus(entered);
  });
  afterEach(() => {
    stop();
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  it('is noticed once where no event says so, as in Firefox', () => {
    frame.focus();
    vi.advanceTimersByTime(1000);
    expect(entered.mock.calls).toEqual([[frame]]);
    document.querySelector('input')!.focus();
    vi.advanceTimersByTime(1000);
    frame.focus();
    vi.advanceTimersByTime(1000);
    expect(entered).toHaveBeenCalledTimes(2);
  });

  it('is noticed at once by the window\'s blur, and not when the window itself loses it', () => {
    window.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(1);
    expect(entered).not.toHaveBeenCalled();
    frame.focus();
    window.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(1);
    expect(entered).toHaveBeenCalledWith(frame);
  });

  it('is no longer looked for after the end', () => {
    stop();
    frame.focus();
    vi.advanceTimersByTime(1000);
    expect(entered).not.toHaveBeenCalled();
  });
});

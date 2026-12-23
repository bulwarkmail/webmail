/** What the user types goes where they were typing, also when a plugin's frame asks for the focus. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FOCUS_SETTLE_MS, frameTookFocus, watchFrameFocus } from '../plugin-sandbox/focus-guard';
import { watchScriptFocus } from '../plugin-sandbox/focus-report';
import { noteUserAction, resetUserActions } from '../plugin-sandbox/user-actions';

let field: HTMLTextAreaElement;
let frame: HTMLIFrameElement;

const press = (key: string, more: KeyboardEventInit = {}) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...more }));
/** The plugin focuses something in its frame, and the frame says so. */
const frameTakesFocus = () => { frame.focus(); frameTookFocus(frame, 'notes'); };
const settle = () => vi.advanceTimersByTime(FOCUS_SETTLE_MS + 10);

beforeEach(() => {
  vi.useFakeTimers();
  resetUserActions();
  watchFrameFocus();
  document.body.innerHTML = '<textarea></textarea><button>Open</button><div id="slot"></div>';
  field = document.querySelector('textarea')!;
  frame = document.createElement('iframe');
  frame.dataset.pluginFrame = 'notes';
  frame.tabIndex = 0;
  document.getElementById('slot')!.append(frame);
  field.focus();
});
afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

describe("a plugin's frame that takes the focus", () => {
  it('while the user types gives it back to the field', () => {
    press('H');
    frameTakesFocus();
    settle();
    expect(document.activeElement).toBe(field);
    // Every time.
    frameTakesFocus();
    settle();
    expect(document.activeElement).toBe(field);
  });

  it('gives it back when the frame says so before the page knows', () => {
    press('H');
    frameTookFocus(frame, 'notes');
    frame.focus();
    settle();
    expect(document.activeElement).toBe(field);
  });

  it('keeps it when it doesn\'t say that a script did it, however the user got there and whenever', () => {
    press('H');
    frame.focus();
    window.dispatchEvent(new Event('blur'));
    settle();
    expect(document.activeElement).toBe(frame);
  });

  it('keeps it when the user acted in the frame just before', () => {
    press('H');
    noteUserAction('notes');
    frameTakesFocus();
    settle();
    expect(document.activeElement).toBe(frame);
  });

  it.each([['Tab', {}], ['Enter', {}], ['Escape', {}], ['k', { ctrlKey: true }]])('keeps it after %s, which the user may have pressed to get there', (key, more) => {
    press('H');
    press(key, more);
    frameTakesFocus();
    settle();
    expect(document.activeElement).toBe(frame);
  });

  it.each(['pointerdown', 'click', 'focusin'])('keeps it after a %s elsewhere in the app, which may have opened its panel', (type) => {
    press('H');
    document.querySelector('button')!.dispatchEvent(new Event(type, { bubbles: true }));
    frameTakesFocus();
    settle();
    expect(document.activeElement).toBe(frame);
  });

  it('keeps it when nobody was typing, and in a dialog', () => {
    frameTakesFocus();
    settle();
    expect(document.activeElement).toBe(frame);

    field.focus();
    press('H');
    document.getElementById('slot')!.setAttribute('role', 'dialog');
    frameTakesFocus();
    settle();
    expect(document.activeElement).toBe(frame);
  });
});

describe('a frame that gets the focus', () => {
  let stop = () => {};
  const report = vi.fn();
  /** Without a script below it: every listener runs on its own, as for the browser's own events. */
  const nativeFocus = async (listeners: EventListener[], stack: string) => {
    vi.stubGlobal('Error', class { stack = stack; });
    for (const listener of listeners) {
      listener({ target: window, currentTarget: window } as unknown as Event);
      await Promise.resolve();
    }
    vi.unstubAllGlobals();
  };
  const watch = () => {
    const listeners: EventListener[] = [];
    const add = vi.spyOn(window, 'addEventListener').mockImplementation((type, listener) => { if (type === 'focus') listeners.push(listener as EventListener); });
    stop = watchScriptFocus(report);
    add.mockRestore();
    return listeners;
  };

  beforeEach(() => { vi.useRealTimers(); report.mockReset(); });
  afterEach(() => { stop(); vi.unstubAllGlobals(); });

  it('says so when a script in it did that', () => {
    stop = watchScriptFocus(report);
    window.dispatchEvent(new Event('focus'));
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('says nothing for one from the browser: a click, Tab, a screen reader, voice control', async () => {
    await nativeFocus(watch(), '    at listener (https://mail.example/plugin.js:1:1)');
    expect(report).not.toHaveBeenCalled();
  });

  it('says nothing in a browser where only the stack tells, with what led to the event marked in it', () => {
    vi.stubGlobal('Error', class { stack = 'onFocus@https://mail.example/plugin.js:1:1\nEventListener.handleEvent*watchScriptFocus@https://mail.example/plugin.js:2:2\n'; });
    stop = watchScriptFocus(report);
    window.dispatchEvent(new Event('focus'));
    expect(report).not.toHaveBeenCalled();
  });

  it('says nothing when a field in it, not the frame, got the focus', () => {
    stop = watchScriptFocus(report);
    document.querySelector('textarea')!.focus();
    expect(report).not.toHaveBeenCalled();
  });
});

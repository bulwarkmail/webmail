/** What the user types goes where they were typing, also when a plugin's frame asks for the focus. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FOCUS_CLAIM_MS, watchFrameFocus } from '../plugin-sandbox/focus-guard';
import { noteUserAction, resetUserActions } from '../plugin-sandbox/user-actions';

let field: HTMLTextAreaElement;
let frame: HTMLIFrameElement;

const press = (key: string, more: KeyboardEventInit = {}) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...more }));
/** The plugin focuses something in its frame. */
const frameTakesFocus = () => { frame.focus(); window.dispatchEvent(new Event('blur')); };
const settle = () => vi.advanceTimersByTime(FOCUS_CLAIM_MS + 10);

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

  it('keeps it when the user clicked in the frame, whose word comes just after', () => {
    press('H');
    frameTakesFocus();
    vi.advanceTimersByTime(20);
    noteUserAction('notes');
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

  it('keeps it when the user clicked something in the app that opens its panel', () => {
    press('H');
    document.querySelector('button')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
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

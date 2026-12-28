import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PRO_TAB_DRAG_MIME } from '../pro-shell-drop';
import { watchTabDrags } from '../pro-tab-drag';

let stop: () => void;
beforeEach(() => {
  document.body.innerHTML = '<div data-tab-strips=""></div><div data-tab-bodies=""><p id="pane"></p></div><input id="search">';
  stop = watchTabDrags();
});
afterEach(() => stop());

function drag(type: 'dragover' | 'drop', on: string, types: string[]) {
  const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer: { types, dropEffect: 'copy' } });
  const heard = vi.fn();
  const target = document.querySelector(on)!;
  target.addEventListener(type, heard, { once: true });
  target.dispatchEvent(event);
  return { taken: event.defaultPrevented, effect: event.dataTransfer.dropEffect, heard: heard.mock.calls.length > 0 };
}

// A tab carries its address as text: a field would paste it, and the browser would leave the app for it.
it('keeps a dragged tab out of everything but the strips and the panes', () => {
  const types = [PRO_TAB_DRAG_MIME, 'text/uri-list', 'text/plain'];
  for (const type of ['dragover', 'drop'] as const) {
    expect(drag(type, '#search', types)).toEqual({ taken: true, effect: 'none', heard: false });
    expect(drag(type, '#pane', types).heard).toBe(true);
    expect(drag(type, '#search', ['text/plain'])).toEqual({ taken: false, effect: 'copy', heard: true });
  }
});

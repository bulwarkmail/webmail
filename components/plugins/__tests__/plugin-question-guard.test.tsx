import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

// Questions about a plugin whose yes lasts open by themselves: what the user
// was typing or pressing for the page must not answer them.

vi.mock('../plugin-iframe-slot', () => ({ PluginIframeSlot: () => null }));

import { PluginDialogHost } from '../plugin-dialog-host';
import { PluginConsentDialog } from '../plugin-consent-dialog';
import { awaitDialog, awaitHostQuestion, head, resetDialogLimits, resolveHead } from '@/lib/plugin-sandbox/host-dialog';
import { requestConsent } from '@/lib/plugin-sandbox/consent';

const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

/** A pointer's press: down now, up and the click when called. */
function pointer(target: Element) {
  fireEvent.pointerDown(target);
  fireEvent.mouseDown(target);
  return () => fireEvent.click(target, { detail: 1 });
}

/** A press and release as a browser makes them: the key, then the click it causes unless that was prevented. */
function press(key: string, target: Element) {
  if (fireEvent.keyDown(target, { key }) && target instanceof HTMLButtonElement) fireEvent.click(target);
}

function ask() {
  const answers: boolean[] = [];
  act(() => {
    void awaitHostQuestion({ pluginId: 'forwarder', kind: 'confirm', title: 'Forward?', message: '', confirmLabel: 'Allow', cancelLabel: 'Cancel' })
      .then((yes) => answers.push(yes));
  });
  return answers;
}

const button = (name: string) => screen.getByRole('button', { name });

beforeEach(() => {
  vi.useFakeTimers();
  while (head()) resolveHead(null);
  resetDialogLimits();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (document as { elementFromPoint?: unknown }).elementFromPoint;
});

describe("the host's own question about a plugin", () => {
  it('starts on Cancel and takes no Enter from the page', async () => {
    render(<PluginDialogHost />);
    const answers = ask();
    await wait(1000);
    expect(document.activeElement).toBe(button('Cancel'));
    fireEvent.keyDown(document.body, { key: 'Enter' });
    await wait(0);
    expect(answers).toEqual([]);
  });

  it('counts no press and no key in its first half second', async () => {
    render(<PluginDialogHost />);
    const answers = ask();
    await wait(200);
    fireEvent.click(button('Allow'));
    press(' ', button('Cancel'));
    press('Enter', button('Cancel'));
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await wait(0);
    expect(answers).toEqual([]);
    await wait(500);
    pointer(button('Allow'))();
    await wait(0);
    expect(answers).toEqual([true]);
  });

  it('counts a press only when it began after the wait too', async () => {
    render(<PluginDialogHost />);
    const answers = ask();
    await wait(200);
    const release = pointer(button('Allow'));
    fireEvent.keyDown(button('Cancel'), { key: ' ' });
    await wait(800);
    release();
    // The key that went down early comes up: nothing is pressed by it.
    expect(fireEvent.keyUp(button('Cancel'), { key: ' ' })).toBe(false);
    await wait(0);
    expect(answers).toEqual([]);
  });

  it('waits from the moment it can be seen', async () => {
    const cover = document.body.appendChild(document.createElement('div'));
    let covered = true;
    document.elementFromPoint = () => (covered ? cover : document.querySelector('[data-plugin-dialog]'));
    render(<PluginDialogHost />);
    const answers = ask();
    await wait(2000);
    // Behind the other dialog: no focus, and that dialog keeps its keys.
    expect(document.activeElement).toBe(document.body);
    expect(fireEvent.keyDown(cover, { key: 'Escape' })).toBe(true);
    expect(fireEvent.keyDown(cover, { key: 'Enter' })).toBe(true);
    await wait(0);
    expect(answers).toEqual([]);
    covered = false;
    await wait(200);
    expect(document.activeElement).toBe(button('Cancel'));
    fireEvent.click(button('Allow'));
    await wait(0);
    expect(answers).toEqual([]);
    // Covered again after the wait: it starts over.
    await wait(600);
    covered = true;
    await wait(200);
    covered = false;
    await wait(200);
    fireEvent.click(button('Allow'));
    await wait(0);
    expect(answers).toEqual([]);
    await wait(500);
    fireEvent.click(button('Allow'));
    await wait(0);
    expect(answers).toEqual([true]);
    cover.remove();
  });

  it('takes no key that is held down', async () => {
    render(<PluginDialogHost />);
    ask();
    await wait(1000);
    expect(fireEvent.keyDown(button('Cancel'), { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(button('Cancel'), { key: 'Enter' })).toBe(true);
  });

  it('stays in the page in the desktop app, where the page can hold its keys', async () => {
    const show = vi.fn(async () => null);
    window.bulwarkDesktop = { version: 1, platform: 'win32', dialogs: { show, cancel: vi.fn() } } as unknown as typeof window.bulwarkDesktop;
    try {
      render(<PluginDialogHost />);
      ask();
      await wait(0);
      expect(show).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog')).toBeTruthy();
    } finally {
      delete window.bulwarkDesktop;
    }
  });

  it("leaves a plugin's own confirm as it was", async () => {
    render(<PluginDialogHost />);
    let answer: boolean | undefined;
    act(() => { void awaitDialog({ pluginId: 'notes', kind: 'confirm', title: 'Delete?', message: '' }).then((yes) => { answer = yes; }); });
    fireEvent.keyDown(document.body, { key: 'Enter' });
    await wait(0);
    expect(answer).toBe(true);
  });
});

describe('the permission question', () => {
  it('starts on Deny, and each question in turn waits before it counts', async () => {
    render(<PluginConsentDialog />);
    const answers: (boolean | null)[] = [];
    act(() => {
      for (const id of ['one', 'two']) void requestConsent(id, id, ['email:read']).then((yes) => answers.push(yes));
    });
    const [deny, allow] = screen.getAllByRole('button').slice(-2);
    expect(document.activeElement).toBe(deny);
    fireEvent.click(allow);
    await wait(600);
    expect(answers).toEqual([]);
    fireEvent.click(allow);
    await wait(100);
    expect(answers).toEqual([true]);
    // The second of a double click.
    const next = screen.getAllByRole('button').slice(-2);
    fireEvent.click(next[1]);
    await wait(0);
    expect(answers).toEqual([true]);
    expect(document.activeElement).toBe(next[0]);
  });
});

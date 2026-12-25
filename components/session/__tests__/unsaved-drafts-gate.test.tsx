import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerComposeFlush, resetComposeFlushRegistry } from '@/lib/compose-flush-registry';
import { POPOUT_CHANNEL } from '@/lib/popout/channel';
import { passSignOutGates } from '@/lib/sign-out-cleanup';
import { UnsavedDraftsGate } from '../unsaved-drafts-gate';

// Signing out closes every composer, the ones on hidden Pro tabs too.

beforeEach(() => resetComposeFlushRegistry());
afterEach(() => cleanup());

const signOut = () => {
  let passed: boolean | undefined;
  const done = passSignOutGates('login').then((ok) => { passed = ok; });
  return { passed: () => passed, done };
};

describe('signing out with composers open', () => {
  it('saves every one of them first', async () => {
    render(<UnsavedDraftsGate />);
    const first = vi.fn(async () => {});
    const second = vi.fn(async () => {});
    registerComposeFlush(first);
    registerComposeFlush(second);
    await act(async () => { expect(await passSignOutGates('login')).toBe(true); });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('waits for the message another window has open', async () => {
    render(<UnsavedDraftsGate />);
    const other = new BroadcastChannel(POPOUT_CHANNEL);
    let finish = () => {};
    other.onmessage = ({ data }) => {
      if (data.type !== 'save-drafts') return;
      other.postMessage({ type: 'drafts-saving', requestId: data.requestId, windowId: 'w2' });
      finish = () => other.postMessage({ type: 'drafts-saved', requestId: data.requestId, windowId: 'w2', ok: true });
    };
    const out = signOut();
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    expect(out.passed()).toBeUndefined();
    await act(async () => { finish(); await out.done; });
    expect(out.passed()).toBe(true);
    other.close();
  });

  it('saves its own when another window signs out, and says how that went', async () => {
    render(<UnsavedDraftsGate />);
    const save = vi.fn(async () => {});
    registerComposeFlush(save);
    const other = new BroadcastChannel(POPOUT_CHANNEL);
    const answers: Array<{ type: string; ok?: boolean }> = [];
    other.onmessage = ({ data }) => answers.push(data);
    other.postMessage({ type: 'save-drafts', requestId: 'r1', timeoutMs: 1000 });
    await vi.waitFor(() => expect(answers.map(({ type, ok }) => [type, ok])).toEqual([['drafts-saving', undefined], ['drafts-saved', true]]));
    expect(save).toHaveBeenCalledTimes(1);
    other.close();
  });

  it.each([['cancel', false], ['confirm', true]] as const)('asks when one could not be saved, and %s decides', async (answer, expected) => {
    render(<UnsavedDraftsGate />);
    registerComposeFlush(async () => { throw new Error('The draft was not saved'); });
    const out = signOut();
    const dialog = await screen.findByRole('alertdialog');
    expect(out.passed()).toBeUndefined();
    const buttons = Array.from(dialog.querySelectorAll('button'));
    const button = buttons.find((b) => (answer === 'confirm') === /confirm/.test(b.textContent ?? '') && /confirm|cancel/.test(b.textContent ?? ''))!;
    await act(async () => { fireEvent.click(button); await out.done; });
    expect(out.passed()).toBe(expected);
  });
});

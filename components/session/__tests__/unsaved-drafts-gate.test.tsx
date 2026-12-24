import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerComposeFlush, resetComposeFlushRegistry } from '@/lib/compose-flush-registry';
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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

// The host of plugin dialogs with the frame stubbed: the keyboard in its
// dialogs, Escape, and a question asked over a dialog.

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key, useLocale: () => 'en' }));
vi.mock('../plugin-iframe-slot', () => ({ PluginIframeSlot: () => <div data-testid="custom-frame" /> }));

import { PluginDialogHost } from '../plugin-dialog-host';
import { awaitCustomDialog, awaitDialog, awaitPrompt, head, resetDialogLimits, resolveHead } from '@/lib/plugin-sandbox/host-dialog';

beforeEach(() => {
  while (head()) resolveHead(null);
  resetDialogLimits();
});

// A plugin's dialog is a real modal for the keyboard: the focus moves in to
// the safe choice, Tab can't leave it, and the focus comes back to where it
// was once the dialog is answered.
describe('plugin dialog focus', () => {
  let opener: HTMLButtonElement;
  beforeEach(() => {
    opener = document.createElement('button');
    opener.textContent = 'opener';
    document.body.appendChild(opener);
    opener.focus();
  });
  afterEach(() => opener.remove());

  it('starts on Cancel for a destructive confirm, keeps Tab inside, and returns the focus', async () => {
    render(<PluginDialogHost />);
    let answer: Promise<boolean>;
    act(() => { answer = awaitDialog({ pluginId: 'p', kind: 'confirm', title: 'Delete it?', message: '', danger: true }); });

    const cancel = screen.getByRole('button', { name: 'cancel' });
    expect(cancel).toHaveFocus();
    const dialog = screen.getByRole('dialog', { name: 'Delete it?' });
    fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);

    await act(async () => { fireEvent.click(cancel); });
    await expect(answer!).resolves.toBe(false);
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('leaves Enter to the focused button, so Cancel on a destructive confirm never answers yes', async () => {
    render(<PluginDialogHost />);
    let answer: Promise<boolean>;
    act(() => { answer = awaitDialog({ pluginId: 'p', kind: 'confirm', title: 'Delete it?', message: 'Sure?', danger: true }); });
    const cancel = screen.getByRole('button', { name: 'cancel' });
    expect(cancel).toHaveFocus();

    // Not prevented: the browser turns Enter on a button into a click on it.
    let notPrevented = false;
    await act(async () => { notPrevented = fireEvent.keyDown(cancel, { key: 'Enter' }); });
    expect(notPrevented).toBe(true);
    expect(head()).not.toBeNull();

    await act(async () => { fireEvent.click(cancel); });
    await expect(answer!).resolves.toBe(false);
  });

  it('does not take Enter from the message of a destructive confirm as a yes', async () => {
    render(<PluginDialogHost />);
    act(() => { void awaitDialog({ pluginId: 'p', kind: 'confirm', title: 'Delete it?', message: 'Sure?', danger: true }); });
    await act(async () => { fireEvent.keyDown(screen.getByText('Sure?'), { key: 'Enter' }); });
    expect(head()).not.toBeNull();
  });

  it('still accepts a harmless confirm on Enter from its message', async () => {
    render(<PluginDialogHost />);
    let answer: Promise<boolean>;
    act(() => { answer = awaitDialog({ pluginId: 'p', kind: 'confirm', title: 'Send?', message: 'Sure?' }); });
    await act(async () => { fireEvent.keyDown(screen.getByText('Sure?'), { key: 'Enter' }); });
    await expect(answer!).resolves.toBe(true);
  });

  it('starts in the first field of a prompt and marks required fields', async () => {
    render(<PluginDialogHost />);
    let answer: Promise<Record<string, string> | null>;
    act(() => {
      answer = awaitPrompt({ pluginId: 'p', kind: 'prompt', title: 'Name', message: '', fields: [{ name: 'n', label: 'Name', required: true }] });
    });
    const input = screen.getByRole('textbox', { name: 'Name' });
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute('aria-required', 'true');
    act(() => { fireEvent.keyDown(document, { key: 'Escape' }); });
    await expect(answer!).resolves.toBeNull();
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('lets the keyboard reach a confirm message to scroll it, starting on the button', () => {
    render(<PluginDialogHost />);
    act(() => { void awaitDialog({ pluginId: 'p', kind: 'confirm', title: 'Send?', message: 'A long list of recipients' }); });

    expect(screen.getByRole('button', { name: 'confirm' })).toHaveFocus();
    expect(screen.getByText('A long list of recipients').parentElement).toHaveAttribute('tabindex', '0');
  });

  it('lets the keyboard reach a prompt message to scroll it, starting in the field', () => {
    render(<PluginDialogHost />);
    act(() => {
      void awaitPrompt({ pluginId: 'p', kind: 'prompt', title: 'Name', message: 'A long explanation', fields: [{ name: 'n', label: 'Name' }] });
    });

    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus();
    expect(screen.getByText('A long explanation').parentElement).toHaveAttribute('tabindex', '0');
  });

  it('adds no stop for Tab when there is no message', () => {
    render(<PluginDialogHost />);
    act(() => { void awaitDialog({ pluginId: 'p', kind: 'confirm', title: 'Send?', message: '' }); });

    // The focus guards at the dialog's edges aren't stops of the content.
    expect(screen.getByRole('dialog').querySelector('[tabindex="0"]:not([data-focus-guard])')).toBeNull();
  });
});

// Escape in a plugin dialog closes that dialog and nothing else. An event
// popover or the event form behind it listens for Escape on the window.
describe('Escape in a plugin dialog', () => {
  const behind = vi.fn();
  const onWindowKey = (e: KeyboardEvent) => { if (e.key === 'Escape') behind(); };
  beforeEach(() => {
    behind.mockClear();
    window.addEventListener('keydown', onWindowKey);
  });
  afterEach(() => window.removeEventListener('keydown', onWindowKey));

  it('closes a custom dialog without reaching what is behind it', async () => {
    render(<PluginDialogHost />);
    let answer: Promise<unknown>;
    act(() => { answer = awaitCustomDialog({ pluginId: 'p', title: 'Pick', message: '', slot: 'plugin-dialog' }); });

    // What the bridge does for a frame-escape: the key event starts at the frame.
    await act(async () => { fireEvent.keyDown(screen.getByTestId('custom-frame'), { key: 'Escape' }); });

    await expect(answer!).resolves.toBeNull();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(behind).not.toHaveBeenCalled();
  });

  it('closes a prompt without reaching what is behind it', async () => {
    render(<PluginDialogHost />);
    let answer: Promise<unknown>;
    act(() => { answer = awaitPrompt({ pluginId: 'p', kind: 'prompt', title: 'Name', message: '', fields: [{ name: 'n', label: 'Name' }] }); });

    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox', { name: 'Name' }), { key: 'Escape' }); });

    await expect(answer!).resolves.toBeNull();
    expect(behind).not.toHaveBeenCalled();
  });

  it('leaves Escape to the rest of the app once the dialog is gone', async () => {
    render(<PluginDialogHost />);
    act(() => { void awaitCustomDialog({ pluginId: 'p', title: 'Pick', message: '', slot: 'plugin-dialog' }); });
    await act(async () => { fireEvent.keyDown(document.body, { key: 'Escape' }); });
    expect(behind).not.toHaveBeenCalled();

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(behind).toHaveBeenCalledTimes(1);
  });
});

describe('a question on top of a plugin dialog', () => {
  it('shows both, answers the question, and keeps the plugin dialog open', async () => {
    render(<PluginDialogHost />);
    let custom: Promise<unknown>;
    let question: Promise<boolean>;
    act(() => { custom = awaitCustomDialog({ pluginId: 'ai', title: 'Assistant', message: '', slot: 'plugin-dialog' }); });
    act(() => { question = awaitDialog({ pluginId: 'ai', kind: 'confirm', title: 'Discard the text?', message: '' }); });

    expect(screen.getByTestId('custom-frame')).toBeInTheDocument();
    expect(screen.getByText('Discard the text?')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'confirm' })); });

    await expect(question!).resolves.toBe(true);
    expect(screen.queryByText('Discard the text?')).toBeNull();
    expect(screen.getByTestId('custom-frame')).toBeInTheDocument();
    act(() => resolveHead(null));
    await expect(custom!).resolves.toBeNull();
  });

  it('leaves Escape to the question alone', async () => {
    render(<PluginDialogHost />);
    let question: Promise<boolean>;
    act(() => { void awaitCustomDialog({ pluginId: 'ai', title: 'Assistant', message: '', slot: 'plugin-dialog' }); });
    act(() => { question = awaitDialog({ pluginId: 'ai', kind: 'confirm', title: 'Discard the text?', message: '' }); });
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }); });
    await expect(question!).resolves.toBe(false);
    expect(screen.getByTestId('custom-frame')).toBeInTheDocument();
  });
});

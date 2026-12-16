import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

// ui.confirm and ui.alert with a list, a second paragraph, a checkbox and a
// link; ui.prompt with a validator whose answer shows in the dialog, which
// stays open (a wrong passphrase) instead of closing for a toast.

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('../plugin-iframe-slot', () => ({ PluginIframeSlot: () => <div data-testid="custom-frame" /> }));
vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { PluginDialogHost } from '../plugin-dialog-host';
import { head, resetDialogLimits, resolveHead } from '@/lib/plugin-sandbox/host-dialog';
import { dispatchApiCall } from '@/lib/plugin-sandbox/host-api';
import type { InstalledPlugin } from '@/lib/plugin-types';

const plugin = { id: 'guard', name: 'Guard', version: '1.0.0', permissions: [], grantedPermissions: [], settings: {} } as unknown as InstalledPlugin;

beforeEach(() => {
  while (head()) resolveHead(null);
  resetDialogLimits();
});

describe('structured confirm', () => {
  it('lists items, shows the detail and returns the checkbox with the answer', async () => {
    render(<PluginDialogHost />);
    let answer!: Promise<unknown>;
    act(() => {
      answer = dispatchApiCall(plugin, 'ui.confirm', [{
        title: 'Reply to all 3?',
        items: ['ann@example.com', 'bob@example.com', 'cy@example.com'],
        detail: 'Two of them are outside your organisation.',
        checkbox: { label: 'Don\'t ask again for this thread' },
      }]);
    });
    await screen.findByRole('dialog', { name: 'Reply to all 3?' });
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['ann@example.com', 'bob@example.com', 'cy@example.com']);
    expect(screen.getByText('Two of them are outside your organisation.')).toBeInTheDocument();
    const box = screen.getByRole('checkbox', { name: 'Don\'t ask again for this thread' });
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'confirm' })); });
    await expect(answer).resolves.toEqual({ confirmed: true, checked: true });
  });

  it('keeps the boolean answer for a confirm without a checkbox', async () => {
    render(<PluginDialogHost />);
    let answer!: Promise<unknown>;
    act(() => { answer = dispatchApiCall(plugin, 'ui.confirm', [{ title: 'Send?', items: ['a@example.com'] }]); });
    await screen.findByRole('dialog', { name: 'Send?' });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'cancel' })); });
    await expect(answer).resolves.toBe(false);
  });

  it('answers not confirmed, with the box as set up, on Cancel', async () => {
    render(<PluginDialogHost />);
    let answer!: Promise<unknown>;
    act(() => { answer = dispatchApiCall(plugin, 'ui.confirm', [{ title: 'Trust?', checkbox: { label: 'Always', checked: true } }]); });
    await screen.findByRole('dialog', { name: 'Trust?' });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'cancel' })); });
    await expect(answer).resolves.toEqual({ confirmed: false, checked: true });
  });

  it('refuses a link that is not http or https', async () => {
    await expect(dispatchApiCall(plugin, 'ui.confirm', [{ title: 'x', link: { url: 'javascript:alert(1)' } }])).rejects.toThrow(/http or https/);
    expect(head()).toBeNull();
  });

  it('gives an alert with a checkbox { checked }', async () => {
    render(<PluginDialogHost />);
    let answer!: Promise<unknown>;
    act(() => { answer = dispatchApiCall(plugin, 'ui.alert', [{ title: 'Heads up', checkbox: { label: 'Don\'t show again' } }]); });
    await screen.findByRole('dialog', { name: 'Heads up' });
    fireEvent.click(screen.getByRole('checkbox'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'ok' })); });
    await expect(answer).resolves.toEqual({ checked: true });
  });
});

describe('prompt with a validator', () => {
  it('shows the validator\'s message and stays open until the values pass', async () => {
    render(<PluginDialogHost />);
    const invokeHook = vi.fn(async (_name: string, args: unknown[]) => {
      const values = args[0] as Record<string, string>;
      return values.passphrase === 'right' ? null : { passphrase: 'Wrong passphrase' };
    });
    let answer!: Promise<unknown>;
    act(() => {
      answer = dispatchApiCall(plugin, 'ui.prompt', [{
        title: 'Unlock key',
        fields: [{ name: 'passphrase', label: 'Passphrase', type: 'password', required: true }],
        validate: '__prompt-validate:abc',
      }], { hookTarget: { invokeHook } });
    });
    const field = await screen.findByLabelText(/Passphrase/);
    fireEvent.change(field, { target: { value: 'wrong' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'submit' })); });
    expect(await screen.findByText('Wrong passphrase')).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(head()).not.toBeNull();
    expect(invokeHook).toHaveBeenCalledWith('__prompt-validate:abc', [{ passphrase: 'wrong' }]);

    fireEvent.change(field, { target: { value: 'right' } });
    expect(screen.queryByText('Wrong passphrase')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'submit' })); });
    await expect(answer).resolves.toEqual({ passphrase: 'right' });
  });

  it('says the check failed when the validator throws, and stays open', async () => {
    render(<PluginDialogHost />);
    const invokeHook = vi.fn(async () => { throw new Error('boom'); });
    act(() => {
      void dispatchApiCall(plugin, 'ui.prompt', [{ title: 'Code', fields: [{ name: 'code', label: 'Code' }], validate: '__prompt-validate:x' }], { hookTarget: { invokeHook } });
    });
    await screen.findByRole('dialog', { name: 'Code' });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'submit' })); });
    await waitFor(() => expect(screen.getByText('validate_failed')).toBeInTheDocument());
    expect(head()).not.toBeNull();
  });

  it('ignores a validate value that is not the runtime\'s handler', async () => {
    render(<PluginDialogHost />);
    const invokeHook = vi.fn();
    let answer!: Promise<unknown>;
    act(() => {
      answer = dispatchApiCall(plugin, 'ui.prompt', [{ title: 'Name', fields: [{ name: 'n', label: 'Name' }], validate: 'onBeforeEmailSend' }], { hookTarget: { invokeHook } });
    });
    await screen.findByRole('dialog', { name: 'Name' });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'submit' })); });
    await expect(answer).resolves.toEqual({ n: '' });
    expect(invokeHook).not.toHaveBeenCalled();
  });
});

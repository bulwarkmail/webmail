/**
 * A plugin's shortcut and its command palette entries learn what they are
 * about: the open message, its account and selected text (with email:read),
 * the composer with the focus and the view.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';
import { registerShortcuts } from '../plugin-sandbox/shortcuts';
import type { SandboxInstance } from '../plugin-sandbox/host-bridge';
import { currentAppContext, currentView, noteReaderSelection, shortcutContextFor } from '../plugin-sandbox/app-context';
import { slotPropsFor } from '../plugin-sandbox/permissions';
import { useEmailStore } from '@/stores/email-store';

const reader = { id: 'r', permissions: ['email:read'], grantedPermissions: ['email:read'] } as unknown as InstalledPlugin;
const blind = { id: 'b', permissions: [], grantedPermissions: [] } as unknown as InstalledPlugin;

beforeEach(() => {
  useEmailStore.setState({ selectedEmail: { id: 'e1', keywords: {}, mailboxIds: {} } as never });
  noteReaderSelection('the quote', 'e1');
});
afterEach(() => {
  useEmailStore.setState({ selectedEmail: null });
  noteReaderSelection('', undefined);
  document.body.innerHTML = '';
});

describe('app context', () => {
  it('names the section of the app', () => {
    expect(currentView('/en/calendar/week')).toBe('calendar');
    expect(currentView('/de/mail')).toBe('mail');
    expect(currentView('/')).toBe('mail');
    expect(currentView('/en/plugins/notes/home')).toBe('plugin-page');
    expect(currentView('/en/pro/x')).toBe('other');
  });

  it('has the open message, its selection and the focused composer', () => {
    const root = document.createElement('div');
    root.setAttribute('data-plugin-composer-id', 'c1');
    const field = document.createElement('textarea');
    root.appendChild(field);
    document.body.appendChild(root);
    field.focus();
    expect(currentAppContext()).toMatchObject({ emailId: 'e1', selection: { text: 'the quote' }, composerId: 'c1' });
  });

  it('keeps the message parts from a plugin without email:read', () => {
    const context = { view: 'mail' as const, emailId: 'e1', accountId: 'a2', selection: { text: 'x' }, composerId: 'c1' };
    expect(shortcutContextFor(reader, context)).toEqual(context);
    expect(shortcutContextFor(blind, context)).toEqual({ view: 'mail', composerId: 'c1' });
  });

  it('filters a command palette click the same way', () => {
    const context = { view: 'mail', emailId: 'e1', accountId: 'a2', selection: { text: 'x' }, composerId: 'c1', other: 1 };
    expect(slotPropsFor(blind, 'command-palette', context)).toEqual({ view: 'mail', composerId: 'c1' });
    expect(slotPropsFor(reader, 'command-palette', context)).toEqual({ view: 'mail', emailId: 'e1', accountId: 'a2', selection: { text: 'x' }, composerId: 'c1' });
  });
});

describe('shortcut handlers', () => {
  it('get the context the plugin may see', () => {
    const instance = { pluginId: 'b', invokeHook: vi.fn(async () => undefined) } as unknown as SandboxInstance & { invokeHook: ReturnType<typeof vi.fn> };
    const dispose = registerShortcuts(instance, [{ id: 'go', keys: 'Alt+G', label: 'Go' }], blind);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', altKey: true, bubbles: true }));
    dispose();
    expect(instance.invokeHook).toHaveBeenCalledWith('shortcut:go', [expect.objectContaining({ view: 'mail' })]);
    const [ctx] = instance.invokeHook.mock.calls[0][1] as [Record<string, unknown>];
    expect(ctx).not.toHaveProperty('emailId');
  });
});

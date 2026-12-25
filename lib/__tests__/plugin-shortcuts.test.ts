import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';
import { registerShortcuts, isAllowedPluginCombo } from '../plugin-sandbox/shortcuts';
import type { SandboxInstance } from '../plugin-sandbox/host-bridge';
import { currentAppContext, currentView, noteReaderSelection, shortcutContextFor } from '../plugin-sandbox/app-context';
import { slotPropsFor } from '../plugin-sandbox/permissions';
import { useEmailStore } from '@/stores/email-store';

function instance(pluginId: string) {
  return { pluginId, invokeHook: vi.fn(async () => undefined) } as unknown as SandboxInstance & { invokeHook: ReturnType<typeof vi.fn> };
}

const disposers: Array<() => void> = [];
afterEach(() => {
  while (disposers.length) disposers.pop()!();
});

function press(key: string, mods: Partial<Pick<KeyboardEvent, 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey' | 'code'>> = {}) {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods });
  const outer = vi.fn();
  document.body.addEventListener('keydown', outer);
  document.body.dispatchEvent(ev);
  document.body.removeEventListener('keydown', outer);
  return { defaultPrevented: ev.defaultPrevented, reachedApp: outer.mock.calls.length > 0 };
}

describe('plugin keyboard shortcuts', () => {
  it.each(['Escape', 'c', 'Shift+G', 'Ctrl+K', 'Cmd+W', 'Ctrl+Shift+T', 'Alt+Tab'])(
    'refuses %s, which belongs to the app or the browser',
    (combo) => {
      expect(isAllowedPluginCombo(combo)).toBe(false);
    },
  );

  it.each(['Alt+N', 'Ctrl+Shift+L', 'Cmd+Shift+Y'])('allows %s', (combo) => {
    expect(isAllowedPluginCombo(combo)).toBe(true);
  });

  it('does not take Escape away from the app', async () => {
    const plugin = instance('grabber');
    disposers.push(registerShortcuts(plugin, [{ id: 'esc', keys: 'Escape', label: 'x' }]));

    const result = press('Escape');

    expect(plugin.invokeHook).not.toHaveBeenCalled();
    expect(result.defaultPrevented).toBe(false);
    expect(result.reachedApp).toBe(true);
  });

  it('runs an allowed shortcut without hiding the key from the rest of the app', async () => {
    const plugin = instance('notes');
    disposers.push(registerShortcuts(plugin, [{ id: 'new', keys: 'Alt+N', label: 'New note' }]));

    const result = press('n', { altKey: true });

    expect(plugin.invokeHook).toHaveBeenCalledWith('shortcut:new', []);
    expect(result.reachedApp).toBe(true);
  });

  it.each([
    ['Cmd+Shift+L', { ctrlKey: true }],
    ['Cmd+Shift+L', { metaKey: true }],
    ['Ctrl+Shift+L', { metaKey: true }],
  ])('runs %s with %o', (keys, primary) => {
    const plugin = instance('notes');
    disposers.push(registerShortcuts(plugin, [{ id: 'list', keys, label: 'List' }]));
    press('l', { shiftKey: true });
    expect(plugin.invokeHook).not.toHaveBeenCalled();
    press('l', { shiftKey: true, ...primary });
    expect(plugin.invokeHook).toHaveBeenCalledTimes(1);
  });

  // #1714: Colemak types j on the key a US keyboard has Y on, and n on its J.
  it('matches the letter the key types, not its US place', () => {
    const plugin = instance('notes');
    disposers.push(registerShortcuts(plugin, [{ id: 'new', keys: 'Alt+J', label: 'New note' }]));

    press('n', { altKey: true, code: 'KeyJ' });
    expect(plugin.invokeHook).not.toHaveBeenCalled();

    press('j', { altKey: true, code: 'KeyY' });
    expect(plugin.invokeHook).toHaveBeenCalledTimes(1);

    // macOS: Option + J types ∆, so the place counts.
    press('∆', { altKey: true, code: 'KeyJ' });
    expect(plugin.invokeHook).toHaveBeenCalledTimes(2);
  });

  it('keeps the first plugin that claimed a combo', async () => {
    const first = instance('first');
    const second = instance('second');
    disposers.push(registerShortcuts(first, [{ id: 'a', keys: 'Alt+J', label: 'a' }]));
    disposers.push(registerShortcuts(second, [{ id: 'b', keys: 'Alt+J', label: 'b' }]));

    press('j', { altKey: true });

    expect(first.invokeHook).toHaveBeenCalled();
    expect(second.invokeHook).not.toHaveBeenCalled();
  });
});

// A plugin's shortcut and its command palette entries learn what they are
// about: the open message, its account and selected text (with email:read),
// the composer with the focus and the view.
describe('what a shortcut learns', () => {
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
});

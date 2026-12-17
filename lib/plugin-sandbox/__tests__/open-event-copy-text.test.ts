import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '@/lib/plugin-types';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('@/stores/toast-store', () => ({ toast }));

import { dispatchApiCall } from '../host-api';
import { onOpenEvent, resetOpenEvent } from '../open-event';
import { onPageNavigation } from '../page-navigation';
import { ACTION_REPORT_GRACE_MS, noteUserAction, resetUserActions } from '../user-actions';

/** A refusal of a call without a user action: it waits ACTION_REPORT_GRACE_MS for a tap's report first. */
async function refusedAfterGrace(call: Promise<unknown>, reason: RegExp): Promise<void> {
  const refused = expect(call).rejects.toThrow(reason);
  await vi.advanceTimersByTimeAsync(ACTION_REPORT_GRACE_MS);
  await refused;
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); });
afterEach(() => { vi.useRealTimers(); });

function plugin(id: string, permissions: string[]): InstalledPlugin {
  return {
    id, name: id, version: '1.0.0', author: 't', description: '', type: 'hook', entrypoint: 'index.js',
    permissions: permissions as InstalledPlugin['permissions'], grantedPermissions: permissions as InstalledPlugin['permissions'],
    enabled: true, status: 'running', settings: {}, managed: true,
  };
}

describe('api.ui.openEvent', () => {
  let navigated: string[];
  let off: () => void;
  beforeEach(() => {
    navigated = [];
    off = onPageNavigation((href) => { navigated.push(href); });
  });
  afterEach(() => {
    off();
    resetOpenEvent();
    resetUserActions();
  });

  it('opens the event in the calendar on screen', async () => {
    const opened: unknown[] = [];
    const stop = onOpenEvent((event) => { opened.push(event); });
    noteUserAction('agenda1');
    await expect(dispatchApiCall(plugin('agenda1', ['calendar:read']), 'ui.openEvent', [{ id: 'ev1', accountId: 'shared' }])).resolves.toBe(true);
    await expect(dispatchApiCall(plugin('agenda1', ['calendar:read']), 'ui.openEvent', ['ev2'])).resolves.toBe(true);
    expect(opened).toEqual([{ id: 'ev1', accountId: 'shared' }, { id: 'ev2' }]);
    expect(navigated).toEqual([]);
    stop();
  });

  it('moves the tab to the event\'s link elsewhere, and only there', async () => {
    noteUserAction('agenda2');
    await expect(dispatchApiCall(plugin('agenda2', ['calendar:read']), 'ui.openEvent', [{ id: 'a/b?c', accountId: 'acc' }])).resolves.toBe(true);
    expect(navigated).toEqual(['/calendar/event/a%2Fb%3Fc?account=acc']);
  });

  it('waits for a click or key in the plugin, so it never pulls the user from a draft on its own', async () => {
    const opened: unknown[] = [];
    const stop = onOpenEvent((event) => { opened.push(event); });
    noteUserAction('another-plugin');
    await refusedAfterGrace(dispatchApiCall(plugin('agenda5', ['calendar:read']), 'ui.openEvent', ['ev1']), /clicks or types in the plugin/);
    stop();
    await refusedAfterGrace(dispatchApiCall(plugin('agenda5', ['calendar:read']), 'ui.openEvent', ['ev1']), /clicks or types in the plugin/);
    expect(opened).toEqual([]);
    expect(navigated).toEqual([]);
  });

  it('needs calendar:read and an id', async () => {
    await expect(dispatchApiCall(plugin('agenda3', ['ui:calendar-action']), 'ui.openEvent', ['ev1'])).rejects.toThrow(/calendar:read/);
    await expect(dispatchApiCall(plugin('agenda3', ['calendar:read']), 'ui.openEvent', [{ id: 42 }])).rejects.toThrow(/id/);
    await expect(dispatchApiCall(plugin('agenda3', ['calendar:read']), 'ui.openEvent', [{ id: 'e', url: 'https://x' }])).rejects.toThrow();
    expect(navigated).toEqual([]);
  });

  it('stops a plugin that keeps pulling the tab away', async () => {
    const p = plugin('agenda4', ['calendar:read']);
    noteUserAction('agenda4');
    for (let i = 0; i < 10; i++) await dispatchApiCall(p, 'ui.openEvent', [`e${i}`]);
    await expect(dispatchApiCall(p, 'ui.openEvent', ['e11'])).rejects.toThrow(/a minute/);
  });
});

describe('api.ui.copyText', () => {
  const writeText = vi.fn(async (_text: string) => {});
  let active = true;
  beforeEach(() => {
    active = true;
    writeText.mockReset();
    toast.success.mockReset();
    toast.error.mockReset();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    Object.defineProperty(navigator, 'userActivation', { get: () => ({ isActive: active }), configurable: true });
  });

  afterEach(() => {
    resetUserActions();
  });

  it('copies after a click on the plugin and says so with the app\'s toast', async () => {
    noteUserAction('tz1');
    await expect(dispatchApiCall(plugin('tz1', []), 'ui.copyText', ['https://meet.example.com/a'])).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('https://meet.example.com/a');
    expect(toast.success).toHaveBeenCalledWith('Copied');
  });

  it('refuses without a user action, so nothing is replaced behind the user\'s back', async () => {
    noteUserAction('tz2');
    active = false;
    await refusedAfterGrace(dispatchApiCall(plugin('tz2', []), 'ui.copyText', ['x']), /clicks or types in the plugin/);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('refuses after a click or Ctrl+C elsewhere in the app', async () => {
    // The page is active (the user just copied from a message), but nobody
    // touched this plugin.
    active = true;
    noteUserAction('other-plugin');
    await refusedAfterGrace(dispatchApiCall(plugin('tz5', []), 'ui.copyText', ['DE00 attacker']), /clicks or types in the plugin/);
    expect(writeText).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('counts refused calls, so trying in a loop uses up the copies', async () => {
    for (let i = 0; i < 20; i++) await refusedAfterGrace(dispatchApiCall(plugin('tz6', []), 'ui.copyText', ['x']), /clicks or types/);
    noteUserAction('tz6');
    await expect(dispatchApiCall(plugin('tz6', []), 'ui.copyText', ['x'])).rejects.toThrow(/a minute/);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('says when the browser refused', async () => {
    noteUserAction('tz3');
    writeText.mockRejectedValueOnce(new Error('NotAllowedError'));
    await expect(dispatchApiCall(plugin('tz3', []), 'ui.copyText', ['x'])).resolves.toBe(false);
    expect(toast.error).toHaveBeenCalledWith("Couldn't copy to the clipboard. Try again.");
  });

  it('takes a string of bounded length only', async () => {
    await expect(dispatchApiCall(plugin('tz4', []), 'ui.copyText', [''])).rejects.toThrow(/string/);
    await expect(dispatchApiCall(plugin('tz4', []), 'ui.copyText', [{ text: 'x' }])).rejects.toThrow(/string/);
    await expect(dispatchApiCall(plugin('tz4', []), 'ui.copyText', ['x'.repeat(100_001)])).rejects.toThrow(/string/);
  });
});

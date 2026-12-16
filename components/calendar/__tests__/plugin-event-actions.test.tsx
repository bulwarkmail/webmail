import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { register as registerActive, deregister as deregisterActive } from '@/lib/plugin-sandbox/registry';
import { dispatchApiCall } from '@/lib/plugin-sandbox/host-api';
import { resetActions } from '@/lib/plugin-sandbox/actions';
import { PluginEventActions, eventActionResult } from '../plugin-event-actions';

vi.mock('@/stores/toast-store', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

function plugin(permissions: string[]): InstalledPlugin {
  return {
    id: 'jitsi', name: 'Jitsi', version: '1.0.0', author: '', description: '', type: 'hook', entrypoint: 'index.js',
    permissions: permissions as InstalledPlugin['permissions'], grantedPermissions: permissions as InstalledPlugin['permissions'],
    enabled: true, status: 'running', settings: {}, managed: true,
  };
}

const eventData = { title: 'Standup', start: '2026-12-17T09:00' };

async function setup(permissions: string[], answer: unknown) {
  const p = plugin(permissions);
  const invokeHook = vi.fn(async () => answer);
  registerActive({ plugin: p, code: '', tier: 'untrusted', background: { invokeHook }, slotOffers: [], hookDisposables: [] } as never);
  await dispatchApiCall(p, 'ui.setActions', ['calendar-event-actions', [{ id: 'meet', label: 'Add Jitsi meeting', icon: 'video' }]]);
  const setVirtualLocation = vi.fn();
  const setLocation = vi.fn();
  render(<PluginEventActions eventData={eventData} setVirtualLocation={setVirtualLocation} setLocation={setLocation} />);
  return { invokeHook, setVirtualLocation, setLocation };
}

afterEach(() => {
  deregisterActive('jitsi');
  resetActions();
});

describe('event form buttons given as data', () => {
  it('draws the button and fills the meeting link from the click\'s answer', async () => {
    const { invokeHook, setVirtualLocation, setLocation } = await setup(['ui:calendar-action', 'calendar:read'], { virtualLocation: 'https://meet.example.com/standup', location: 'Room 4' });
    const button = screen.getByRole('button', { name: 'Add Jitsi meeting' });
    await act(async () => { fireEvent.click(button); });
    expect(invokeHook).toHaveBeenCalledWith('onAction', [{ surface: 'calendar-event-actions', actionId: 'meet', context: { eventData } }]);
    expect(setVirtualLocation).toHaveBeenCalledWith('https://meet.example.com/standup');
    expect(setLocation).toHaveBeenCalledWith('Room 4');
  });

  it('withholds the event without calendar:read and ignores an answer that is not a web link', async () => {
    const { invokeHook, setVirtualLocation } = await setup(['ui:calendar-action'], { virtualLocation: 'javascript:alert(1)' });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add Jitsi meeting' })); });
    expect(invokeHook).toHaveBeenCalledWith('onAction', [{ surface: 'calendar-event-actions', actionId: 'meet', context: {} }]);
    expect(setVirtualLocation).not.toHaveBeenCalled();
  });

  it('checks the answer', () => {
    expect(eventActionResult({ virtualLocation: 'https://user:pw@x.example/' })).toEqual({});
    expect(eventActionResult({ virtualLocation: 'https://x.example/a b' })).toEqual({});
    expect(eventActionResult({ location: 'Room‮ 4\nnext' })).toEqual({ location: 'Room 4 next' });
    expect(eventActionResult('https://x.example/')).toEqual({});
  });

  it('needs ui:calendar-action to add buttons there', async () => {
    await expect(dispatchApiCall(plugin([]), 'ui.setActions', ['calendar-event-actions', []])).rejects.toThrow(/may not add actions/);
  });
});

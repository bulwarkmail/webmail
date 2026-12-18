import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { register as registerActive, deregister as deregisterActive } from '@/lib/plugin-sandbox/registry';
import { dispatchApiCall } from '@/lib/plugin-sandbox/host-api';
import { resetActions } from '@/lib/plugin-sandbox/actions';
import { PluginEventActions, eventActionResult, formMeetingLink } from '../plugin-event-actions';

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
  render(<PluginEventActions context={{ eventData }} meetingLink={null} setVirtualLocation={setVirtualLocation} setLocation={setLocation} />);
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

describe('event buttons for some events only (hasMeetingLink / notMeetingLink)', () => {
  const JOIN = { id: 'join', label: 'Join as moderator', icon: 'video', hasMeetingLink: 'https://meet.example.com/' };
  const ADD = { id: 'add', label: 'Add Jitsi meeting', icon: 'plus', notMeetingLink: '*' };

  async function declare(surface: string) {
    const p = plugin(['ui:calendar-action', 'calendar:read']);
    const invokeHook = vi.fn(async () => undefined);
    registerActive({ plugin: p, code: '', tier: 'untrusted', background: { invokeHook }, slotOffers: [], hookDisposables: [] } as never);
    await dispatchApiCall(p, 'ui.setActions', [surface, [JOIN, ADD]]);
    return invokeHook;
  }
  const names = () => screen.queryAllByRole('button').map((b) => b.textContent);

  it('shows Join only on an event with a room on that server, checked by the host as the link changes', async () => {
    const invokeHook = await declare('calendar-event-actions');
    const view = render(<PluginEventActions context={{ eventData }} meetingLink={null} />);
    expect(names()).toEqual(['Add Jitsi meeting']);
    view.rerender(<PluginEventActions context={{ eventData }} meetingLink="https://zoom.example/j/1" />);
    expect(names()).toEqual([]);
    view.rerender(<PluginEventActions context={{ eventData }} meetingLink="HTTPS://Meet.Example.com/standup" />);
    expect(names()).toEqual(['Join as moderator']);
    expect(invokeHook).not.toHaveBeenCalled();
  });

  it("draws the details' buttons with the event as the click's context", async () => {
    const invokeHook = await declare('calendar-event-detail');
    const event = { id: 'e1', title: 'Standup' };
    render(<PluginEventActions surface="calendar-event-detail" context={{ event }} meetingLink="https://meet.example.com/standup" />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Join as moderator' })); });
    expect(invokeHook).toHaveBeenCalledWith('onAction', [{ surface: 'calendar-event-detail', actionId: 'join', context: { event } }]);
  });

  it('refuses a pattern that is not "*" or the start of a web address', async () => {
    const p = plugin(['ui:calendar-action']);
    for (const bad of ['meet.example.com', 'javascript:alert(1)', 'https://u:p@x.example/', 'x'.repeat(300)]) {
      await expect(dispatchApiCall(p, 'ui.setActions', ['calendar-event-actions', [{ id: 'j', label: 'J', hasMeetingLink: bad }]])).rejects.toThrow(/hasMeetingLink/);
    }
  });

  it("finds the form's meeting link in the link field, else in the location or description", () => {
    expect(formMeetingLink({ virtualLocation: 'https://meet.example.com/a', location: 'Room 4' })).toBe('https://meet.example.com/a');
    expect(formMeetingLink({ location: 'Online: https://meet.jit.si/standup' })).toBe('https://meet.jit.si/standup');
    expect(formMeetingLink({ location: 'https://example.com/directions' })).toBeNull();
    expect(formMeetingLink({ location: 'Room 4' })).toBeNull();
  });
});

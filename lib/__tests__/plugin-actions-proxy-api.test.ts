import { beforeEach, describe, it, expect, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', async (orig) => ({
  ...(await orig<typeof import('@/lib/browser-navigation')>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));
const registryEntries = vi.hoisted(() => [] as unknown[]);
vi.mock('../plugin-sandbox/registry', async (orig) => ({
  ...(await orig<typeof import('../plugin-sandbox/registry')>()),
  all: () => registryEntries,
}));

import { dispatchApiCall } from '../plugin-sandbox/host-api';
import { actionsFor, resetActions, runAction, checkActions } from '../plugin-sandbox/actions';
import { dayLabelsByDate, resetDayLabels } from '../plugin-sandbox/day-labels';
import { allPages, resetPages, showRememberedPages } from '../plugin-sandbox/pages';
import { onPanelRequest, resetPanelRequests } from '../plugin-sandbox/panel-requests';
import { onPageClose, onPageNavigation, resetPageNavigation } from '../plugin-sandbox/page-navigation';
import { useCalendarStore } from '@/stores/calendar-store';
import { useSettingsStore } from '@/stores/settings-store';
import type { StreamSink } from '../plugin-sandbox/proxy-client';
import '../plugin-sandbox/loader';

function plugin(overrides: Partial<InstalledPlugin> = {}): InstalledPlugin {
  return {
    id: 'p1', name: 'Plugin One', version: '1.0.0', author: '', description: '', type: 'hook',
    permissions: [], entrypoint: 'index.js', enabled: true, status: 'running', settings: {}, managed: true,
    ...overrides,
  };
}

beforeEach(() => {
  apiFetch.mockReset();
  resetActions();
  resetDayLabels();
  resetPages();
  registryEntries.length = 0;
});

describe('ui.setPanel (openPanel, closePanel, togglePanel)', () => {
  beforeEach(() => { resetPanelRequests(); });

  it('needs the permission of the panel\'s slot', async () => {
    await expect(dispatchApiCall(plugin({ permissions: [] }), 'ui.setPanel', ['composer-sidebar-right', 'open', { composerId: 'c1' }]))
      .rejects.toThrow(/may not open the panel/);
    await expect(dispatchApiCall(plugin({ permissions: ['ui:composer-sidebar'] }), 'ui.setPanel', ['email-detail-sidebar', 'open', undefined]))
      .rejects.toThrow(/may not open the panel/);
    await expect(dispatchApiCall(plugin({ permissions: ['ui:email-details'] }), 'ui.setPanel', ['sidebar-widget', 'open', undefined]))
      .rejects.toThrow(/may not open the panel/);
  });

  it('delivers the request to the panel on screen and answers with its state', async () => {
    const seen: unknown[] = [];
    onPanelRequest((request) => { seen.push(request); return request.mode !== 'close'; });
    await expect(dispatchApiCall(plugin({ permissions: ['ui:composer-sidebar'] }), 'ui.setPanel', ['composer-sidebar-right', 'toggle', { composerId: 'c1' }])).resolves.toBe(true);
    await expect(dispatchApiCall(plugin({ permissions: ['ui:email-details'] }), 'ui.setPanel', ['email-detail-sidebar', 'close', undefined])).resolves.toBe(false);
    expect(seen).toEqual([
      { pluginId: 'p1', slot: 'composer-sidebar-right', mode: 'toggle', composerId: 'c1' },
      { pluginId: 'p1', slot: 'email-detail-sidebar', mode: 'close' },
    ]);
  });

  it('answers null when no panel is on screen, and refuses odd arguments', async () => {
    await expect(dispatchApiCall(plugin({ permissions: ['ui:email-details'] }), 'ui.setPanel', ['email-detail-sidebar', 'open', undefined])).resolves.toBeNull();
    await expect(dispatchApiCall(plugin({ permissions: ['ui:composer-sidebar'] }), 'ui.setPanel', ['composer-sidebar', 'open', { composerId: 5 }])).rejects.toThrow(/composerId/);
    await expect(dispatchApiCall(plugin({ permissions: ['ui:composer-sidebar'] }), 'ui.setPanel', ['composer-sidebar', 'sideways', undefined])).rejects.toThrow(/mode/);
  });
});

describe('ui.setActions', () => {
  it('puts a plugin\'s buttons on a surface it may use', async () => {
    await dispatchApiCall(plugin({ permissions: ['ui:message-list'] }), 'ui.setActions', ['message-row-actions', [
      { id: 'b', label: 'Second', order: 2 }, { id: 'a', label: 'First', order: 1, icon: 'archive' },
    ]]);

    expect(actionsFor('message-row-actions').map((a) => [a.pluginId, a.id])).toEqual([['p1', 'a'], ['p1', 'b']]);
  });

  it('refuses a surface the plugin has no permission for, and frame slots', async () => {
    await expect(dispatchApiCall(plugin({ permissions: ['ui:toolbar'] }), 'ui.setActions', ['message-row-actions', []]))
      .rejects.toThrow(/may not add actions/);
    await expect(dispatchApiCall(plugin({ permissions: ['ui:email-banner'] }), 'ui.setActions', ['email-banner', []]))
      .rejects.toThrow(/not a surface that takes actions/);
    expect(actionsFor('message-row-actions')).toEqual([]);
  });

  it('checks what it is given', () => {
    expect(() => checkActions([{ id: 'x', label: '' }])).toThrow(/label/);
    expect(() => checkActions([{ id: 'x', label: 'X' }, { id: 'x', label: 'Y' }])).toThrow(/twice/);
    expect(() => checkActions(Array.from({ length: 9 }, (_, i) => ({ id: `a${i}`, label: 'A' })))).toThrow(/At most/);
    expect(() => checkActions([{ id: 'x', label: 'X', icon: '<svg>' }])).toThrow(/icon/);
  });

  it("takes a row badge's key as hasBadge and notBadge", () => {
    expect(checkActions([{ id: 'x', label: 'X', hasBadge: 'follow-up', notBadge: 'done:1' }])[0])
      .toMatchObject({ hasBadge: 'follow-up', notBadge: 'done:1' });
    expect(() => checkActions([{ id: 'x', label: 'X', hasBadge: '' }])).toThrow(/hasBadge/);
    expect(() => checkActions([{ id: 'x', label: 'X', notBadge: 'a b' }])).toThrow(/notBadge/);
    expect(() => checkActions([{ id: 'x', label: 'X', hasBadge: 3 }])).toThrow(/hasBadge/);
  });

  it('takes a badge as a whole number from 0, none for 0', () => {
    expect(checkActions([{ id: 'x', label: 'X', badge: 3 }])[0].badge).toBe(3);
    expect(checkActions([{ id: 'x', label: 'X', badge: 250 }])[0].badge).toBe(250);
    expect(checkActions([{ id: 'x', label: 'X', badge: 0 }])[0]).not.toHaveProperty('badge');
    for (const badge of [-1, 1.5, '2', Number.NaN, Infinity, null]) {
      expect(() => checkActions([{ id: 'x', label: 'X', badge }])).toThrow(/badge/);
    }
  });

  it('takes primary as true or false and keeps it', () => {
    expect(checkActions([{ id: 'x', label: 'X', primary: true }])[0].primary).toBe(true);
    expect(checkActions([{ id: 'x', label: 'X' }])[0]).not.toHaveProperty('primary');
    for (const primary of [1, 'yes', null]) {
      expect(() => checkActions([{ id: 'x', label: 'X', primary }])).toThrow(/primary must be true or false/);
    }
  });

  it('takes pressed as true or false', () => {
    expect(checkActions([{ id: 'x', label: 'X', pressed: true }])[0].pressed).toBe(true);
    // false is kept: the button is a toggle that is off.
    expect(checkActions([{ id: 'x', label: 'X', pressed: false }])[0].pressed).toBe(false);
    expect(checkActions([{ id: 'x', label: 'X' }])[0]).not.toHaveProperty('pressed');
    for (const pressed of [1, 'true', null]) {
      expect(() => checkActions([{ id: 'x', label: 'X', pressed }])).toThrow(/pressed must be true or false/);
    }
  });

  it('sends a click to the plugin with only the context it may see', async () => {
    const invokeHook = vi.fn().mockResolvedValue(undefined);
    const p = plugin({ permissions: ['ui:message-list'] });
    registryEntries.push({ plugin: p, background: { invokeHook } });
    await dispatchApiCall(p, 'ui.setActions', ['message-row-actions', [{ id: 'task', label: 'Make a task' }]]);

    await runAction(actionsFor('message-row-actions')[0], 'message-row-actions', { emailId: 'e1', secretStuff: 1 });

    // emailId needs email:read, which this plugin lacks.
    expect(invokeHook).toHaveBeenCalledWith('onAction', [{ surface: 'message-row-actions', actionId: 'task', context: {} }]);

    p.permissions.push('email:read');
    await runAction(actionsFor('message-row-actions')[0], 'message-row-actions', { emailId: 'e1', secretStuff: 1 });
    expect(invokeHook).toHaveBeenLastCalledWith('onAction', [{ surface: 'message-row-actions', actionId: 'task', context: { emailId: 'e1' } }]);
  });
});

describe('day labels and pages', () => {
  it('stores labels by date, behind ui:calendar-action', async () => {
    await expect(dispatchApiCall(plugin(), 'ui.setDayLabels', [[{ date: '2026-12-24', text: 'Holiday' }]])).rejects.toThrow(/lacks permission/);
    await dispatchApiCall(plugin({ permissions: ['ui:calendar-action'] }), 'ui.setDayLabels', [[{ date: '2026-12-24', text: 'Holiday', dot: true }]]);

    expect(dayLabelsByDate().get('2026-12-24')).toEqual([expect.objectContaining({ text: 'Holiday', dot: true, pluginId: 'p1' })]);
    await expect(dispatchApiCall(plugin({ permissions: ['ui:calendar-action'] }), 'ui.setDayLabels', [[{ date: '24.12.2026', text: 'x' }]])).rejects.toThrow(/YYYY-MM-DD/);
  });

  it('registers pages behind ui:app-page', async () => {
    await dispatchApiCall(plugin({ permissions: ['ui:app-page'] }), 'ui.setPages', [[{ id: 'files', title: 'Nextcloud', icon: 'cloud' }]]);

    expect(allPages()).toEqual([expect.objectContaining({ pluginId: 'p1', id: 'files', title: 'Nextcloud' })]);
    await expect(dispatchApiCall(plugin({ permissions: ['ui:app-page'] }), 'ui.setPages', [[{ id: 'A B', title: 'x' }]])).rejects.toThrow(/id/);
  });

  describe('page counts', () => {
    const paged = plugin({ permissions: ['ui:app-page'] });
    const badgeOf = (id: string) => allPages().find((p) => p.id === id)?.badge;

    it('takes a count with the pages, 0 as none', async () => {
      await dispatchApiCall(paged, 'ui.setPages', [[{ id: 'calls', title: 'Calls', badge: 2 }, { id: 'files', title: 'Files', badge: 0 }]]);
      expect(badgeOf('calls')).toBe(2);
      expect(allPages().find((p) => p.id === 'files')).not.toHaveProperty('badge');
      for (const bad of [-1, 1.5, '2', Number.NaN, Infinity]) {
        await expect(dispatchApiCall(paged, 'ui.setPages', [[{ id: 'calls', title: 'Calls', badge: bad }]])).rejects.toThrow(/badge/);
      }
    });

    it('changes one page\'s count without declaring the pages again', async () => {
      await dispatchApiCall(paged, 'ui.setPages', [[{ id: 'calls', title: 'Calls', icon: 'phone' }, { id: 'files', title: 'Files', badge: 4 }]]);
      const before = allPages();

      await dispatchApiCall(paged, 'ui.setPageBadge', ['calls', 3]);
      expect(badgeOf('calls')).toBe(3);
      expect(badgeOf('files')).toBe(4);
      expect(allPages().find((p) => p.id === 'calls')).toMatchObject({ title: 'Calls', icon: 'phone' });
      expect(allPages()).not.toBe(before);

      await dispatchApiCall(paged, 'ui.setPageBadge', ['calls', null]);
      expect(allPages().find((p) => p.id === 'calls')).not.toHaveProperty('badge');
      await dispatchApiCall(paged, 'ui.setPageBadge', ['files', 0]);
      expect(badgeOf('files')).toBeUndefined();
    });

    it('needs ui:app-page and one of the plugin\'s own pages', async () => {
      await dispatchApiCall(paged, 'ui.setPages', [[{ id: 'calls', title: 'Calls' }]]);
      await expect(dispatchApiCall(plugin(), 'ui.setPageBadge', ['calls', 1])).rejects.toThrow(/lacks permission/);
      await expect(dispatchApiCall(plugin({ id: 'p2', permissions: ['ui:app-page'] }), 'ui.setPageBadge', ['calls', 1])).rejects.toThrow(/not a page of this plugin/);
      await expect(dispatchApiCall(paged, 'ui.setPageBadge', ['other', 1])).rejects.toThrow(/not a page of this plugin/);
      await expect(dispatchApiCall(paged, 'ui.setPageBadge', ['calls', -2])).rejects.toThrow(/badge/);
      expect(badgeOf('calls')).toBeUndefined();
    });
  });

  describe('ui.openPage', () => {
    const paged = plugin({ permissions: ['ui:app-page'] });
    const seen: string[] = [];
    beforeEach(async () => {
      resetPageNavigation();
      seen.length = 0;
      await dispatchApiCall(paged, 'ui.setPages', [[{ id: 'files', title: 'Nextcloud' }]]);
    });

    it('moves the tab to the plugin\'s own page, each path segment encoded once', async () => {
      onPageNavigation((href) => { seen.push(href); });
      await expect(dispatchApiCall(paged, 'ui.openPage', ['files'])).resolves.toBe(true);
      await expect(dispatchApiCall(paged, 'ui.openPage', ['files', '/docs/a b/x?tab=1'])).resolves.toBe(true);
      expect(seen).toEqual(['/apps/p1/files', '/apps/p1/files/docs/a%20b/x%3Ftab%3D1']);
    });

    it('needs ui:app-page and refuses another plugin\'s page or a page it did not set', async () => {
      onPageNavigation((href) => { seen.push(href); });
      await expect(dispatchApiCall(plugin(), 'ui.openPage', ['files'])).rejects.toThrow(/lacks permission/);
      await expect(dispatchApiCall(plugin({ id: 'p2', permissions: ['ui:app-page'] }), 'ui.openPage', ['files'])).rejects.toThrow(/not a page of this plugin/);
      await expect(dispatchApiCall(paged, 'ui.openPage', ['other'])).rejects.toThrow(/not a page of this plugin/);
      expect(seen).toEqual([]);
    });

    it('refuses a path that would leave the page', async () => {
      onPageNavigation((href) => { seen.push(href); });
      await expect(dispatchApiCall(paged, 'ui.openPage', ['files', '../../settings'])).rejects.toThrow(/\.\./);
      await expect(dispatchApiCall(paged, 'ui.openPage', ['files', 42])).rejects.toThrow(/string/);
      await expect(dispatchApiCall(paged, 'ui.openPage', ['files', 'x'.repeat(2001)])).rejects.toThrow(/longer/);
      expect(seen).toEqual([]);
    });

    it('answers false while nothing can move the tab', async () => {
      await expect(dispatchApiCall(paged, 'ui.openPage', ['files'])).resolves.toBe(false);
    });
  });

  describe('ui.closePage', () => {
    const paged = plugin({ permissions: ['ui:app-page'] });
    const closed: Array<[string, string]> = [];
    beforeEach(async () => {
      resetPageNavigation();
      closed.length = 0;
      await dispatchApiCall(paged, 'ui.setPages', [[{ id: 'loader', title: 'Loader' }]]);
    });

    it('closes the plugin\'s own page tab and always resolves to undefined', async () => {
      onPageClose((pluginId, pageId) => { closed.push([pluginId, pageId]); });
      await expect(dispatchApiCall(paged, 'ui.closePage', ['loader'])).resolves.toBeUndefined();
      expect(closed).toEqual([['p1', 'loader']]);
    });

    it('does nothing and resolves to undefined when no Tabs layout handler is active', async () => {
      await expect(dispatchApiCall(paged, 'ui.closePage', ['loader'])).resolves.toBeUndefined();
      expect(closed).toEqual([]);
    });

    it('needs ui:app-page and refuses pages the plugin did not register itself', async () => {
      onPageClose((pluginId, pageId) => { closed.push([pluginId, pageId]); });
      await expect(dispatchApiCall(plugin(), 'ui.closePage', ['loader'])).rejects.toThrow(/lacks permission/);
      await expect(dispatchApiCall(plugin({ id: 'p2', permissions: ['ui:app-page'] }), 'ui.closePage', ['loader']))
        .rejects.toThrow(/not a page of this plugin/);
      await expect(dispatchApiCall(paged, 'ui.closePage', ['other'])).rejects.toThrow(/not a page of this plugin/);
      // Remembered pages from an earlier session are not yet registered by this plugin instance.
      showRememberedPages('p3', 'P3', [{ id: 'stale', title: 'Stale' }]);
      await expect(dispatchApiCall(plugin({ id: 'p3', permissions: ['ui:app-page'] }), 'ui.closePage', ['stale']))
        .rejects.toThrow(/not a page of this plugin/);
      // After unregistering its page via setPages([]), closePage refuses the old id.
      await dispatchApiCall(paged, 'ui.setPages', [[]]);
      await expect(dispatchApiCall(paged, 'ui.closePage', ['loader'])).rejects.toThrow(/not a page of this plugin/);
      expect(closed).toEqual([]);
    });

    it('closes at most 10 pages a minute, open or not', async () => {
      const busy = plugin({ id: 'cp1', permissions: ['ui:app-page'] });
      await dispatchApiCall(busy, 'ui.setPages', [[{ id: 'loader', title: 'Loader' }]]);
      for (let i = 0; i < 10; i++) await dispatchApiCall(busy, 'ui.closePage', ['loader']);
      onPageClose((pluginId, pageId) => { closed.push([pluginId, pageId]); });
      await expect(dispatchApiCall(busy, 'ui.closePage', ['loader'])).rejects.toThrow(/a minute/);
      expect(closed).toEqual([]);
    });

    it('refuses invalid or hostile pageId arguments without calling toString', async () => {
      onPageClose((pluginId, pageId) => { closed.push([pluginId, pageId]); });
      const throwing = { toString() { throw new Error('boom'); } };
      for (const bad of [undefined, null, '', 42, {}, [], throwing]) {
        await expect(dispatchApiCall(paged, 'ui.closePage', [bad])).rejects.toThrow(/non-empty string/);
      }
      for (const proto of ['__proto__', 'constructor', 'toString', 'x'.repeat(200)]) {
        await expect(dispatchApiCall(paged, 'ui.closePage', [proto])).rejects.toThrow(/not a page of this plugin/);
      }
      expect(closed).toEqual([]);
    });
  });

  describe('ui.openCalendar', () => {
    const seen: string[] = [];
    beforeEach(() => {
      resetPageNavigation();
      seen.length = 0;
      useSettingsStore.setState({ enableCalendarTasks: true });
      useCalendarStore.setState({ viewMode: 'month' });
    });

    it('opens the task view: the calendar\'s view set, the tab moved to its permalink', async () => {
      onPageNavigation((href) => { seen.push(href); });
      await expect(dispatchApiCall(plugin({ id: 'tv1', permissions: ['ui:tasks'] }), 'ui.openCalendar', [{ view: 'tasks' }])).resolves.toBe(true);
      expect(useCalendarStore.getState().viewMode).toBe('tasks');
      await expect(dispatchApiCall(plugin({ id: 'tv1', permissions: ['calendar:read'] }), 'ui.openCalendar', [{ view: 'week' }])).resolves.toBe(true);
      expect(seen).toEqual(['/calendar/tasks', '/calendar/week']);
    });

    it('needs the view\'s permission and refuses any other view', async () => {
      onPageNavigation((href) => { seen.push(href); });
      await expect(dispatchApiCall(plugin({ id: 'tv2', permissions: ['calendar:read'] }), 'ui.openCalendar', [{ view: 'tasks' }])).rejects.toThrow(/lacks permission/);
      await expect(dispatchApiCall(plugin({ id: 'tv2', permissions: ['ui:tasks'] }), 'ui.openCalendar', [{ view: 'month' }])).rejects.toThrow(/lacks permission/);
      await expect(dispatchApiCall(plugin({ id: 'tv2', permissions: ['ui:tasks'] }), 'ui.openCalendar', [{ view: 'settings' }])).rejects.toThrow(/view must be one of/);
      await expect(dispatchApiCall(plugin({ id: 'tv2', permissions: ['ui:tasks'] }), 'ui.openCalendar', [{ view: 'tasks', date: 'x' }])).rejects.toThrow(/unknown property/);
      expect(seen).toEqual([]);
      expect(useCalendarStore.getState().viewMode).toBe('month');
    });

    it('answers false while nothing can move the tab or the user has tasks off', async () => {
      const tasky = plugin({ id: 'tv3', permissions: ['ui:tasks'] });
      await expect(dispatchApiCall(tasky, 'ui.openCalendar', [{ view: 'tasks' }])).resolves.toBe(false);
      onPageNavigation((href) => { seen.push(href); });
      useSettingsStore.setState({ enableCalendarTasks: false });
      await expect(dispatchApiCall(tasky, 'ui.openCalendar', [{ view: 'tasks' }])).resolves.toBe(false);
      expect(seen).toEqual([]);
      expect(useCalendarStore.getState().viewMode).toBe('month');
    });

    it('moves the tab at most 10 times a minute', async () => {
      onPageNavigation((href) => { seen.push(href); });
      const busy = plugin({ id: 'tv4', permissions: ['ui:tasks'] });
      for (let i = 0; i < 10; i++) await dispatchApiCall(busy, 'ui.openCalendar', [{ view: 'tasks' }]);
      await expect(dispatchApiCall(busy, 'ui.openCalendar', [{ view: 'tasks' }])).rejects.toThrow(/a minute/);
      expect(seen).toHaveLength(10);
    });
  });
});

describe('proxy.fetch', () => {
  const proxied = plugin({
    permissions: ['http:proxy'],
    credentials: { cloud: { label: 'Nextcloud', scope: 'user', inject: { type: 'basic' } } },
  });

  it('sends the request to the server proxy and returns the answer', async () => {
    apiFetch.mockResolvedValue(new Response('{"ok":1}', { status: 200, headers: { 'content-type': 'application/json' } }));

    const res = await dispatchApiCall(proxied, 'proxy.fetch', ['cloud', 'https://cloud.example.org/ocs/v2.php/cloud/user', {
      method: 'GET', headers: { 'OCS-APIRequest': 'true' }, responseType: 'json',
    }]);

    expect(res).toMatchObject({ status: 200, ok: true, body: { ok: 1 } });
    const [url, init] = apiFetch.mock.calls[0];
    expect(url).toBe('/api/plugin-proxy?plugin=p1&credential=cloud&url=https%3A%2F%2Fcloud.example.org%2Focs%2Fv2.php%2Fcloud%2Fuser');
    expect(init.headers).toMatchObject({ 'OCS-APIRequest': 'true', 'x-bulwark-method': 'GET' });
  });

  it('refuses a credential the manifest does not declare, and plugins without http:proxy', async () => {
    await expect(dispatchApiCall(proxied, 'proxy.fetch', ['other', 'https://a.example', {}])).rejects.toThrow(/declares no credential/);
    await expect(dispatchApiCall({ ...proxied, permissions: [] }, 'proxy.fetch', ['cloud', 'https://a.example', {}])).rejects.toThrow(/lacks permission/);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('tells the plugin when the proxy itself refused', async () => {
    apiFetch.mockResolvedValue(new Response('{"error":"Too many requests","code":"rate_limited"}', {
      status: 429, headers: { 'content-type': 'application/json', 'x-bulwark-proxy-error': 'rate_limited' },
    }));

    const res = await dispatchApiCall(proxied, 'proxy.fetch', ['cloud', 'https://cloud.example.org/x', {}]);

    expect(res).toMatchObject({ status: 429, ok: false, proxyError: 'rate_limited', body: 'Too many requests' });
  });

  it('streams the answer to a request with a body (an AI reply), through fetch', async () => {
    apiFetch.mockResolvedValue(new Response(new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode('data: hi')); c.close(); },
    }), { status: 200 }));
    const sent: Parameters<StreamSink['sendStream']>[0][] = [];
    const sink: StreamSink = { sendStream: (m) => { sent.push(m); } };

    await dispatchApiCall(proxied, 'proxy.fetch', ['cloud', 'https://cloud.example.org/x', { method: 'POST', body: '{"stream":true}', responseType: 'stream', streamId: 'abc124' }], { sink });
    await vi.waitFor(() => expect(sent.at(-1)?.type).toBe('stream-end'));

    expect(apiFetch).toHaveBeenCalled();
    expect(sent.some((m) => m.type === 'stream-chunk')).toBe(true);
  });

  it('streams a large answer to the iframe in chunks', async () => {
    const encoder = new TextEncoder();
    apiFetch.mockResolvedValue(new Response(new ReadableStream({
      start(c) { c.enqueue(encoder.encode('data: one\n\n')); c.enqueue(encoder.encode('data: two\n\n')); c.close(); },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    const sent: Parameters<StreamSink['sendStream']>[0][] = [];
    const sink: StreamSink = { sendStream: (m) => { sent.push(m); } };

    const res = await dispatchApiCall(proxied, 'proxy.fetch', ['cloud', 'https://cloud.example.org/x', { responseType: 'stream', streamId: 'abc123' }], { sink });
    await vi.waitFor(() => expect(sent.at(-1)?.type).toBe('stream-end'));

    expect(res).toMatchObject({ status: 200, ok: true });
    const text = sent.filter((m) => m.type === 'stream-chunk').map((m) => new TextDecoder().decode((m as { chunk: ArrayBuffer }).chunk)).join('');
    expect(text).toBe('data: one\n\ndata: two\n\n');
  });
});

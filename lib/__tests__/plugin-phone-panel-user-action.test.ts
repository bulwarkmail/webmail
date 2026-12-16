/**
 * On a phone a plugin's panel and its custom dialogs cover the whole screen,
 * so a plugin may open one only right after the user acted on it: a click or
 * key in one of its frames, a click on one of its actions, notices or rows,
 * or one of its shortcuts. On a desktop nothing changes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';
import { UI_METHODS } from '../plugin-sandbox/host-api-ui';
import { onPanelRequest, resetPanelRequests } from '../plugin-sandbox/panel-requests';
import { runPluginAction, setActionDispatcher } from '../plugin-sandbox/actions';
import { USER_ACTION_MS, noteUserAction, resetUserActions } from '../plugin-sandbox/user-actions';
import { apiErrorFields } from '../plugin-sandbox/api-errors';
import { useUIStore } from '@/stores/ui-store';
import { createSlotInstance } from '../plugin-sandbox/host-bridge';

const plugin: InstalledPlugin = {
  id: 'notes', name: 'Notes', version: '1.0.0', author: '', description: '', type: 'ui-extension',
  permissions: ['ui:side-panel'], grantedPermissions: ['ui:side-panel'], entrypoint: 'index.js', enabled: true, status: 'running', settings: {},
};
const setPanel = (mode: string) => UI_METHODS['ui.setPanel'].run(plugin, ['app-side-panel', mode], undefined);
const phone = (on: boolean) => useUIStore.setState({ isMobile: on, isCompact: false });

let activation: { isActive: boolean } | undefined;
beforeEach(() => {
  resetUserActions();
  onPanelRequest((r) => (r.slot === 'app-side-panel' ? r.mode !== 'close' : null));
  activation = { isActive: true };
  Object.defineProperty(navigator, 'userActivation', { configurable: true, get: () => activation });
});
afterEach(() => {
  resetPanelRequests();
  phone(false);
  vi.useRealTimers();
  delete (navigator as unknown as { userActivation?: unknown }).userActivation;
});

describe('a plugin opening its panel on a phone', () => {
  it('is refused when the user did nothing with the plugin, with a code the plugin can check', () => {
    phone(true);
    let thrown: unknown;
    try { setPanel('open'); } catch (err) { thrown = err; }
    expect(thrown).toBeInstanceOf(Error);
    expect(apiErrorFields(thrown)).toMatchObject({ errorName: 'UserActionRequiredError', errorCode: 'user_action_required' });
    expect(() => setPanel('toggle')).toThrow(/whole screen/);
  });

  it('works right after a click on one of its actions', async () => {
    phone(true);
    setActionDispatcher(async () => { expect(setPanel('open')).toBe(true); });
    await runPluginAction('notes', 'reader-actions', 'open-notes', {});
    expect.assertions(1);
  });

  it("counts a click in one of the plugin's frames, as its runtime reports it", async () => {
    phone(true);
    const frame = createSlotInstance({ plugin, slot: 'app-side-panel', code: '', locale: 'en', tier: 'untrusted', extraProps: {}, hostContainer: document.body, onResize: () => {} });
    const channel = new MessageChannel();
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'sandbox-ready' }, origin: 'null', source: frame.iframe.contentWindow, ports: [channel.port2] }));
    // Activity alone (a scroll) doesn't count.
    channel.port1.postMessage(null);
    await new Promise((r) => setTimeout(r, 20));
    expect(() => setPanel('open')).toThrow(/whole screen/);
    channel.port1.postMessage('acted');
    await vi.waitFor(() => expect(setPanel('open')).toBe(true));
    frame.destroy();
    channel.port1.close();
  });

  it('works right after a click in one of its frames, and no longer after the window', () => {
    vi.useFakeTimers();
    phone(true);
    noteUserAction('notes');
    expect(setPanel('open')).toBe(true);
    vi.advanceTimersByTime(USER_ACTION_MS + 1);
    expect(() => setPanel('open')).toThrow(/whole screen/);
  });

  it("is refused when the page has no user activation, whatever the plugin's frame said", () => {
    phone(true);
    noteUserAction('notes');
    activation = { isActive: false };
    expect(() => setPanel('open')).toThrow(/whole screen/);
  });

  it('may always close it', () => {
    phone(true);
    expect(setPanel('close')).toBe(false);
  });

  it('is not limited on a desktop', () => {
    phone(false);
    expect(setPanel('open')).toBe(true);
  });

  it("refuses a custom dialog that would cover the phone's screen", async () => {
    phone(true);
    await expect(Promise.resolve().then(() => UI_METHODS['ui.openDialog'].run(plugin, [{ slot: 'plugin-dialog' }], undefined))).rejects.toThrow(/ui.openDialog.*whole screen/);
  });
});

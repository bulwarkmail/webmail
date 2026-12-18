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
import { ACTION_REPORT_GRACE_MS, USER_ACTION_MS, noteUserAction, resetUserActions } from '../plugin-sandbox/user-actions';
import { apiErrorFields } from '../plugin-sandbox/api-errors';
import { useUIStore } from '@/stores/ui-store';
import { createSlotInstance } from '../plugin-sandbox/host-bridge';

const plugin: InstalledPlugin = {
  id: 'notes', name: 'Notes', version: '1.0.0', author: '', description: '', type: 'ui-extension',
  permissions: ['ui:side-panel'], grantedPermissions: ['ui:side-panel'], entrypoint: 'index.js', enabled: true, status: 'running', settings: {},
};
const setPanel = (mode: string) => UI_METHODS['ui.setPanel'].run(plugin, ['app-side-panel', mode], undefined);
const phone = (on: boolean) => useUIStore.setState({ isMobile: on, isCompact: false });

/** A refusal comes once the host has waited a moment for a late report of the tap: on fake timers. */
async function refusedOnFakeTimers(started: unknown, message: RegExp): Promise<unknown> {
  const call = Promise.resolve(started);
  const outcome = call.then(() => null, (err: unknown) => err);
  await vi.advanceTimersByTimeAsync(ACTION_REPORT_GRACE_MS + 1);
  const err = await outcome;
  expect(err).toBeInstanceOf(Error);
  expect((err as Error).message).toMatch(message);
  return err;
}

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
  it('is refused when the user did nothing with the plugin, with a code the plugin can check', async () => {
    vi.useFakeTimers();
    phone(true);
    const thrown = await refusedOnFakeTimers(setPanel('open'), /whole screen/);
    expect(apiErrorFields(thrown)).toMatchObject({ errorName: 'UserActionRequiredError', errorCode: 'user_action_required' });
    await refusedOnFakeTimers(setPanel('toggle'), /whole screen/);
  });

  it('works right after a click on one of its actions', async () => {
    phone(true);
    setActionDispatcher(async () => { expect(await setPanel('open')).toBe(true); });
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
    await expect(setPanel('open')).rejects.toThrow(/whole screen/);
    channel.port1.postMessage('acted');
    await vi.waitFor(async () => expect(await setPanel('open')).toBe(true));
    frame.destroy();
    channel.port1.close();
  });

  it('works right after a click in one of its frames, and no longer after the window', async () => {
    vi.useFakeTimers();
    phone(true);
    noteUserAction('notes');
    expect(await setPanel('open')).toBe(true);
    vi.advanceTimersByTime(USER_ACTION_MS + 1);
    const refused = expect(setPanel('open')).rejects.toThrow(/whole screen/);
    await vi.advanceTimersByTimeAsync(ACTION_REPORT_GRACE_MS + 1);
    await refused;
  });

  it("waits a moment for the frame's report of the tap that made the plugin ask, which can come second", async () => {
    phone(true);
    // The plugin's call arrives first; the runtime's word about the tap a few milliseconds later.
    const opening = setPanel('open');
    setTimeout(() => noteUserAction('notes'), 30);
    expect(await opening).toBe(true);
  });

  it("is refused when the page has no user activation, whatever the plugin's frame said", async () => {
    vi.useFakeTimers();
    phone(true);
    noteUserAction('notes');
    activation = { isActive: false };
    await refusedOnFakeTimers(setPanel('open'), /whole screen/);
  });

  it('may always close it', async () => {
    phone(true);
    expect(await setPanel('close')).toBe(false);
  });

  it('is not limited on a desktop', async () => {
    phone(false);
    expect(await setPanel('open')).toBe(true);
  });

  it("refuses a custom dialog that would cover the phone's screen", async () => {
    vi.useFakeTimers();
    phone(true);
    await refusedOnFakeTimers(Promise.resolve().then(() => UI_METHODS['ui.openDialog'].run(plugin, [{ slot: 'plugin-dialog' }], undefined)), /ui.openDialog.*whole screen/);
  });
});

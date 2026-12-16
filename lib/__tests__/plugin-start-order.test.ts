/**
 * Plugins with a part on every page start first, a few at a time; plugins
 * needed only around a message start when one opens or the page is idle.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { START_STEP_MS, startNeed, startPlugins } from '../plugin-sandbox/start-order';
import { rememberDeclaredHooks } from '../plugin-send-guards';
import { SLOT_OFFERS_PREFIX } from '../plugin-sandbox/host-keys';

const plugin = (id: string) => ({ id, version: '1.0.0', bundleHash: 'H1' });
function lastStart(id: string, slots: string[], hooks: string[]) {
  localStorage.setItem(SLOT_OFFERS_PREFIX + id, JSON.stringify({ hash: 'h1', slots: slots.map((name) => ({ name, order: 100, hasShouldShow: false })) }));
  rememberDeclaredHooks(plugin(id), 'h1', hooks);
}

beforeEach(() => localStorage.clear());

describe('when a plugin starts', () => {
  it('with the app the first time, before anything is known of it', () => {
    expect(startNeed(plugin('new'))).toBe('app');
  });

  it('first, when it has a part on every page', () => {
    lastStart('rows', ['sidebar-section', 'email-banner'], []);
    expect(startNeed(plugin('rows'))).toBe('page');
  });

  it('with the app, when it hooks into the list, new mail or sending', () => {
    lastStart('guard', ['email-banner'], ['onBeforeEmailSend']);
    lastStart('newmail', ['email-banner'], ['onNewEmailReceived', 'onEmailOpen']);
    expect(startNeed(plugin('guard'))).toBe('app');
    expect(startNeed(plugin('newmail'))).toBe('app');
  });

  it('on demand, when it only draws around a message and listens to its opening', () => {
    lastStart('banner', ['email-banner', 'composer-below-body', 'calendar-event-detail'], ['onEmailOpen', 'onAction', 'shortcut:go']);
    expect(startNeed(plugin('banner'))).toBe('demand');
  });

  it('with the app again once its bundle changed', () => {
    lastStart('banner', ['email-banner'], ['onEmailOpen']);
    expect(startNeed({ ...plugin('banner'), bundleHash: 'H2' })).toBe('app');
  });
});

describe('startPlugins', () => {
  it('starts each plugin once, in order, a few at a time', async () => {
    const started: string[] = [];
    const release = new Map<string, () => void>();
    const done = startPlugins(['a', 'b', 'c'], (id) => new Promise<void>((resolve) => { started.push(id); release.set(id, resolve); }), 2);
    await new Promise((r) => setTimeout(r, 10));
    expect(started).toEqual(['a', 'b']);
    release.get('a')!();
    await new Promise((r) => setTimeout(r, 10));
    expect(started).toEqual(['a', 'b', 'c']);
    release.get('b')!();
    release.get('c')!();
    await done;
  });

  it('goes on after a while when a start hangs', async () => {
    const started: string[] = [];
    const done = startPlugins(['hang', 'next'], (id) => { started.push(id); return id === 'hang' ? new Promise<void>(() => {}) : Promise.resolve(); }, 1);
    await new Promise((r) => setTimeout(r, START_STEP_MS + 100));
    expect(started).toEqual(['hang', 'next']);
    void done;
  });
});

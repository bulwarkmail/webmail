/**
 * Plugins with a part on every page start first, a few at a time; plugins
 * needed only around a message start when one opens or the page is idle.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { START_STEP_MS, byNoticesLately, startNeed, startPlugins } from '../plugin-sandbox/start-order';
import { useAccountStore } from '@/stores/account-store';
import { hostOnlyPluginKey } from '../plugin-sandbox/storage-scope';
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
    lastStart('guard', ['composer-below-body'], ['onBeforeEmailSend']);
    lastStart('newmail', [], ['onNewEmailReceived', 'onEmailOpen']);
    expect(startNeed(plugin('guard'))).toBe('app');
    expect(startNeed(plugin('newmail'))).toBe('app');
  });

  it('on demand, when it only draws around a draft or an event and listens to a message opening', () => {
    lastStart('banner', ['composer-below-body', 'calendar-event-detail'], ['onEmailOpen', 'onAction', 'shortcut:go']);
    expect(startNeed(plugin('banner'))).toBe('demand');
  });

  // The first message opened after a reload paid for the start of every
  // plugin that draws in the reader: their notices came 0.6-1.7 s after the
  // body on a phone.
  it('right after the list when it draws in the reader', () => {
    lastStart('slot', ['email-banner'], ['onEmailOpen']);
    lastStart('notices', [], ['onReaderNotices']);
    lastStart('rows', [], ['onEmailDetailRows', 'onEmailOpen']);
    expect(startNeed(plugin('slot'))).toBe('reader');
    expect(startNeed(plugin('notices'))).toBe('reader');
    expect(startNeed(plugin('rows'))).toBe('reader');
  });

  it('among those, the one that gave notices for the most messages lately first', () => {
    useAccountStore.setState({ activeAccountId: 'acc-1' });
    const record = (id: string, count: number) => localStorage.setItem(hostOnlyPluginKey(id, 'acc-1', 'reader-notices'),
      JSON.stringify({ hash: 'h1', messages: Array.from({ length: count }, (_, i) => [`/m${i}`, [{ id: 'n', tone: 'info', title: 't', actions: [] }]]) }));
    record('few', 1);
    record('many', 5);
    expect(byNoticesLately([plugin('none'), plugin('few'), plugin('many')]).map((p) => p.id)).toEqual(['many', 'few', 'none']);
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
    vi.useFakeTimers();
    try {
      const started: string[] = [];
      const done = startPlugins(['hang', 'next'], (id) => { started.push(id); return id === 'hang' ? new Promise<void>(() => {}) : Promise.resolve(); }, 1);
      await vi.advanceTimersByTimeAsync(START_STEP_MS - 1);
      expect(started).toEqual(['hang']);
      await vi.advanceTimersByTimeAsync(1);
      expect(started).toEqual(['hang', 'next']);
      void done;
    } finally {
      vi.useRealTimers();
    }
  });
});

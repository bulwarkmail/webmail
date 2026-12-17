import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { emailHooks } from '@/lib/plugin-hooks';
import { deregister as deregisterActive, register as registerActive } from '@/lib/plugin-sandbox/registry';
import { setActionDispatcher } from '@/lib/plugin-sandbox/actions';
import { askReaderNotices, checkReaderNotices, flushStoredReaderNotices, readerMessageKey, readerNoticesFor, readerNoticesWanted, resetReaderNotices, setReaderNotices } from '@/lib/plugin-sandbox/reader-notices';
import { dispatchApiCall } from '@/lib/plugin-sandbox/host-api';
import { emailToReadView } from '@/lib/plugin-projection';
import { PluginReaderNotices, SETTLE_AFTER_INPUT_MS } from '../plugin-reader-notices';
import React from 'react';
import { clearPluginStorageForAccount } from '@/lib/plugin-sandbox/storage-scope';
import { useAccountStore } from '@/stores/account-store';

vi.mock('@/stores/toast-store', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

describe('what plugins hand over and how it is drawn', () => {
  function plugin(id: string, permissions: string[]): InstalledPlugin {
    return {
      id, name: `Plugin ${id}`, version: '1.0.0', author: 't', description: '', type: 'hook',
      permissions: permissions as InstalledPlugin['permissions'], grantedPermissions: permissions as InstalledPlugin['permissions'],
      entrypoint: 'index.js', enabled: true, status: 'running', settings: {}, managed: true,
    };
  }

  function activate(id: string, permissions: string[]) {
    registerActive({ plugin: plugin(id, permissions), code: '', tier: 'untrusted', background: {}, slotOffers: [], hookDisposables: [] } as never);
  }

  const email = {
    id: 'm1', threadId: 't1', mailboxIds: { inbox: true }, keywords: {}, subject: 'Invoice', receivedAt: '2026-12-01T00:00:00Z',
    from: [{ name: 'A', email: 'a@example.com' }], to: [], preview: '', hasAttachment: false, size: 1,
    bodyValues: { '1': { value: 'Hallo' } }, textBody: [{ partId: '1', type: 'text/plain' }],
  } as unknown as Email;

  // The reader asks once the body has been drawn (a frame and an idle moment later).
  const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 60)); });

  describe('reader notices: what a plugin may hand over', () => {
    it('keeps plain text, caps counts and lengths, drops bad entries', () => {
      const notices = checkReaderNotices([
        { id: 'a', tone: 'warning', title: 'Line‮one\nstill one', text: '<b>x</b>\n\n\n\nsecond', icon: 'alert-triangle', actions: [
          { id: 'open', label: 'Open' }, { id: 'go', label: 'Go', primary: true }, { id: 'dismiss', label: 'mine' }, { id: 'x y', label: 'bad' }, { id: 'c', label: 'C' }, { id: 'd', label: 'D' },
        ] },
        { id: 'a', title: 'duplicate id' },
        { id: 'b', tone: 'purple', icon: '<svg>', text: 'x'.repeat(2000) },
        { id: 'c' },
        { id: 'd', title: 'four' },
        { id: 'e', title: 'five' },
      ]);
      expect(notices.map((n) => n.id)).toEqual(['a', 'b', 'd']);
      const [a, b] = notices;
      expect(a.title).toBe('Line one still one');
      expect(a.text).toBe('<b>x</b>\n\nsecond');
      expect(a.actions.map((x) => x.id)).toEqual(['go', 'open', 'c']);
      expect(b.tone).toBe('info');
      expect(b.icon).toBeUndefined();
      expect(b.text!.length).toBe(600);
      expect(() => checkReaderNotices('nope')).toThrow(/list/);
    });
  });

  describe('reader notices: asked per message, drawn by the host', () => {
    let clicks: unknown[][];
    beforeEach(() => {
      clicks = [];
      setActionDispatcher(async (...args) => { clicks.push(args); });
    });
    afterEach(() => {
      deregisterActive('p1');
      deregisterActive('p2');
      resetReaderNotices();
      setActionDispatcher(null);
    });

    it('is not wanted while no plugin gives notices', () => {
      expect(readerNoticesWanted()).toBe(false);
      expect(render(<PluginReaderNotices email={email} />).container.innerHTML).toBe('');
    });

    it('draws each plugin\'s answer, warnings first, only for plugins that may draw in the reader', async () => {
      activate('p1', ['email:read', 'ui:email-banner']);
      activate('p2', ['email:read']);
      const d1 = emailHooks.onReaderNotices.register('p1', (_: unknown, { email: view }: { email: { subject: string } }) => [
        { id: 'inv', title: `Invoice in ${view.subject}`, actions: [{ id: 'show', label: 'Show invoice' }] },
        { id: 'warn', tone: 'warning', title: 'Unsigned' },
      ]);
      const d2 = emailHooks.onReaderNotices.register('p2', () => [{ id: 'x', title: 'Not allowed to draw' }]);
      expect(readerNoticesWanted()).toBe(true);
      render(<PluginReaderNotices email={email} />);
      await flush();
      const rows = [...document.querySelectorAll('[data-plugin-notice]')].map((el) => el.getAttribute('data-plugin-notice'));
      expect(rows).toEqual(['p1:warn', 'p1:inv']);
      expect(screen.getByText('Invoice in Invoice')).toBeTruthy();
      expect(screen.queryByText('Not allowed to draw')).toBeNull();

      fireEvent.click(screen.getByText('Show invoice'));
      expect(clicks).toEqual([['p1', 'reader-notices', 'show', { emailId: 'm1', noticeId: 'inv' }]]);
      d1.dispose();
      d2.dispose();
    });

    it('updates in place through the API and paints the last answer at once on the next open', async () => {
      activate('p1', ['email:read', 'ui:email-banner']);
      await dispatchApiCall(plugin('p1', ['email:read', 'ui:email-banner']), 'ui.setReaderNotices', [{ id: 'm1' }, [{ id: 'tr', busy: true, text: 'Translating…' }]]);
      const { unmount } = render(<PluginReaderNotices email={email} />);
      expect(screen.getByText('Translating…')).toBeTruthy();
      await act(async () => {
        await dispatchApiCall(plugin('p1', ['email:read', 'ui:email-banner']), 'ui.setReaderNotices', [{ id: 'm1' }, [{ id: 'tr', text: 'Hello', dismissible: true }]]);
      });
      expect(screen.queryByText('Translating…')).toBeNull();
      expect(screen.getByText('Hello')).toBeTruthy();
      unmount();
      // Reopened: drawn on the first render, before any plugin answers.
      render(<PluginReaderNotices email={email} />);
      expect(screen.getByText('Hello')).toBeTruthy();
      fireEvent.click(screen.getByLabelText('dismiss'));
      expect(screen.queryByText('Hello')).toBeNull();
      expect(clicks[0]).toEqual(['p1', 'reader-notices', 'dismiss', { emailId: 'm1', noticeId: 'tr' }]);
    });

    it('needs ui:email-banner for the API and drops a stopped plugin\'s notices', async () => {
      await expect(dispatchApiCall(plugin('p1', ['email:read']), 'ui.setReaderNotices', [{ id: 'm1' }, []])).rejects.toThrow(/lacks permission/);
      activate('p1', ['email:read', 'ui:email-banner']);
      setReaderNotices('p1', { id: 'm1' }, [{ id: 'n', title: 'Here' }]);
      const key = readerMessageKey('m1');
      expect(readerNoticesFor(key)).toHaveLength(1);
      deregisterActive('p1');
      expect(readerNoticesFor(key)).toHaveLength(0);
    });

    it('holds asks while an answer is on its way and then asks once more with the newest view', async () => {
      activate('p1', ['email:read', 'ui:email-banner']);
      const handler = vi.fn((_: unknown, { email: view }: { email: { subject: string } }) => [{ id: 'n', title: view.subject }]);
      const d = emailHooks.onReaderNotices.register('p1', handler);
      const key = readerMessageKey('m1');
      askReaderNotices(key, () => emailToReadView(email));
      askReaderNotices(key, () => emailToReadView({ ...email, subject: 'second' }));
      askReaderNotices(key, () => emailToReadView({ ...email, subject: 'third' }));
      await flush();
      await flush();
      expect(handler).toHaveBeenCalledTimes(2);
      expect(readerNoticesFor(key).map((n) => n.title)).toEqual(['third']);
      d.dispose();
    });

    it('shows the notice of a plugin that needs the headers when they come while the first ask runs (phone reader)', async () => {
      activate('p1', ['email:read', 'ui:email-banner']);
      // The list's copy has no headers; the plugin answers it after a while.
      const d = emailHooks.onReaderNotices.register('p1', async (_: unknown, { email: view }: { email: { headers?: Record<string, string> } }) => {
        await new Promise((r) => setTimeout(r, 20));
        return view.headers?.Date ? [{ id: 'tz', title: 'Sent at 23:40 their time' }] : [];
      });
      const listCopy = { ...email, bodyValues: undefined, textBody: undefined } as unknown as Email;
      const full = { ...email, headers: { Date: 'Mon, 1 Dec 2026 23:40:00 -0500' } } as unknown as Email;
      const { rerender } = render(<PluginReaderNotices email={listCopy} />);
      rerender(<PluginReaderNotices email={full} />);
      await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
      expect(screen.getByText('Sent at 23:40 their time')).toBeTruthy();
      d.dispose();
    });

    it('tells the plugin the device the reader is laid out for, and asks again when it changes', async () => {
      activate('p1', ['email:read', 'ui:email-banner']);
      const seen: string[] = [];
      // A notice only on phones, where the plugin's side panel isn't beside the message.
      const d = emailHooks.onReaderNotices.register('p1', (_: unknown, { deviceType }: { deviceType: string }) => {
        seen.push(deviceType);
        return deviceType === 'mobile' ? [{ id: 'ask', title: 'Ask about this message' }] : [];
      });
      const { useUIStore } = await import('@/stores/ui-store');
      const before = useUIStore.getState();
      act(() => { useUIStore.setState({ isMobile: false, isCompact: false }); });
      try {
        render(<PluginReaderNotices email={email} />);
        await flush();
        expect(seen).toEqual(['desktop']);
        expect(screen.queryByText('Ask about this message')).toBeNull();
        act(() => { useUIStore.setState({ isMobile: true, isCompact: true }); });
        await flush();
        expect(seen).toEqual(['desktop', 'mobile']);
        expect(screen.getByText('Ask about this message')).toBeTruthy();
      } finally {
        act(() => { useUIStore.setState({ isMobile: before.isMobile, isCompact: before.isCompact }); });
        d.dispose();
      }
    });

    it('asks a plugin that started while an answer was on its way once that answer is in', async () => {
      activate('p1', ['email:read', 'ui:email-banner']);
      activate('p2', ['email:read', 'ui:email-banner']);
      let answerSlow: (v: unknown) => void = () => {};
      const slow = vi.fn(() => new Promise((r) => { answerSlow = r; }));
      const d1 = emailHooks.onReaderNotices.register('p1', slow);
      const key = readerMessageKey('m1');
      askReaderNotices(key, () => emailToReadView(email));
      // p2 starts while p1 still thinks; the reader asks again.
      const late = vi.fn(() => [{ id: 'parcel', title: 'Parcel on its way' }]);
      const d2 = emailHooks.onReaderNotices.register('p2', late);
      askReaderNotices(key, () => emailToReadView(email));
      await flush();
      expect(late).not.toHaveBeenCalled();
      answerSlow([{ id: 'slow', title: 'Slow one' }]);
      await flush();
      expect(late).toHaveBeenCalledTimes(1);
      expect(readerNoticesFor(key).map((n) => n.title)).toEqual(['Slow one', 'Parcel on its way']);
      d1.dispose();
      d2.dispose();
    });
  });
});

describe('naming the plugin', () => {
  // A plugin's reader notice sits in the same block as the reader's own
  // security notices and used to look exactly like one: a plugin could say
  // "Signature verified" with a check in the success tone, with nothing on
  // screen naming it. Every plugin notice now names its plugin (tooltip and
  // accessible name), and one that states a verdict carries the plugin mark,
  // which the reader's own notices never have.

  const plugin = {
    id: 'p1', name: 'Mail Checker', version: '1.0.0', author: 't', description: '', type: 'hook',
    permissions: ['ui:email-banner'], grantedPermissions: ['ui:email-banner'],
    entrypoint: 'index.js', enabled: true, status: 'running', settings: {}, managed: true,
  } as unknown as InstalledPlugin;

  const email = {
    id: 'm1', threadId: 't1', mailboxIds: { inbox: true }, keywords: {}, subject: 'Invoice', receivedAt: '2026-12-01T00:00:00Z',
    from: [{ name: 'A', email: 'a@example.com' }], to: [], preview: '', hasAttachment: false, size: 1,
  } as unknown as Email;

  afterEach(() => {
    deregisterActive('p1');
    deregisterActive('p2');
    resetReaderNotices();
  });

  describe('plugin reader notices', () => {
    it('name their plugin, and carry its mark when they state a verdict', () => {
      registerActive({ plugin, code: '', tier: 'untrusted', background: {}, slotOffers: [], hookDisposables: [] } as never);
      registerActive({ plugin: { ...plugin, id: 'p2', name: 'Scam Alert' }, code: '', tier: 'untrusted', background: {}, slotOffers: [], hookDisposables: [] } as never);
      // At most three notices a plugin per message.
      setReaderNotices('p1', { id: 'm1' }, [
        { id: 'ok', tone: 'success', title: 'Signature verified' },
        { id: 'info', tone: 'info', title: 'Tracking pixels removed' },
        { id: 'plain', tone: 'neutral', text: 'Translated from German' },
      ]);
      setReaderNotices('p2', { id: 'm1' }, [{ id: 'warn', tone: 'warning', title: 'Looks like a known scam' }]);
      const { container } = render(<PluginReaderNotices email={email} />);
      const notice = (key: string) => container.querySelector(`[data-plugin-notice="${key}"]`)!;
      const keys = ['p1:ok', 'p2:warn', 'p1:info', 'p1:plain'];

      for (const key of keys) expect(notice(key), key).not.toBeNull();
      expect(keys.map((key) => notice(key).getAttribute('title'))).toEqual(['Mail Checker', 'Scam Alert', 'Mail Checker', 'Mail Checker']);
      expect(keys.filter((key) => notice(key).querySelector('[data-plugin-mark]'))).toEqual(['p1:ok', 'p2:warn']);
      // Without a title the plugin's name is the accessible name; with one, a label built from both.
      expect(notice('p1:plain').getAttribute('aria-label')).toBe('Mail Checker');
      expect(notice('p1:ok').getAttribute('aria-label')).toBe('notice_label');
    });
  });
});

describe('kept notices and the scroll position', () => {
  // On a phone the plugins answer for a message 0.6-1.7 s after its body is
  // drawn, and their notices pushed the text the user was reading down (CLS
  // 0.465 against 0.153 without plugins, bench 2026-12-17). Now a message seen
  // on an earlier page load paints its notices with the body (kept per account
  // and plugin bundle), and the notices of a new message that come after the
  // user started reading move the reader's scroll position with them.

  function activate(id: string, bundleHash = 'a'.repeat(64)) {
    const plugin = {
      id, name: `Plugin ${id}`, version: '1.0.0', author: 't', description: '', type: 'hook',
      permissions: ['email:read', 'ui:email-banner'], grantedPermissions: ['email:read', 'ui:email-banner'],
      entrypoint: 'index.js', enabled: true, status: 'running', settings: {}, managed: true,
    } as unknown as InstalledPlugin;
    registerActive({ plugin, code: '', tier: 'untrusted', bundleHash, background: {}, slotOffers: [], hookDisposables: [] } as never);
  }

  const email = {
    id: 'm1', threadId: 't1', mailboxIds: { inbox: true }, keywords: {}, subject: 'Parcel', receivedAt: '2026-12-01T00:00:00Z',
    from: [{ name: 'A', email: 'a@example.com' }], to: [], preview: '', hasAttachment: false, size: 1,
    bodyValues: { '1': { value: 'Hallo' } }, textBody: [{ partId: '1', type: 'text/plain' }],
  } as unknown as Email;
  const KEY = readerMessageKey('m1');

  /** What a reload leaves: the account's storage, none of the page's memory. */
  function reload() {
    flushStoredReaderNotices();
    resetReaderNotices();
  }

  beforeEach(() => {
    localStorage.clear();
    resetReaderNotices();
    useAccountStore.setState({ activeAccountId: 'acc-1' });
  });
  afterEach(() => {
    deregisterActive('parcels');
    resetReaderNotices();
  });

  describe('notices kept across page loads', () => {
    it('are drawn with the body of a message seen on an earlier page load', () => {
      activate('parcels');
      setReaderNotices('parcels', { id: 'm1' }, [{ id: 'p', title: 'Parcel on its way' }]);
      reload();
      const { container } = render(<PluginReaderNotices email={email} />);
      expect(container.textContent).toContain('Parcel on its way');
    });

    it('are not drawn for another bundle of the plugin, another account, or after a sign-out', () => {
      activate('parcels');
      setReaderNotices('parcels', { id: 'm1' }, [{ id: 'p', title: 'Parcel on its way' }]);
      reload();
      deregisterActive('parcels');
      activate('parcels', 'b'.repeat(64));
      expect(readerNoticesFor(KEY)).toEqual([]);

      deregisterActive('parcels');
      activate('parcels');
      resetReaderNotices();
      useAccountStore.setState({ activeAccountId: 'acc-2' });
      expect(readerNoticesFor(KEY)).toEqual([]);

      resetReaderNotices();
      useAccountStore.setState({ activeAccountId: 'acc-1' });
      clearPluginStorageForAccount('acc-1');
      expect(readerNoticesFor(KEY)).toEqual([]);
    });

    it('forget a message the plugin no longer has notices for', () => {
      activate('parcels');
      setReaderNotices('parcels', { id: 'm1' }, [{ id: 'p', title: 'Parcel on its way' }]);
      reload();
      expect(readerNoticesFor(KEY)).toHaveLength(1);
      setReaderNotices('parcels', { id: 'm1' }, []);
      reload();
      expect(readerNoticesFor(KEY)).toEqual([]);
    });
  });

  describe('notices of a new message that come after the user started reading', () => {
    let restore: () => void;
    beforeEach(() => {
      const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!;
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
        configurable: true,
        get(this: HTMLElement) { return this.hasAttribute('data-plugin-reader-notices') ? 60 : 0; },
      });
      restore = () => Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height);
    });
    afterEach(() => restore());

    function reader() {
      const view = render(<div data-testid="reader" style={{ overflowY: 'auto' }}><PluginReaderNotices email={email} /><p>Body</p></div>);
      const scroller = view.getByTestId('reader');
      Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 2000 });
      Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 800 });
      let top = 0;
      Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = v; } });
      return scroller;
    }

    it('keep the text where it is', () => {
      activate('parcels');
      const scroller = reader();
      // The click that opened the message lies further back than the settling time.
      fireEvent.pointerDown(document.body);
      const later = performance.now() + SETTLE_AFTER_INPUT_MS + 50;
      const now = vi.spyOn(performance, 'now').mockReturnValue(later);
      try {
        act(() => { setReaderNotices('parcels', { id: 'm1' }, [{ id: 'p', title: 'Parcel on its way' }]); });
        expect(scroller.scrollTop).toBe(60);
      } finally {
        now.mockRestore();
      }
    });

    it('may still push it down right after the click that opened the message', () => {
      activate('parcels');
      const scroller = reader();
      fireEvent.pointerDown(document.body);
      act(() => { setReaderNotices('parcels', { id: 'm1' }, [{ id: 'p', title: 'Parcel on its way' }]); });
      expect(scroller.scrollTop).toBe(0);
    });
  });
});

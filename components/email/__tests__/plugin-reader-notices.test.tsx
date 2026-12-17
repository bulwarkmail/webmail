import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { emailHooks } from '@/lib/plugin-hooks';
import { register as registerActive, deregister as deregisterActive } from '@/lib/plugin-sandbox/registry';
import { setActionDispatcher } from '@/lib/plugin-sandbox/actions';
import {
  askReaderNotices, checkReaderNotices, readerMessageKey, readerNoticesFor, readerNoticesWanted, resetReaderNotices, setReaderNotices,
} from '@/lib/plugin-sandbox/reader-notices';
import { dispatchApiCall } from '@/lib/plugin-sandbox/host-api';
import { emailToReadView } from '@/lib/plugin-projection';
import { PluginReaderNotices } from '../plugin-reader-notices';

vi.mock('@/stores/toast-store', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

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

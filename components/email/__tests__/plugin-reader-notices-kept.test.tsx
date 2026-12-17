// On a phone the plugins answer for a message 0.6-1.7 s after its body is
// drawn, and their notices pushed the text the user was reading down (CLS
// 0.465 against 0.153 without plugins, bench 2026-12-17). Now a message seen
// on an earlier page load paints its notices with the body (kept per account
// and plugin bundle), and the notices of a new message that come after the
// user started reading move the reader's scroll position with them.
import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { register as registerActive, deregister as deregisterActive } from '@/lib/plugin-sandbox/registry';
import {
  flushStoredReaderNotices, readerMessageKey, readerNoticesFor, resetReaderNotices, setReaderNotices,
} from '@/lib/plugin-sandbox/reader-notices';
import { clearPluginStorageForAccount } from '@/lib/plugin-sandbox/storage-scope';
import { useAccountStore } from '@/stores/account-store';
import { PluginReaderNotices, SETTLE_AFTER_INPUT_MS } from '../plugin-reader-notices';

vi.mock('@/stores/toast-store', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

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

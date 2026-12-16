// A plugin's reader notice sits in the same block as the reader's own
// security notices and used to look exactly like one: a plugin could say
// "Signature verified" with a check in the success tone, with nothing on
// screen naming it. Every plugin notice now names its plugin (tooltip and
// accessible name), and one that states a verdict carries the plugin mark,
// which the reader's own notices never have.
import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import type { Email } from '@/lib/jmap/types';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { register as registerActive, deregister as deregisterActive } from '@/lib/plugin-sandbox/registry';
import { resetReaderNotices, setReaderNotices } from '@/lib/plugin-sandbox/reader-notices';
import { PluginReaderNotices } from '../plugin-reader-notices';

vi.mock('@/stores/toast-store', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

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

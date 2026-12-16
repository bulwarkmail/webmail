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
  resetReaderNotices();
});

describe('plugin reader notices', () => {
  it('name their plugin, and carry its mark when they state a verdict', () => {
    registerActive({ plugin, code: '', tier: 'untrusted', background: {}, slotOffers: [], hookDisposables: [] } as never);
    setReaderNotices('p1', { id: 'm1' }, [
      { id: 'ok', tone: 'success', title: 'Signature verified' },
      { id: 'warn', tone: 'warning', title: 'Looks like a known scam' },
      { id: 'info', tone: 'info', title: 'Tracking pixels removed' },
      { id: 'plain', tone: 'neutral', text: 'Translated from German' },
    ]);
    const { container } = render(<PluginReaderNotices email={email} />);
    const notice = (id: string) => container.querySelector(`[data-plugin-notice="p1:${id}"]`)!;

    for (const id of ['ok', 'warn', 'info', 'plain']) {
      expect(notice(id)).not.toBeNull();
      expect(notice(id).getAttribute('title')).toBe('Mail Checker');
    }
    expect(['ok', 'warn', 'info', 'plain'].filter((id) => notice(id).querySelector('[data-plugin-mark]'))).toEqual(['ok', 'warn']);
    // Without a title the plugin's name is the accessible name; with one, a label built from both.
    expect(notice('plain').getAttribute('aria-label')).toBe('Mail Checker');
    expect(notice('ok').getAttribute('aria-label')).toBe('notice_label');
  });
});

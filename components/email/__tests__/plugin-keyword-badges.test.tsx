import { act, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { register as registerActive, deregister as deregisterActive } from '@/lib/plugin-sandbox/registry';
import { dispatchApiCall } from '@/lib/plugin-sandbox/host-api';
import {
  allKeywordBadges, checkKeywordBadges, rememberedKeywordBadgesOf, resetKeywordBadges, settleRememberedKeywordBadges, showRememberedKeywordBadgesOf,
} from '@/lib/plugin-sandbox/keyword-badges';
import { setKnownPlugins } from '@/lib/plugin-sandbox/known-plugins';
import { renderHooks } from '@/lib/plugin-hooks';
import { PluginRowBadges } from '../plugin-row-badges';
import { useAccountStore } from '@/stores/account-store';

vi.mock('@/stores/toast-store', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

function plugin(id: string, permissions = ['ui:message-list']): InstalledPlugin {
  return {
    id, name: id, version: '1.0.0', author: '', description: '', type: 'hook', bundleHash: 'h1', entrypoint: 'index.js',
    permissions: permissions as InstalledPlugin['permissions'], grantedPermissions: permissions as InstalledPlugin['permissions'],
    enabled: true, status: 'running', settings: {}, managed: true,
  };
}
const activate = (p: InstalledPlugin) => registerActive({ plugin: p, code: '', tier: 'untrusted', background: {}, slotOffers: [], hookDisposables: [] } as never);

const row = (keywords: Record<string, boolean>) => ({
  id: 'm1', threadId: 't', mailboxIds: { inbox: true }, keywords, subject: 'S', receivedAt: '2026-12-01T00:00:00Z',
  from: [], to: [], preview: '', hasAttachment: false, size: 1,
}) as unknown as Email;

const BADGES = [
  { keyword: '$EInvoice', label: 'E-invoice', icon: 'file-invoice', tone: 'info' },
  { keyword: '$task', icon: 'checkbox', title: 'Task created', tone: 'success' },
];

afterEach(() => {
  deregisterActive('einv');
  resetKeywordBadges();
  localStorage.clear();
});

describe('keyword badges', () => {
  it('draws a badge for each keyword the message has, without asking the plugin per row', async () => {
    const p = plugin('einv');
    activate(p);
    const hookSize = renderHooks.onEmailListItemRender.size;
    await dispatchApiCall(p, 'ui.setKeywordBadges', [BADGES]);
    const { container, rerender } = render(<PluginRowBadges email={row({ $einvoice: true, $seen: true })} />);
    const shown = [...container.querySelectorAll('[data-plugin-keyword-badge]')];
    expect(shown.map((el) => el.getAttribute('data-plugin-keyword-badge'))).toEqual(['$einvoice']);
    expect(shown[0].textContent).toBe('E-invoice');
    // Drawn as the kit's Badge: its icon (else a dot) in its tone, no box (no pills in the app).
    // Named icons load lazily (components/icons/use-named-icon), so the glyph comes a tick later.
    await waitFor(() => expect(shown[0].querySelector('[data-badge-icon]')).not.toBeNull());
    expect(shown[0].querySelector('[data-badge-icon]')?.getAttribute('class')).toContain('text-info');
    expect(shown[0].className).not.toMatch(/\bborder\b|rounded-full/);
    // No hook was registered to draw it.
    expect(renderHooks.onEmailListItemRender.size).toBe(hookSize);
    rerender(<PluginRowBadges email={row({ $task: true })} />);
    const icon = container.querySelector('[data-plugin-keyword-badge="$task"]')!;
    expect(icon.getAttribute('role')).toBe('img');
    expect(icon.getAttribute('aria-label')).toBe('Task created');
    rerender(<PluginRowBadges email={row({ $seen: true })} />);
    expect(container.innerHTML).toBe('');
  });

  it('refuses bad input and needs ui:message-list', async () => {
    await expect(dispatchApiCall(plugin('einv', []), 'ui.setKeywordBadges', [BADGES])).rejects.toThrow(/lacks permission/);
    expect(() => checkKeywordBadges([{ keyword: 'has space', label: 'x' }])).toThrow(/keyword/);
    expect(() => checkKeywordBadges([{ keyword: '$a' }])).toThrow(/label or an icon/);
    expect(() => checkKeywordBadges([{ keyword: '$a', icon: 'x' }])).toThrow(/title/);
    expect(() => checkKeywordBadges(Array.from({ length: 21 }, (_, i) => ({ keyword: `$k${i}`, label: 'x' })))).toThrow(/at most/);
    const [b] = checkKeywordBadges([{ keyword: '$a', label: 'A\u0007B', tone: 'red', color: '#f00', icon: '<svg/>', title: 't' }]);
    expect(b).toEqual({ keyword: '$a', label: 'A B', tone: 'neutral', title: 't' });
  });

  it('drops badges first given long after the start once the plugin stops', async () => {
    const p = plugin('einv');
    setKnownPlugins([p]);
    try {
      activate(p);
      await dispatchApiCall(p, 'ui.setKeywordBadges', [BADGES]);
      expect(allKeywordBadges()).toHaveLength(2);
      deregisterActive('einv');
      expect(allKeywordBadges()).toHaveLength(0);
    } finally {
      setKnownPlugins([]);
    }
  });

  it('draws the last load\'s badges before the plugin runs, and drops them when it doesn\'t start', async () => {
    // Remembered per account (they are the account's data).
    useAccountStore.setState({ activeAccountId: 'acc-1' });
    const p = plugin('einv');
    activate(p);
    await dispatchApiCall(p, 'ui.setKeywordBadges', [BADGES]);
    deregisterActive('einv');
    expect(allKeywordBadges()).toHaveLength(0);
    showRememberedKeywordBadgesOf([p]);
    const { container } = render(<PluginRowBadges email={row({ $einvoice: true })} />);
    expect(container.querySelector('[data-plugin-keyword-badge="$einvoice"]')).not.toBeNull();
    act(() => { settleRememberedKeywordBadges([{ id: 'einv', status: 'error' }]); });
    expect(container.querySelector('[data-plugin-keyword-badge]')).toBeNull();
    expect(rememberedKeywordBadgesOf({ ...p, bundleHash: 'other' })).toEqual([]);
  });
});

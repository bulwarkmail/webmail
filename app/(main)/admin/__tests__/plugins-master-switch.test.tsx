import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAdminUnsavedStore } from '@/stores/admin-unsaved-store';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => {
  const { createTranslator } = await import('use-intl/core');
  const messages = (await import('@/locales/en/common.json')).default;
  return {
    useTranslations: (namespace?: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }),
    useLocale: () => 'en',
    useFormatter: () => ({ dateTime: (d: Date | string) => String(d), relativeTime: (d: Date | string) => String(d), number: (n: number) => String(n) }),
  };
});

// Usability 2026-11-04, settings-17 and settings-20: the switch that turns
// plugins on for users at all comes first, with a banner while it is off,
// and the switches that depend on it don't look on while it is off.

const calls: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
const routes: Record<string, unknown> = {};
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const raw = init?.body;
    calls.push({ url, method, body: typeof raw === 'string' ? JSON.parse(raw) : {} });
    const data = method === 'GET'
      ? routes[url.split('?')[0]] ?? {}
      : url === '/api/admin/plugins' && method === 'POST' ? { plugin: { name: 'Send Checks' } } : { ok: true };
    return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
  }),
  withBasePath: (p: string) => p,
}));
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../_pages/plugin-approvals-panel', () => ({ PluginApprovalsPanel: () => null }));
vi.mock('../_pages/use-extension-icons', () => ({ useExtensionIcons: () => () => null }));

import { PluginsPage } from '../_pages/plugins';
import { DEFAULT_FEATURE_GATES } from '@/lib/admin/types';

const writes = () => calls.filter((c) => c.method !== 'GET');

beforeEach(() => {
  calls.length = 0;
  routes['/api/admin/plugins'] = [];
});
afterEach(() => {
  useAdminUnsavedStore.setState({ dirty: {}, pendingLeave: null, pendingScope: null });
});

describe('the plugins master switch', () => {
  it('leaves user uploads off unless the admin turns them on', () => {
    expect(DEFAULT_FEATURE_GATES.pluginsUploadEnabled).toBe(false);
  });

  it('comes first, with a banner while plugins are off, and its sub-switches off and disabled', async () => {
    routes['/api/admin/policy'] = { features: { pluginsEnabled: false, pluginsUploadEnabled: true, requirePluginApproval: true }, themePolicy: {} };
    render(<PluginsPage />);
    const banner = await screen.findByTestId('plugins-off-banner');
    // The note has no button of its own; the switch below it is the one control.
    expect(within(banner).queryByRole('button')).toBeNull();
    const headings = screen.getAllByRole('heading').map((h) => h.textContent);
    expect(headings[1]).toBe('Plugins for users');
    await waitFor(() => expect(screen.getAllByRole('switch')[0].getAttribute('aria-checked')).toBe('false'));
    const [, uploads, approval] = screen.getAllByRole('switch');
    expect(uploads.getAttribute('aria-checked')).toBe('false');
    expect(uploads).toBeDisabled();
    expect(approval.getAttribute('aria-checked')).toBe('false');
    expect(approval).toBeDisabled();

    fireEvent.click(screen.getAllByRole('switch')[0]);
    expect(screen.queryByTestId('plugins-off-banner')).toBeNull();
    // The stored values come back once plugins are on.
    expect(uploads.getAttribute('aria-checked')).toBe('true');
    expect(writes()).toEqual([]);
  });

  it('asks to turn plugins on for users after an upload while they are off', async () => {
    routes['/api/admin/policy'] = { features: { pluginsEnabled: false }, themePolicy: {} };
    render(<PluginsPage />);
    await screen.findByTestId('plugins-off-banner');
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'p.zip')] } });
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Turn on plugins for users too?')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(writes()).toContainEqual(
      expect.objectContaining({ url: '/api/admin/policy', method: 'PUT', body: expect.objectContaining({ features: expect.objectContaining({ pluginsEnabled: true }) }) }),
    ));
  });

  it('doesn\'t ask when plugins are on', async () => {
    routes['/api/admin/policy'] = { features: { pluginsEnabled: true }, themePolicy: {} };
    render(<PluginsPage />);
    await waitFor(() => expect(screen.getAllByRole('switch')[0].getAttribute('aria-checked')).toBe('true'));
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'p.zip')] } });
    // The review (it asks for nothing here), then the upload.
    await waitFor(() => expect(writes().map((c) => c.method)).toEqual(['POST', 'POST']));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

// What the admin has to know about plugin signing (/api/admin/plugin-signing):
// a read-only config without PLUGIN_SIGNING_PQ_KEY_FILE leaves the server on
// Ed25519 alone, a broken key file stops installs, and plugins whose signature
// is missing or doesn't match are refused until they are installed again.
describe('the plugin signing notices', () => {
  const ROUTE = '/api/admin/plugin-signing';
  const OK = { state: 'hybrid', sources: { ed25519: 'config', hybrid: 'config' }, refused: [] };
  const SHAPE = { version: '1.2.0', tier: null, permissions: ['email:read'], httpOrigins: [], apiPostPaths: [], frameOrigins: [], credentials: [], bundleHash: 'ab'.repeat(32) };
  const NONE = { kind: 'none', ed25519: 'missing' };
  /** Left unsigned by the upgrade, default tier, reaching nothing more: may be signed with others. */
  const NOTES = { id: 'notes', name: 'Notes', reason: 'it has no signature', details: { ...SHAPE, permissions: ['ui:toolbar'], statement: 'STATEMENT', record: NONE, signedAs: null, changes: [], bulk: true } };
  const TODO = { id: 'todo', name: 'Todo', reason: 'it has no signature', details: { ...SHAPE, permissions: ['ui:toolbar'], statement: 'TODO-STATEMENT', record: NONE, signedAs: null, changes: [], bulk: true } };
  /** Unsigned too, but it talks to a web origin: the admin reads it on its own. */
  const WEB = { id: 'web', name: 'Web', reason: 'it has no signature', details: { ...SHAPE, httpOrigins: ['https://api.notes.example'], statement: 'WEB-STATEMENT', record: NONE, signedAs: null, changes: [], bulk: false } };
  /** Signed as a default plugin, raised in the registry since. */
  const RAISED = {
    id: 'alpha', name: 'Alpha', reason: 'its ML-DSA-65 signature is for another version, tier, permissions, origins, credentials or code',
    details: {
      ...SHAPE, tier: 'privileged', permissions: ['crypto:full', 'email:read', 'email:send'], statement: 'RAISED-STATEMENT',
      record: { kind: 'signed' }, signedAs: SHAPE, changes: ['tier', 'permissions'], bulk: false,
    },
  };
  /** Raised, with its statement file replaced: nothing stored says what it was. */
  const UNVERIFIABLE = {
    id: 'beta', name: 'Beta', reason: 'its ML-DSA-65 signature does not verify',
    details: { ...RAISED.details, statement: 'BETA-STATEMENT', record: { kind: 'unverifiable' }, signedAs: null, changes: [], bulk: false },
  };

  beforeEach(() => { routes['/api/admin/policy'] = { features: { pluginsEnabled: true }, themePolicy: {} }; });
  afterEach(() => { delete routes[ROUTE]; });

  async function notices(status: unknown): Promise<string[]> {
    routes[ROUTE] = status;
    render(<PluginsPage />);
    await waitFor(() => expect(calls.some((c) => c.url === ROUTE)).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    return screen.queryAllByTestId(/-banner$/).filter((n) => n.dataset.testid?.startsWith('plugin-signing-')).map((n) => n.textContent ?? '');
  }

  it('says so when plugins are signed with Ed25519 alone, what that leaves open, and how to make a key', async () => {
    const [text] = await notices({ ...OK, state: 'ed25519-only', sources: { ed25519: 'config', hybrid: null } });
    expect(text).toContain('Ed25519 only');
    // There the signature covers the code only: the notice names what it leaves open.
    expect(text).toMatch(/not the tier, permissions or what the plugin may reach \(origins, paths, credentials\)/);
    expect(text).toContain('PLUGIN_SIGNING_PQ_KEY_FILE');
    expect(text).toContain('node scripts/plugin-signing-pq-key.mjs');
  });

  it('shows why signing is broken', async () => {
    expect(await notices({ state: 'broken', message: 'plugin-signing-pq.key is not a plugin signing key. Restore it.', refused: [] }))
      .toEqual([expect.stringContaining('plugin-signing-pq.key is not a plugin signing key. Restore it.')]);
  });

  it('lists the refused plugins with what each would be signed as, in words', async () => {
    await notices({ ...OK, refused: [WEB] });
    const row = screen.getByTestId('plugin-signing-refused-row').textContent ?? '';
    for (const part of ['Web', 'it has no signature', 'Version 1.2.0', 'Read your email (email:read)', 'strict sandbox', 'https://api.notes.example', 'ab'.repeat(32)]) expect(row).toContain(part);
    expect(screen.getByTestId('plugin-signing-signed-as').textContent).toBe('No signature this server can check.');
  });

  it.each([
    [{ kind: 'none', ed25519: 'valid' }, 'Not signed with ML-DSA-65 yet.'],
    [{ kind: 'none', ed25519: 'mismatch' }, 'No signature this server can check.'],
    [{ kind: 'unverifiable' }, 'Signed with a key this server doesn\'t have, or altered. What it was signed as can\'t be checked.'],
    [{ kind: 'other-plugin', names: 'beta' }, 'Its signature file belongs to another plugin (beta).'],
    [{ kind: 'unreadable' }, "Its signature file can't be read."],
  ])('says what the stored signature files are (%j)', async (record, text) => {
    await notices({ ...OK, refused: [{ ...WEB, details: { ...WEB.details, record } }] });
    expect(screen.getByTestId('plugin-signing-signed-as').textContent).toBe(text);
  });

  // The store's writer can replace a raised plugin's statement file: the row then says what is
  // there, and signing it asks on its own, with the reason and what it is now.
  it('asks on its own, destructively, before signing a row whose signature can\'t be checked', async () => {
    await notices({ ...OK, refused: [NOTES, UNVERIFIABLE, TODO] });
    fireEvent.click(screen.getAllByRole('button', { name: 'Sign as installed' })[1]);
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toMatch(/Sign Beta as it is now\?/);
    expect(dialog.textContent).toMatch(/Signed with a key this server doesn't have, or altered/);
    expect(dialog.textContent).toMatch(/Privileged: runs outside the strict sandbox.*Full access to this app \(crypto:full\)/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign as installed' }));
    await waitFor(() => expect(writes()).toContainEqual({ url: ROUTE, method: 'POST', body: { plugins: [{ id: 'beta', statement: 'BETA-STATEMENT' }] } }));
  });

  // A plugin raised in the registry since it was signed shows what it was, what it is, and what changed.
  it('shows what a changed plugin was signed as next to what it is now, with the changes marked', async () => {
    await notices({ ...OK, refused: [RAISED] });
    expect(screen.getByTestId('plugin-signing-signed-as').textContent).toMatch(/Signed as:.*strict sandbox.*Read your email \(email:read\)/);
    const now = screen.getByTestId('plugin-signing-now');
    expect(now.textContent).toMatch(/Privileged: runs outside the strict sandbox/);
    expect(now.textContent).toContain('Full access to this app (crypto:full)');
    const marked = [...now.querySelectorAll('[data-changed]')].map((n) => n.textContent ?? '');
    expect(marked).toHaveLength(2);
    expect(marked[0]).toMatch(/^Privileged.*\(changed\)$/);
    expect(marked[1]).toMatch(/^Permissions:.*\(changed\)$/);
  });

  it('asks about the changes before signing a changed plugin', async () => {
    await notices({ ...OK, refused: [RAISED] });
    fireEvent.click(screen.getByRole('button', { name: 'Sign as installed' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toMatch(/Alpha changed since it was signed: tier, permissions/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign as installed' }));
    await waitFor(() => expect(writes()).toContainEqual({ url: ROUTE, method: 'POST', body: { plugins: [{ id: 'alpha', statement: 'RAISED-STATEMENT' }] } }));
  });

  it('signs one row at a time, and all at once only the rows the server marks for it, named in the question', async () => {
    await notices({ ...OK, refused: [NOTES, RAISED, WEB, UNVERIFIABLE, TODO] });
    expect(screen.getAllByRole('button', { name: 'Sign as installed' })).toHaveLength(5);
    fireEvent.click(screen.getByRole('button', { name: 'Sign 2 plugins with no permission to read, send or change data' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toMatch(/Notes: Default: runs in the strict sandbox\. Permissions: Add buttons to toolbars \(ui:toolbar\)\./);
    expect(dialog.textContent).toMatch(/None of them has a permission that reads, sends or changes the user's data/);
    expect(dialog.textContent).toMatch(/Like every plugin, they still see which page is open/);
    expect(dialog.textContent).toMatch(/Todo: Default: runs in the strict sandbox/);
    expect(dialog.textContent).not.toMatch(/Alpha|Web:|Beta/);
    expect(dialog.textContent).toMatch(/only right after the upgrade to this version\./);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign as installed' }));
    await waitFor(() => expect(writes()).toContainEqual({ url: ROUTE, method: 'POST', body: { plugins: [{ id: 'notes', statement: 'STATEMENT' }, { id: 'todo', statement: 'TODO-STATEMENT' }] } }));
  });

  // A registry entry of the wrong shape has nothing to sign: only its reason and the way back.
  // The status comes from the real registry read and signing status, over a registry.json whose
  // permissions are text (Bulwark 1.14.2 or earlier, or a store writer).
  async function damagedStatus() {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-damaged-page-'));
    const plugins = path.join(dir, 'config', 'plugins');
    fs.mkdirSync(plugins, { recursive: true });
    fs.writeFileSync(path.join(plugins, 'bad.js'), 'module.exports = {};');
    fs.writeFileSync(path.join(plugins, 'registry.json'), JSON.stringify({ plugins: [{
      id: 'bad', name: 'Bad', version: '1.0.0', author: 'a', description: '', type: 'hook', enabled: true, entrypoint: 'index.js',
      permissions: 'email:send crypto:full', installedAt: 'x', updatedAt: 'x',
    }] }));
    vi.stubEnv('ADMIN_CONFIG_DIR', path.join(dir, 'config'));
    vi.stubEnv('ADMIN_STATE_DIR', path.join(dir, 'state'));
    try {
      const { pluginSigningStatus } = await import('@/lib/admin/plugin-signature-backfill');
      return JSON.parse(JSON.stringify(await pluginSigningStatus()));
    } finally {
      vi.unstubAllEnvs();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  it('shows a damaged entry with its reason and no button', async () => {
    await notices(await damagedStatus());
    const row = screen.getByTestId('plugin-signing-refused-row').textContent ?? '';
    expect(row).toContain('Bad (bad): its registry entry is damaged: permissions is not a list');
    expect(row).toContain('Install it again.');
    expect(screen.queryByRole('button', { name: /Sign/ })).toBeNull();
  });

  it('signs a row as installed after one confirmation, sending back what it showed', async () => {
    await notices({ ...OK, refused: [NOTES] });
    expect(screen.queryByRole('button', { name: /no permission to read, send or change data/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign as installed' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(writes()).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign as installed' }));
    await waitFor(() => expect(writes()).toContainEqual({ url: ROUTE, method: 'POST', body: { plugins: [{ id: 'notes', statement: 'STATEMENT' }] } }));
  });

  it('names the embeds and web origins in the question of a plugin that reaches beyond the app', async () => {
    await notices({ ...OK, refused: [{ ...WEB, details: { ...WEB.details, frameOrigins: ['https://player.example'] } }] });
    fireEvent.click(screen.getByRole('button', { name: 'Sign as installed' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toMatch(/Embeds: https:\/\/player\.example\. Web origins: https:\/\/api\.notes\.example\./);
  });

  it('asks plainly about a row whose ML-DSA-65 signature still matches, and only the Ed25519 one is gone', async () => {
    const intact = { ...NOTES, reason: 'it has no signature', details: { ...NOTES.details, record: { kind: 'signed' }, signedAs: SHAPE, bulk: false } };
    await notices({ ...OK, refused: [intact] });
    fireEvent.click(screen.getByRole('button', { name: 'Sign as installed' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toMatch(/Its Ed25519 signature is missing or broken; its ML-DSA-65 signature matches what it is now: Notes: Default/);
    expect(dialog.textContent).not.toMatch(/Signed as:It is now/);
  });

  it('offers no signing for a plugin whose code is missing', async () => {
    await notices({ ...OK, refused: [{ id: 'gone', name: 'Gone', reason: 'its code is missing' }] });
    expect(screen.queryByRole('button', { name: 'Sign as installed' })).toBeNull();
  });

  it('says where the hybrid key was made when the Ed25519 key is a mounted file', async () => {
    const [text] = await notices({ ...OK, sources: { ed25519: 'file', hybrid: 'store' } });
    expect(text).toContain('the shared store');
    expect(text).toContain('PLUGIN_SIGNING_PQ_KEY_FILE');
  });

  it.each([['all is well', OK], ['no plugin is installed', { state: 'none', refused: [] }]])('shows nothing when %s', async (_name, status) => {
    expect(await notices(status)).toEqual([]);
  });
});

import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('@/stores/toast-store', () => ({ toast }));
const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', async (orig) => ({
  ...(await orig<typeof import('@/lib/browser-navigation')>()),
  apiFetch: (...args: unknown[]) => fetchMock(...args),
}));

import { dispatchApiCall } from '../plugin-sandbox/host-api';
import { PLUGIN_STORAGE_QUOTA_BYTES } from '../plugin-sandbox/host-api-storage';
import { BLOCKED_DOWNLOAD_EXTENSIONS, safeDownloadName } from '../plugin-sandbox/host-api-ui';
import { doGetPublicKeyFromWKD, getWkdHash } from '../plugin-sandbox/host-api-crypto';

function plugin(overrides: Partial<InstalledPlugin> = {}): InstalledPlugin {
  return {
    id: 'limits', name: 'Limits', version: '1.0.0', author: '', description: '', type: 'hook',
    permissions: [], entrypoint: 'index.js', enabled: true, status: 'running', settings: {},
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('plugin storage quota', () => {
  it('refuses a write that would take the plugin past its share', async () => {
    // Without a cap one plugin could fill localStorage and break sign-in.
    const half = 'x'.repeat(PLUGIN_STORAGE_QUOTA_BYTES / 2);
    await dispatchApiCall(plugin(), 'storage.set', ['a', half]);

    await expect(dispatchApiCall(plugin(), 'storage.set', ['b', half])).rejects.toThrow(/storage is full/);
  });

  it('lets a plugin overwrite a key within its share', async () => {
    const big = 'x'.repeat(PLUGIN_STORAGE_QUOTA_BYTES * 0.8);
    await dispatchApiCall(plugin(), 'storage.set', ['a', big]);
    await expect(dispatchApiCall(plugin(), 'storage.set', ['a', big])).resolves.toBeUndefined();
  });
});

describe('ui.downloadFile', () => {
  const p = plugin({ permissions: ['ui:download-file'], grantedPermissions: ['ui:download-file'] });

  it.each([
    ['invoice.pdf.exe', 'application/pdf'],
    ['page.html', 'text/plain'],
    ['report.txt', 'text/html'],
    ['logo.svg', 'image/svg+xml'],
    [`${'a'.repeat(130)}.exe`, 'application/pdf'],
    // Cut to 120 characters, the name would end on ".exe." and Windows saves it as ".exe".
    [`${'a'.repeat(115)}.exe.${'b'.repeat(30)}`, 'application/pdf'],
    [`${'a'.repeat(114)}.exe .${'b'.repeat(30)}`, 'application/pdf'],
  ])('refuses %s (%s)', async (filename, contentType) => {
    await expect(dispatchApiCall(p, 'ui.downloadFile', [{ content: 'x', filename, contentType }]))
      .rejects.toThrow(/can't be downloaded/);
  });

  // What runs, installs or mounts when opened, one name per kind, on any case of the extension.
  it.each([
    'fix.reg', 'invoice.url', 'share.scf', 'disk.iso', 'disk.img', 'disk.vhd', 'disk.vhdx', 'panel.cpl', 'app.msix', 'app.appx',
    'app.appinstaller', 'report.docm', 'sheet.XLSM', 'deck.pptm', 'shortcut.lnk', 'tool.jar', 'page.hta', 'console.msc',
    'folder.library-ms', 'settings.settingcontent-ms', 'old.pif', 'module.psm1', 'run.wsh', 'launch.jnlp', 'setup.msi',
    'connect.rdp', 'notes.one', 'notes.onepkg', 'box.wsb', 'update.cab', 'update.msu', 'dark.theme', 'dark.themepack',
    'dark.deskthemepack', 'feed.iqy', 'data.slk', 'book.xlsb', 'macro.xlm', 'db.mdb', 'db.accdb', 'db.accde', 'db.ade',
    'db.adp', 'addin.vsto', 'ext.vsix', 'shell.msh', 'shell.mshxml',
  ])('refuses %s', async (filename) => {
    await expect(dispatchApiCall(p, 'ui.downloadFile', [{ content: 'x', filename, contentType: 'application/octet-stream' }]))
      .rejects.toThrow(/can't be downloaded/);
  });

  it('keeps everyday files', () => {
    for (const ext of ['pdf', 'png', 'jpg', 'csv', 'txt', 'ics', 'vcf', 'json', 'zip', 'eml', 'docx', 'xlsx', 'pptx']) expect(BLOCKED_DOWNLOAD_EXTENSIONS.has(ext)).toBe(false);
  });

  it('strips paths and direction tricks from the name', () => {
    expect(safeDownloadName('../../etc/passwd')).toBe('_.._etc_passwd');
    expect(safeDownloadName('invoice‮fdp.exe')).toBe('invoicefdp.exe');
    expect(safeDownloadName('')).toBe('download');
    expect(safeDownloadName(' report.pdf. ')).toBe('report.pdf');
    expect(safeDownloadName('....')).toBe('download');
  });

  it('shortens a long name and keeps its extension', () => {
    expect(safeDownloadName(`${'a'.repeat(130)}.pdf`)).toBe(`${'a'.repeat(116)}.pdf`);
    expect(safeDownloadName(`${'a'.repeat(115)}.exe.pdf`)).toBe(`${'a'.repeat(115)}.pdf`);
  });
});

describe('toasts', () => {
  it('caps how many toasts a plugin shows in a burst', async () => {
    for (let i = 0; i < 20; i++) await dispatchApiCall(plugin(), 'toast.info', [`n${i}`]);
    expect(toast.info).toHaveBeenCalledTimes(5);
  });

  it('shortens very long messages', async () => {
    await dispatchApiCall(plugin({ id: 'long' }), 'toast.error', ['x'.repeat(5000)]);
    expect((toast.error.mock.calls[0][0] as string).length).toBeLessThanOrEqual(300);
  });
});

describe('admin config writes', () => {
  it('tells the plugin when the server refused the write', async () => {
    // A 403 used to look like success.
    fetchMock.mockResolvedValue(new Response('{}', { status: 403 }));
    const p = plugin({ permissions: ['admin:config'], grantedPermissions: ['admin:config'] });
    await expect(dispatchApiCall(p, 'admin.setConfig', ['k', 'v'])).rejects.toThrow(/only an administrator/);
  });
});

describe('WKD lookup', () => {
  const HASH = 'iy9q119eutrkn8s1mk4r39qejnbu3n5q';
  const sent = () => fetchMock.mock.calls.map(([path, init]) => ({
    path,
    method: (init as RequestInit).method,
    body: JSON.parse((init as RequestInit).body as string),
  }));

  it('refuses an address whose domain is not a host name', async () => {
    expect(await doGetPublicKeyFromWKD('a@evil.example/x?')).toMatchObject({ status: 'ERROR' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks the server for the advanced, direct and fallback layouts in order', async () => {
    // The browser can't read key servers (no CORS headers), so the server
    // fetches; the client sends the parts, never a URL.
    fetchMock.mockResolvedValue(new Response(null, { status: 404 }));
    expect(await doGetPublicKeyFromWKD('Joe.Doe@example.org')).toMatchObject({ status: 'NOT_FOUND' });
    expect(sent()).toEqual([0, 1, 2].map((variant) => ({
      path: '/api/wkd-lookup',
      method: 'POST',
      body: { domain: 'example.org', hash: HASH, localPart: 'Joe.Doe', variant },
    })));
  });

  it('returns the key the server relays and stops at the first valid one', async () => {
    // Binary public-key packet (tag 6).
    fetchMock.mockResolvedValueOnce(new Response(new Uint8Array([0x99, 0x01, 0x0d, 0x04, 0x00])));
    const result = await doGetPublicKeyFromWKD('Joe.Doe@example.org');
    expect(result).toMatchObject({ status: 'FOUND', type: 'BINARY' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('moves on to the next layout when the server relays something that is not a key', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('<html>not a key</html>'))
      .mockResolvedValueOnce(new Response(new Uint8Array([0x99, 0x01, 0x0d, 0x04, 0x00])));
    expect(await doGetPublicKeyFromWKD('Joe.Doe@example.org')).toMatchObject({ status: 'FOUND' });
    expect(sent().map((c) => c.body.variant)).toEqual([0, 1]);
  });
});

describe('api.crypto reads', () => {
  const p = plugin({ permissions: ['crypto:full'], grantedPermissions: ['crypto:full'] });
  const ask = (method: string) => dispatchApiCall(p, method, [], { privileged: true });

  it('answers with what the server has at the first question, and fails when the request did', async () => {
    const { useAccountSecurityStore } = await import('@/stores/account-security-store');
    const { fetchPublicKeys, fetchCryptoInfo } = useAccountSecurityStore.getState();
    const publicKeys = [{ id: 'k1' }] as never;
    const encryptionConfig = { type: 'Enabled', publicKeyId: 'k1', encryptOnAppend: false, allowSpamTraining: false } as const;
    try {
      useAccountSecurityStore.setState({
        fetchPublicKeys: async () => { useAccountSecurityStore.setState({ publicKeys, error: null }); },
        fetchCryptoInfo: async () => { useAccountSecurityStore.setState({ encryptionConfig, error: null }); },
      });
      expect(await ask('crypto.getPublicKeys')).toEqual(publicKeys);
      expect(await ask('crypto.getEncryptionAtRest')).toEqual(encryptionConfig);

      const failing = async () => { useAccountSecurityStore.setState({ error: 'Server unreachable' }); };
      useAccountSecurityStore.setState({ fetchPublicKeys: failing, fetchCryptoInfo: failing });
      await expect(ask('crypto.getPublicKeys')).rejects.toThrow(/Server unreachable/);
      await expect(ask('crypto.getEncryptionAtRest')).rejects.toThrow(/Server unreachable/);
    } finally {
      useAccountSecurityStore.setState({ fetchPublicKeys, fetchCryptoInfo });
      useAccountSecurityStore.getState().clearState();
    }
  });
});

describe('WKD hash', () => {
  it('matches the RFC example (Joe.Doe)', async () => {
    // draft-koch-openpgp-webkey-service: "Joe.Doe" → iy9q119eutrkn8s1mk4r39qejnbu3n5q
    expect(await getWkdHash('Joe.Doe')).toBe('iy9q119eutrkn8s1mk4r39qejnbu3n5q');
  });
});

describe('api.user.getTimeZone', () => {
  it('gives the zone the app shows times in', async () => {
    const { useSettingsStore } = await import('@/stores/settings-store');
    useSettingsStore.setState({ timeZone: 'Asia/Tokyo' } as never);
    expect(await dispatchApiCall(plugin(), 'user.getTimeZone', [])).toBe('Asia/Tokyo');
    useSettingsStore.setState({ timeZone: 'auto' } as never);
    expect(await dispatchApiCall(plugin(), 'user.getTimeZone', [])).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
});

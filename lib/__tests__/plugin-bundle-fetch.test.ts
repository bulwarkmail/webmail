import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  verifySignature: vi.fn(),
  getPluginSigningKeys: vi.fn(),
}));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: (...args: unknown[]) => mocks.apiFetch(...args),
}));
vi.mock('../plugin-sandbox/bundle-signing', () => ({
  verifySignature: (...args: unknown[]) => mocks.verifySignature(...args),
  getPluginSigningKeys: (...args: unknown[]) => mocks.getPluginSigningKeys(...args),
}));

import { downloadManagedBundle, bundleUrl, fetchFrameSignatures, signatureUrl } from '../plugin-sandbox/bundle-fetch';

function response(code: string, opts: { ok?: boolean; status?: number; signature?: string } = {}) {
  const { ok = true, status = 200, signature } = opts;
  return {
    ok,
    status,
    headers: { get: (name: string) => (name.toLowerCase() === 'x-bundle-signature' ? signature ?? null : null) },
    text: async () => code,
  };
}

function jsonResponse(body: unknown, ok = true) {
  return { ok, status: ok ? 200 : 404, headers: { get: () => null }, json: async () => body };
}

const HYBRID = { alg: 'mldsa65-ed25519', signature: 'HYBRID' };

/** Answers by URL: the bundle, its signature document. */
function routes(bundle: ReturnType<typeof response>, signatureDoc: ReturnType<typeof jsonResponse> | Error) {
  mocks.apiFetch.mockImplementation(async (url: string) => {
    if (url.includes('/bundle/signature')) {
      if (signatureDoc instanceof Error) throw signatureDoc;
      return signatureDoc;
    }
    return bundle;
  });
}

beforeEach(() => {
  mocks.apiFetch.mockReset();
  mocks.verifySignature.mockReset();
  mocks.getPluginSigningKeys.mockReset().mockResolvedValue({ ed25519: new Uint8Array(32), hybrid: null, hybridRequired: false });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('bundleUrl and signatureUrl', () => {
  it('target the public bundle endpoints and bust caches per hash', () => {
    expect(bundleUrl('my-plugin', 'abc123')).toBe('/api/admin/plugins/my-plugin/bundle?v=abc123');
    expect(bundleUrl('my-plugin')).toBe('/api/admin/plugins/my-plugin/bundle');
    expect(bundleUrl('my-plugin', null)).toBe('/api/admin/plugins/my-plugin/bundle');
    expect(signatureUrl('my-plugin', 'abc123')).toBe('/api/admin/plugins/my-plugin/bundle/signature?v=abc123');
  });
});

describe('downloadManagedBundle', () => {
  it('returns a bundle whose signature verifies', async () => {
    mocks.apiFetch.mockResolvedValue(response('code', { signature: 'sig' }));
    mocks.verifySignature.mockResolvedValue(true);
    await expect(downloadManagedBundle('my-plugin', 'abc')).resolves.toBe('code');
    expect(mocks.apiFetch).toHaveBeenCalledWith('/api/admin/plugins/my-plugin/bundle?v=abc');
    expect(mocks.verifySignature).toHaveBeenCalledWith('code', [{ alg: 'ed25519', signature: 'sig' }]);
    // No hybrid key listed: no need for the signature document.
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
  });

  it('refuses a bundle whose signature does not verify', async () => {
    mocks.apiFetch.mockResolvedValue(response('code', { signature: 'sig' }));
    mocks.verifySignature.mockResolvedValue(false);
    await expect(downloadManagedBundle('my-plugin')).rejects.toThrow(/signature verification failed/);
  });

  it('allows an unsigned bundle (older server / signing disabled) with a warning', async () => {
    mocks.apiFetch.mockResolvedValue(response('code'));
    await expect(downloadManagedBundle('my-plugin')).resolves.toBe('code');
    expect(mocks.verifySignature).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalled();
  });

  it('refuses an unsigned bundle for a plugin that must be signed', async () => {
    // Privileged plugins run with the app's own rights; without the
    // install-time signature anyone who can write the bundle file decides
    // what they run.
    mocks.apiFetch.mockResolvedValue(response('code'));
    await expect(downloadManagedBundle('my-plugin', 'abc', { requireSignature: true })).rejects.toThrow(/not signed/);
  });

  it('reports an HTTP failure with the status', async () => {
    mocks.apiFetch.mockResolvedValue(response('', { ok: false, status: 404 }));
    await expect(downloadManagedBundle('my-plugin')).rejects.toThrow(/HTTP 404/);
  });

  it('reports a network failure', async () => {
    mocks.apiFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(downloadManagedBundle('my-plugin')).rejects.toThrow(/Could not download.*Failed to fetch/);
  });

  it('refuses an empty body instead of caching it', async () => {
    mocks.apiFetch.mockResolvedValue(response('', { signature: 'sig' }));
    await expect(downloadManagedBundle('my-plugin')).rejects.toThrow(/empty bundle/);
    expect(mocks.verifySignature).not.toHaveBeenCalled();
  });
});

describe('downloadManagedBundle from a server with the hybrid key', () => {
  beforeEach(() => {
    mocks.getPluginSigningKeys.mockResolvedValue({ ed25519: new Uint8Array(32), hybrid: new Uint8Array(1984), hybridRequired: true });
  });

  it('takes the hybrid signature from the signature document', async () => {
    routes(response('code', { signature: 'sig' }), jsonResponse({ signatures: [{ alg: 'ed25519', signature: 'sig' }, HYBRID] }));
    mocks.verifySignature.mockResolvedValue(true);
    await expect(downloadManagedBundle('my-plugin', 'abc')).resolves.toBe('code');
    expect(mocks.apiFetch).toHaveBeenCalledWith('/api/admin/plugins/my-plugin/bundle/signature?v=abc', { credentials: 'same-origin' });
    expect(mocks.verifySignature).toHaveBeenCalledWith('code', [{ alg: 'ed25519', signature: 'sig' }, HYBRID]);
  });

  it('hands the Ed25519 header alone to the check (which refuses it) when the document is missing', async () => {
    routes(response('code', { signature: 'sig' }), jsonResponse({ error: 'Not found' }, false));
    mocks.verifySignature.mockResolvedValue(false);
    await expect(downloadManagedBundle('my-plugin', 'abc')).rejects.toThrow(/signature verification failed/);
    expect(mocks.verifySignature).toHaveBeenCalledWith('code', [{ alg: 'ed25519', signature: 'sig' }]);
  });

  it('does the same when the document cannot be fetched', async () => {
    routes(response('code', { signature: 'sig' }), new TypeError('Failed to fetch'));
    mocks.verifySignature.mockResolvedValue(false);
    await expect(downloadManagedBundle('my-plugin')).rejects.toThrow(/signature verification failed/);
  });
});

// A frame on the plugin origin checks the bundle itself (protocol.ts); the
// page only carries the server's signatures to it.
describe('fetchFrameSignatures', () => {
  const headResponse = (signature: string | null, ok = true) => ({
    ok,
    status: ok ? 200 : 403,
    headers: { get: (name: string) => (name.toLowerCase() === 'x-bundle-frame-signature' ? signature : null) },
  });

  it('takes them from the signature document', async () => {
    const frame = [{ alg: 'ed25519', signature: 'FRAME-SIG' }, HYBRID];
    mocks.apiFetch.mockResolvedValue(jsonResponse({ signatures: [], frameSignatures: [...frame, { alg: 7 }] }));

    expect(await fetchFrameSignatures('my-plugin', 'abc123')).toEqual(frame);
    expect(mocks.apiFetch).toHaveBeenCalledWith('/api/admin/plugins/my-plugin/bundle/signature?v=abc123', { credentials: 'same-origin' });
  });

  it('asks a server without the document for the headers of the bundle, not the bundle', async () => {
    mocks.apiFetch.mockImplementation(async (url: string) => (url.includes('/signature') ? jsonResponse({}, false) : headResponse('FRAME-SIG')));

    expect(await fetchFrameSignatures('my-plugin', 'abc123')).toEqual([{ alg: 'ed25519', signature: 'FRAME-SIG' }]);
    expect(mocks.apiFetch).toHaveBeenCalledWith('/api/admin/plugins/my-plugin/bundle?v=abc123', { method: 'HEAD' });
  });

  it('fails when the server gave none', async () => {
    mocks.apiFetch.mockResolvedValue(jsonResponse({ signatures: [] }));
    await expect(fetchFrameSignatures('my-plugin')).rejects.toThrow(/no signature/);

    mocks.apiFetch.mockImplementation(async (url: string) => (url.includes('/signature') ? jsonResponse({}, false) : headResponse(null)));
    await expect(fetchFrameSignatures('my-plugin')).rejects.toThrow(/no signature/);
  });

  it('fails when the bundle is refused', async () => {
    mocks.apiFetch.mockImplementation(async (url: string) => (url.includes('/signature') ? jsonResponse({}, false) : headResponse('FRAME-SIG', false)));

    await expect(fetchFrameSignatures('my-plugin')).rejects.toThrow(/no signature/);
  });

  it('fails when the server cannot be reached', async () => {
    mocks.apiFetch.mockRejectedValue(new Error('offline'));

    await expect(fetchFrameSignatures('my-plugin')).rejects.toThrow(/offline/);
  });
});

import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  signatureProblem: vi.fn(),
  getPluginSigningKeys: vi.fn(),
}));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: (...args: unknown[]) => mocks.apiFetch(...args),
}));
vi.mock('../plugin-sandbox/bundle-signing', () => ({
  signatureProblem: (...args: unknown[]) => mocks.signatureProblem(...args),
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

function jsonResponse(body: unknown, status = 200) {
  return { ok: status < 300, status, headers: { get: () => null }, json: async () => body };
}

const HYBRID = { alg: 'mldsa65-ed25519', statement: '{}', signature: 'HYBRID' };
const PLUGIN = { id: 'my-plugin', version: '1.0.0', permissions: ['email:read'], bundleHash: 'abc' };
const ED25519_KEYS = { ed25519: new Uint8Array(32), hybrid: null, hybridRequired: false };
const HYBRID_KEYS = { ed25519: new Uint8Array(32), hybrid: new Uint8Array(1984), hybridRequired: true };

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
  mocks.signatureProblem.mockReset().mockResolvedValue(null);
  mocks.getPluginSigningKeys.mockReset().mockResolvedValue(ED25519_KEYS);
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
  it('returns a bundle whose signature verifies, checked against the plugin it loads', async () => {
    mocks.apiFetch.mockResolvedValue(response('code', { signature: 'sig' }));
    await expect(downloadManagedBundle(PLUGIN)).resolves.toBe('code');
    expect(mocks.apiFetch).toHaveBeenCalledWith('/api/admin/plugins/my-plugin/bundle?v=abc');
    expect(mocks.signatureProblem).toHaveBeenCalledWith('code', [{ alg: 'ed25519', signature: 'sig' }], PLUGIN);
    // No hybrid key listed: no need for the signature document.
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
  });

  it('refuses a bundle whose signature does not verify, and says why', async () => {
    mocks.apiFetch.mockResolvedValue(response('code', { signature: 'sig' }));
    mocks.signatureProblem.mockResolvedValue('its signature does not verify');
    await expect(downloadManagedBundle(PLUGIN)).rejects.toThrow(/signature verification failed: its signature does not verify/);
  });

  // A server with a key document signs every bundle.
  it('refuses an unsigned bundle from a server that signs, whatever the tier', async () => {
    mocks.apiFetch.mockResolvedValue(response('code'));
    await expect(downloadManagedBundle(PLUGIN)).rejects.toThrow(/not signed/);
    expect(mocks.signatureProblem).not.toHaveBeenCalled();
  });

  it('loads an unsigned bundle only from a server that signs nothing (no key document), with a warning', async () => {
    mocks.getPluginSigningKeys.mockResolvedValue(null);
    mocks.apiFetch.mockResolvedValue(response('code'));
    await expect(downloadManagedBundle(PLUGIN)).resolves.toBe('code');
    expect(console.warn).toHaveBeenCalled();
  });

  it('refuses an unsigned privileged plugin even from a server that signs nothing', async () => {
    // Privileged plugins run with the app's own rights; without the
    // install-time signature anyone who can write the bundle file decides
    // what they run.
    mocks.getPluginSigningKeys.mockResolvedValue(null);
    mocks.apiFetch.mockResolvedValue(response('code'));
    await expect(downloadManagedBundle({ ...PLUGIN, tier: 'privileged' })).rejects.toThrow(/not signed/);
  });

  it('refuses when the key document fails, with the server\'s reason', async () => {
    mocks.getPluginSigningKeys.mockRejectedValue(new Error('The server\'s plugin signing keys are unavailable: different keys'));
    mocks.apiFetch.mockResolvedValue(response('code'));
    await expect(downloadManagedBundle(PLUGIN)).rejects.toThrow(/Refusing.*different keys/);
  });

  it('reports an HTTP failure with the status', async () => {
    mocks.apiFetch.mockResolvedValue(response('', { ok: false, status: 404 }));
    await expect(downloadManagedBundle(PLUGIN)).rejects.toThrow(/HTTP 404/);
  });

  it('reports a network failure', async () => {
    mocks.apiFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(downloadManagedBundle(PLUGIN)).rejects.toThrow(/Could not download.*Failed to fetch/);
  });

  it('refuses an empty body instead of caching it', async () => {
    mocks.apiFetch.mockResolvedValue(response('', { signature: 'sig' }));
    await expect(downloadManagedBundle(PLUGIN)).rejects.toThrow(/empty bundle/);
    expect(mocks.signatureProblem).not.toHaveBeenCalled();
  });
});

describe('downloadManagedBundle from a server with the hybrid key', () => {
  beforeEach(() => {
    mocks.getPluginSigningKeys.mockResolvedValue(HYBRID_KEYS);
  });

  it('takes the hybrid signature from the signature document', async () => {
    routes(response('code', { signature: 'sig' }), jsonResponse({ signatures: [{ alg: 'ed25519', signature: 'sig' }, HYBRID] }));
    await expect(downloadManagedBundle(PLUGIN)).resolves.toBe('code');
    expect(mocks.apiFetch).toHaveBeenCalledWith('/api/admin/plugins/my-plugin/bundle/signature?v=abc', { credentials: 'same-origin' });
    expect(mocks.signatureProblem).toHaveBeenCalledWith('code', [{ alg: 'ed25519', signature: 'sig' }, HYBRID], PLUGIN);
  });

  it('hands the Ed25519 header alone to the check when the document is missing (an older instance)', async () => {
    routes(response('code', { signature: 'sig' }), jsonResponse({ error: 'Not found' }, 404));
    mocks.signatureProblem.mockResolvedValue('it has no ML-DSA-65 signature');
    await expect(downloadManagedBundle(PLUGIN)).rejects.toThrow(/no ML-DSA-65 signature/);
    expect(mocks.signatureProblem).toHaveBeenCalledWith('code', [{ alg: 'ed25519', signature: 'sig' }], PLUGIN);
  });

  it('refuses without checking when the document cannot be fetched', async () => {
    routes(response('code', { signature: 'sig' }), new TypeError('Failed to fetch'));
    await expect(downloadManagedBundle(PLUGIN)).rejects.toThrow(/could not get its signatures \(Failed to fetch\)/);
    expect(mocks.signatureProblem).not.toHaveBeenCalled();
  });

  it('refuses with the server\'s reason when the document is refused (a replica with other keys)', async () => {
    routes(response('code', { signature: 'sig' }), jsonResponse({ error: 'This instance signs plugins with different keys' }, 503));
    await expect(downloadManagedBundle(PLUGIN)).rejects.toThrow(/different keys/);
  });

  // At sign-in each plugin made two round trips one after the other; the
  // document is asked for beside the bundle now.
  it('asks for the signature document while the bundle is still on its way', async () => {
    let releaseBundle!: () => void;
    const bundleArrives = new Promise<void>((resolve) => { releaseBundle = resolve; });
    mocks.apiFetch.mockImplementation(async (url: string) => {
      if (url.includes('/bundle/signature')) return jsonResponse({ signatures: [HYBRID] });
      await bundleArrives;
      return response('code', { signature: 'sig' });
    });
    const done = downloadManagedBundle(PLUGIN);
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/admin/plugins/my-plugin/bundle/signature?v=abc', { credentials: 'same-origin' }));
    releaseBundle();
    await expect(done).resolves.toBe('code');
  });

  // The browser keeps a bundle whose URL names its hash; its Ed25519 header
  // is the one of the day it was fetched.
  it('asks once more past the browser cache before refusing', async () => {
    let first = true;
    mocks.apiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/bundle/signature')) return jsonResponse({ signatures: [HYBRID] });
      const old = first && init?.cache !== 'reload';
      first = false;
      return response('code', { signature: old ? 'old-key-sig' : 'sig' });
    });
    mocks.signatureProblem.mockImplementation(async (_code: string, signatures: Array<{ signature: string }>) =>
      signatures.some((s) => s.signature === 'old-key-sig') ? 'its signature does not verify' : null);
    await expect(downloadManagedBundle(PLUGIN)).resolves.toBe('code');
    expect(mocks.apiFetch).toHaveBeenCalledWith('/api/admin/plugins/my-plugin/bundle?v=abc', { cache: 'reload' });
  });

  // No signature at all is no way around the hybrid key.
  it('refuses a bundle with no signature at all (blank .sig, empty document)', async () => {
    routes(response('code'), jsonResponse({ signatures: [] }));
    await expect(downloadManagedBundle(PLUGIN)).rejects.toThrow(/not signed/);
    routes(response('code'), jsonResponse({}, 404));
    await expect(downloadManagedBundle(PLUGIN)).rejects.toThrow(/not signed/);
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
    mocks.apiFetch.mockImplementation(async (url: string) => (url.includes('/signature') ? jsonResponse({}, 404) : headResponse('FRAME-SIG')));

    expect(await fetchFrameSignatures('my-plugin', 'abc123')).toEqual([{ alg: 'ed25519', signature: 'FRAME-SIG' }]);
    expect(mocks.apiFetch).toHaveBeenCalledWith('/api/admin/plugins/my-plugin/bundle?v=abc123', { method: 'HEAD' });
  });

  it('fails when the server gave none', async () => {
    mocks.apiFetch.mockResolvedValue(jsonResponse({ signatures: [] }));
    await expect(fetchFrameSignatures('my-plugin')).rejects.toThrow(/no signature/);

    mocks.apiFetch.mockImplementation(async (url: string) => (url.includes('/signature') ? jsonResponse({}, 404) : headResponse(null)));
    await expect(fetchFrameSignatures('my-plugin')).rejects.toThrow(/no signature/);
  });

  it('fails with the server\'s reason when the document is refused', async () => {
    mocks.apiFetch.mockResolvedValue(jsonResponse({ error: 'different keys' }, 503));
    await expect(fetchFrameSignatures('my-plugin')).rejects.toThrow(/different keys/);
  });

  it('fails when the bundle is refused', async () => {
    mocks.apiFetch.mockImplementation(async (url: string) => (url.includes('/signature') ? jsonResponse({}, 404) : headResponse('FRAME-SIG', false)));

    await expect(fetchFrameSignatures('my-plugin')).rejects.toThrow(/no signature/);
  });

  it('fails when the server cannot be reached', async () => {
    mocks.apiFetch.mockRejectedValue(new Error('offline'));

    await expect(fetchFrameSignatures('my-plugin')).rejects.toThrow(/offline/);
  });
});

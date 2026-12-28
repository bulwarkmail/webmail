import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setNoThirdPartyTraffic } from '@/lib/third-party-mode';

const config = vi.hoisted(() => ({ rememberMeEnabled: true }));
vi.mock('@/hooks/use-config', () => ({ getCachedConfig: () => config }));
const apiFetch = vi.fn();
vi.mock('@/lib/browser-navigation', () => ({ apiFetch: (...args: unknown[]) => apiFetch(...args) }));

import { fetchSignatureImage } from '@/lib/signature-image-fetch';

beforeEach(() => {
  config.rememberMeEnabled = true;
  vi.useFakeTimers();
  setNoThirdPartyTraffic(false);
  apiFetch.mockReset().mockImplementation(async () => new Response('x', { headers: { 'Content-Type': 'image/png' } }));
});
afterEach(() => vi.useRealTimers());

describe('fetchSignatureImage', () => {
  it('skips fetching when sessions are unavailable', async () => {
    config.rememberMeEnabled = false;
    await expect(fetchSignatureImage('https://d.example/logo.png')).rejects.toThrow();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('uses the media type without its parameters', async () => {
    apiFetch.mockResolvedValueOnce(new Response('x', { headers: { 'Content-Type': 'Image/PNG; charset=utf-8' } }));
    await expect(fetchSignatureImage('https://e.example/logo.png')).resolves.toBe('data:image/png;base64,eA==');
  });

  it.each([null, 'image/svg+xml'])('leaves a picture with type %s as a link', async (type) => {
    apiFetch.mockResolvedValueOnce(new Response(new Uint8Array([0]), { headers: type ? { 'Content-Type': type } : {} }));
    await expect(fetchSignatureImage('https://f.example/logo.png')).rejects.toThrow();
  });

  it('stops waiting for a slow picture after a few seconds', async () => {
    apiFetch.mockImplementationOnce((_, options) => new Promise((_, reject) => {
      options.signal?.addEventListener('abort', () => reject(new Error('Stopped')));
    }));
    const pending = fetchSignatureImage('https://slow.example/logo.png').catch(() => null);
    await vi.advanceTimersByTimeAsync(4000);
    expect(apiFetch.mock.calls[0][1].signal?.aborted).toBe(true);
    expect(await pending).toBeNull();
  });

  it('asks once for messages sent in a row, and again for a later one', async () => {
    await fetchSignatureImage('https://a.example/logo.png');
    await fetchSignatureImage('https://a.example/logo.png');
    expect(apiFetch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5 * 60_000);
    await fetchSignatureImage('https://a.example/logo.png');
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('does not keep a failure', async () => {
    apiFetch.mockImplementationOnce(async () => new Response(null, { status: 502 }));
    await expect(fetchSignatureImage('https://b.example/logo.png')).rejects.toThrow('502');
    await expect(fetchSignatureImage('https://b.example/logo.png')).resolves.toBe('data:image/png;base64,eA==');
  });

  it('asks for nothing while the server contacts no outside host', async () => {
    setNoThirdPartyTraffic(true);
    await expect(fetchSignatureImage('https://c.example/logo.png')).rejects.toThrow();
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setNoThirdPartyTraffic } from '@/lib/third-party-mode';

const apiFetch = vi.fn();
vi.mock('@/lib/browser-navigation', () => ({ apiFetch: (...args: unknown[]) => apiFetch(...args) }));

import { fetchSignatureImage } from '@/lib/signature-image-fetch';

beforeEach(() => {
  vi.useFakeTimers();
  setNoThirdPartyTraffic(false);
  apiFetch.mockReset().mockImplementation(async () => new Response('x', { headers: { 'Content-Type': 'image/png' } }));
});
afterEach(() => vi.useRealTimers());

describe('fetchSignatureImage', () => {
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

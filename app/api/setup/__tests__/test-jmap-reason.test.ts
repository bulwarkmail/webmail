/**
 * @vitest-environment node
 */
import { describe, it, expect, vi } from 'vitest';
import { createServer } from 'node:net';
import { NextRequest } from 'next/server';
import { classifyProbeError } from '@/lib/setup/probe-error';

// The connection test used to hand the wizard Node's own words ("fetch
// failed", "This operation was aborted"). It now says why it failed.

vi.mock('@/lib/setup/state', () => ({ detectSetupState: () => 'bootstrap' }));
vi.mock('@/lib/setup/session', () => ({ wizardSessionRefusal: async () => null }));

import { POST } from '../test-jmap/route';

function probe(url: string) {
  return POST(new NextRequest('http://localhost/api/setup/test-jmap', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
  }));
}

async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe('POST /api/setup/test-jmap failure reasons', () => {
  it('names a refused connection on localhost', async () => {
    const port = await closedPort();
    const data = await (await probe(`http://127.0.0.1:${port}`)).json();
    expect(data).toMatchObject({ status: 'unreachable', reason: 'refused_local', host: `127.0.0.1:${port}` });
  });

  it('names the internal address when that one was tested', async () => {
    const port = await closedPort();
    const { configManager } = await import('@/lib/admin/config-manager');
    vi.spyOn(configManager, 'get').mockImplementation((key: string, fallback: unknown) => (key === 'jmapInternalServerUrl' ? `http://127.0.0.1:${port}` : fallback) as never);
    const data = await (await probe('https://mail.example.com')).json();
    vi.restoreAllMocks();
    expect(data).toMatchObject({ status: 'unreachable', internal: `127.0.0.1:${port}` });
  });

  it('names a port of another protocol', async () => {
    const data = await (await probe('https://127.0.0.1:993')).json();
    expect(data).toMatchObject({ status: 'unreachable', reason: 'port' });
  });

  it('marks a URL that does not parse', async () => {
    const data = await (await probe('https://mail meridianlabs')).json();
    expect(data).toMatchObject({ status: 'invalid_url', reason: 'malformed' });
  });
});

describe('classifyProbeError', () => {
  const fetchFailed = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });

  it('reads the cause behind "fetch failed"', () => {
    expect(classifyProbeError(fetchFailed('ENOTFOUND'), 'mail.example.com')).toBe('dns');
    expect(classifyProbeError(fetchFailed('ECONNREFUSED'), 'mail.example.com')).toBe('refused');
    expect(classifyProbeError(fetchFailed('ECONNREFUSED'), 'localhost')).toBe('refused_local');
    expect(classifyProbeError(fetchFailed('DEPTH_ZERO_SELF_SIGNED_CERT'), 'mail.example.com')).toBe('tls');
    expect(classifyProbeError(fetchFailed('CERT_HAS_EXPIRED'), 'mail.example.com')).toBe('tls');
    expect(classifyProbeError(fetchFailed('UND_ERR_CONNECT_TIMEOUT'), 'mail.example.com')).toBe('timeout');
    expect(classifyProbeError(fetchFailed('EWHATEVER'), 'mail.example.com')).toBe('other');
  });

  it('treats an abort as a timeout and a foreign redirect as a redirect', () => {
    const abort = Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
    expect(classifyProbeError(abort, 'mail.example.com')).toBe('timeout');
    expect(classifyProbeError(new Error('Redirected to a different host (evil.example)'), 'mail.example.com')).toBe('redirect');
  });
});

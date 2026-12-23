// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { requestActivation } from '../client';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function answer(body: BodyInit) {
  vi.stubEnv('BULWARK_LICENSE_SERVER', 'https://license.test');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { headers: { 'content-type': 'application/json' } })));
}

it('takes a licence, also from an answer as large as it may be', async () => {
  const json = JSON.stringify({ license: 'BWL2.x' });
  answer(json + ' '.repeat(64 * 1024 - json.length));
  expect(await requestActivation('code', 'inst')).toEqual({ ok: true, license: 'BWL2.x' });
});

it('stops reading an answer that is larger, however long it goes on', async () => {
  let sent = 0;
  const cancelled = vi.fn();
  answer(new ReadableStream<Uint8Array>({
    pull(c) {
      if (++sent > 100) c.close();
      else c.enqueue(new Uint8Array(16 * 1024).fill(0x20));
    },
    cancel: cancelled,
  }, { highWaterMark: 0 }));
  expect(await requestActivation('code', 'inst')).toEqual({ ok: false, status: 200, error: 'answer too large' });
  expect(sent).toBeLessThan(10);
  expect(cancelled).toHaveBeenCalledOnce();
});

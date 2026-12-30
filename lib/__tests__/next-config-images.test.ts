import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

// Next serves /_next/image to everyone unless this is set. If a page is to
// use next/image one day, look at what the route may then fetch first.
describe('image optimizer', () => {
  it.each(['', '1'])('is off (lite: "%s")', async (lite) => {
    vi.resetModules();
    vi.stubEnv('NEXT_PUBLIC_BULWARK_LITE', lite);
    vi.stubEnv('NEXT_PUBLIC_LOCALE_PREFIX', 'always');
    expect((await import('../../next.config')).default.images).toEqual({ unoptimized: true });
  });
});

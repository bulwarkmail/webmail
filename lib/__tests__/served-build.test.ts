import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '../browser-navigation';
import { NEW_BUILD_EVENT, isOtherBuild } from '../served-build';

// A tab learns about an update from the next API answer: the server names
// its build in X-Bulwark-Build, and another one than the tab's raises the
// event the reload prompt listens to.

function answeredBy(build: string | null) {
  const headers = new Headers(build ? { 'X-Bulwark-Build': build } : {});
  return vi.fn(async () => new Response('{}', { status: 200, headers }));
}

describe('served build', () => {
  const seen: string[] = [];
  const listener = (event: Event) => seen.push((event as CustomEvent<string>).detail);

  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_BUILD_ID', 'build-a');
    seen.length = 0;
    window.addEventListener(NEW_BUILD_EVENT, listener);
  });
  afterEach(() => {
    window.removeEventListener(NEW_BUILD_EVENT, listener);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('compares the header with the tab build', () => {
    expect(isOtherBuild('build-b', 'build-a')).toBe(true);
    expect(isOtherBuild('build-a', 'build-a')).toBe(false);
    expect(isOtherBuild(null, 'build-a')).toBe(false);
    expect(isOtherBuild(' ', 'build-a')).toBe(false);
    expect(isOtherBuild('build-b', '')).toBe(false);
  });

  it('raises the event when an API answer comes from another build, and only then', async () => {
    vi.stubGlobal('fetch', answeredBy('build-a'));
    await apiFetch('/api/settings');
    vi.stubGlobal('fetch', answeredBy(null));
    await apiFetch('/api/settings');
    await Promise.resolve();
    expect(seen).toEqual([]);

    vi.stubGlobal('fetch', answeredBy('build-b'));
    await apiFetch('/api/settings');
    await Promise.resolve();
    expect(seen).toEqual(['build-b']);
  });

  it('ignores answers from other origins and mocked answers without headers', async () => {
    vi.stubGlobal('fetch', answeredBy('build-b'));
    await apiFetch('https://other.example/api');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) }) as Response));
    await apiFetch('/api/settings');
    await Promise.resolve();
    expect(seen).toEqual([]);
  });
});

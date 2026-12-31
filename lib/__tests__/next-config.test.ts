import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NextConfig } from 'next';

// next.config reads the environment when it loads, so each test loads it
// fresh with the environment it needs.
async function loadConfig(env: Record<string, string | undefined> = {}): Promise<NextConfig> {
  vi.resetModules();
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const { default: config } = await import('../../next.config');
  return config;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

// The amd64 and arm64 builds of one release run the same code. Each must get
// the same build id, or a load balancer sending a tab's /api/version check to
// the other architecture makes the tab announce a new version (#1531).
describe('build id', () => {
  async function buildIdFor(seed: string | undefined): Promise<string> {
    await loadConfig({ BULWARK_BUILD_ID: '', BULWARK_BUILD_SEED: seed ?? '' });
    return process.env.BULWARK_BUILD_ID ?? '';
  }

  it('is the same for two builds with the same seed', async () => {
    const first = await buildIdFor('abc123-42-1');
    const second = await buildIdFor('abc123-42-1');
    expect(first).toMatch(/^[\w-]{16}$/);
    expect(second).toBe(first);
    expect(first).not.toContain('abc123');
  });

  it('differs between seeds, and between unseeded builds', async () => {
    expect(await buildIdFor('abc123-42-1')).not.toBe(await buildIdFor('abc123-43-1'));
    expect(await buildIdFor(undefined)).not.toBe(await buildIdFor(undefined));
  });

  it('gets one seed per workflow run in every image build', () => {
    const root = join(__dirname, '..', '..');
    expect(readFileSync(join(root, 'Dockerfile'), 'utf-8')).toMatch(/ARG BULWARK_BUILD_SEED=\s+ENV BULWARK_BUILD_SEED=\$BULWARK_BUILD_SEED/);
    for (const workflow of ['docker-publish.yml', 'docker-publish-releases.yml']) {
      const text = readFileSync(join(root, '.github', 'workflows', workflow), 'utf-8');
      const builds = text.split('build-args: |').length - 1;
      const seeded = text.split('BULWARK_BUILD_SEED=${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}').length - 1;
      expect(builds, workflow).toBeGreaterThan(0);
      expect(seeded, workflow).toBe(builds);
    }
  });
});

// Next serves /_next/image to everyone unless this is set. If a page is to
// use next/image one day, look at what the route may then fetch first.
describe('image optimizer', () => {
  it.each(['', '1'])('is off (lite: "%s")', async (lite) => {
    expect((await loadConfig({ NEXT_PUBLIC_BULWARK_LITE: lite, NEXT_PUBLIC_LOCALE_PREFIX: 'always' })).images).toEqual({ unoptimized: true });
  });
});

describe('webpack build worker', () => {
  // Next turns the workers off for a config with a webpack hook unless the
  // option is set, and the Docker build then runs out of heap (#1510).
  it('stays on although next-intl adds a webpack hook', async () => {
    const config = await loadConfig();
    expect(config.webpack).toBeTypeOf('function');
    expect(config.experimental?.webpackBuildWorker).toBe(true);
  });
});

describe('Next static asset CORS', () => {
  it.each([undefined, '/webmail'])('allows opaque plugin sandboxes with basePath %s', async (basePath) => {
    const config = await loadConfig({ NEXT_PUBLIC_BASE_PATH: basePath });
    const rules = await config.headers?.();

    expect(config.basePath).toBe(basePath);
    expect(rules?.filter((rule) => rule.source.includes('_next/static'))).toEqual([
      {
        source: '/_next/static/:path*',
        headers: [{ key: 'Access-Control-Allow-Origin', value: '*' }],
      },
    ]);
  });

  it('does not add CORS headers to application or API routes', async () => {
    const config = await loadConfig({ NEXT_PUBLIC_BASE_PATH: '/webmail' });
    const rules = await config.headers?.();
    const corsRules = rules?.filter((rule) =>
      rule.headers.some((header) => header.key.toLowerCase() === 'access-control-allow-origin')
    );

    // The plugin sandbox's prebuilt, content-hashed script and stylesheet
    // (scripts/build-plugin-sandbox.mjs) are public static files too.
    expect(corsRules?.map((rule) => rule.source)).toEqual(['/_next/static/:path*', '/plugin-sandbox-assets/:path*']);
  });
});

describe('X-Powered-By header', () => {
  it('names Bulwark instead of Next.js, without a version', async () => {
    const config = await loadConfig();
    const rules = (await config.headers?.()) ?? [];
    const poweredBy = rules.flatMap((rule) =>
      rule.headers
        .filter((header) => header.key.toLowerCase() === 'x-powered-by')
        .map((header) => ({ source: rule.source, value: header.value }))
    );

    expect(config.poweredByHeader).toBe(false);
    expect(poweredBy).toEqual([{ source: '/:path*', value: 'bulwarkmail.org' }]);
  });
});

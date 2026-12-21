import { beforeEach, describe, expect, it, vi } from 'vitest';

// Sender icons may be drawn at the first render with the mode the config
// said on the last visit; everything else waits for the config (#903).
describe('the remembered third-party mode', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  it('stays closed when nothing is remembered', async () => {
    const mode = await import('@/lib/third-party-mode');
    expect(mode.senderIconsMayLoad()).toBe(false);
  });

  it('lets sender icons load before the config when the last visit had the mode off, and nothing else', async () => {
    const before = await import('@/lib/third-party-mode');
    before.setNoThirdPartyTraffic(false);

    vi.resetModules();
    const mode = await import('@/lib/third-party-mode');
    expect(mode.thirdPartyModeState()).toBe('unknown');
    expect(mode.senderIconsMayLoad()).toBe(true);
    expect(mode.noThirdPartyTraffic()).toBe(true);

    // The config now says on: only the config counts.
    mode.setNoThirdPartyTraffic(true);
    expect(mode.senderIconsMayLoad()).toBe(false);
  });
});

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// #2315: Lite has no admin console, so Settings > Reading offers "Show Stalwart
// spam score". The build flags, config loading and header checks are the real
// ones; resetting the modules stands in for a reload of the page.

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
}));
vi.mock('@/lib/browser-navigation', async (original) => ({
  ...(await original<typeof import('@/lib/browser-navigation')>()),
  apiFetch: mocks.apiFetch,
}));
vi.mock('@/components/settings/settings-section', async (original) => ({
  ...(await original<typeof import('@/components/settings/settings-section')>()),
  SettingsSection: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/settings/downloads-settings', () => ({ DownloadsSettings: () => null }));

// Each case loads the app's modules anew, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

const TOGGLE = 'settings-stalwart-spam-score';

/** What config.json (Lite) or /api/config (full edition) says. */
let served: Record<string, unknown> = {};

/** Loads the app as a page load does: the settings store, then the config. */
async function load() {
  vi.resetModules();
  const { useSettingsStore } = await import('@/stores/settings-store');
  const { fetchConfig } = await import('@/hooks/use-config');
  await fetchConfig();
  const { ReadingSettings } = await import('@/components/settings/reading-settings');
  const { JMAPClient } = await import('@/lib/jmap/client');

  /** The spam score and AI verdict of a delivered message, as the message details get them. */
  const read = async () => {
    const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
    Object.assign(client, { accountId: 'me', capabilities: { 'urn:ietf:params:jmap:core': { maxObjectsInGet: 50 } } });
    vi.spyOn(client as unknown as { request: (c: [string, unknown, string][]) => Promise<unknown> }, 'request')
      .mockImplementation(async (calls) => ({
        methodResponses: calls.map(([method, , id]) => [method, {
          list: [{
            id: 'm1',
            threadId: 't1',
            receivedAt: '2026-11-16T09:00:00Z',
            from: [{ email: 'sender@sender.example' }],
            keywords: {},
            // What Stalwart writes on delivery, its spam block below its own Received line.
            headers: [
              { name: 'X-Spam-Status', value: ' No' },
              { name: 'Received', value: ' from mail.sender.example (mail.sender.example [192.0.2.1]) by mx.example.org (Stalwart SMTP) with ESMTPS id 3F2A1B9C0D; Mon, 16 Nov 2026 09:00:00 +0000' },
              { name: 'X-Spam-Result', value: ' DMARC_POLICY_ALLOW (-0.50)' },
              { name: 'X-Spam-AI', value: ' legitimate; p=0.99' },
              { name: 'X-Spam-Score', value: ' ham, score=-5.50' },
            ],
          }],
        }, id]),
      }));
    const email = await client.getEmail('m1');
    return { score: email?.spamScore, verdict: email?.spamLLM?.verdict };
  };

  return { useSettingsStore, ReadingSettings, read };
}

const SHOWN = { score: -5.5, verdict: 'Legitimate' };
const HIDDEN = { score: undefined, verdict: undefined };

beforeEach(() => {
  localStorage.clear();
  served = {};
  mocks.apiFetch.mockReset();
  mocks.apiFetch.mockImplementation(async (url) => {
    if (url.startsWith('/config.json')) return Response.json(served);
    if (url.startsWith('/api/config')) return Response.json(createConfig(served));
    return new Response(null, { status: 404 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe.each(['static', 'stalwart'])('Lite (%s): show Stalwart spam score', (target) => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_BULWARK_LITE', '1');
    vi.stubEnv('NEXT_PUBLIC_LITE_TARGET', target);
  });

  it('is off by default, turns on and off, and stays so after a reload', async () => {
    let app = await load();
    render(<app.ReadingSettings />);
    expect(screen.getByTestId(TOGGLE).getAttribute('aria-checked')).toBe('false');
    expect(await app.read()).toEqual(HIDDEN);

    fireEvent.click(screen.getByTestId(TOGGLE));
    expect(app.useSettingsStore.getState().stalwartSpamHeaders).toBe(true);
    expect(await app.read()).toEqual(SHOWN);

    cleanup();
    app = await load();
    render(<app.ReadingSettings />);
    expect(screen.getByTestId(TOGGLE).getAttribute('aria-checked')).toBe('true');
    expect(await app.read()).toEqual(SHOWN);

    fireEvent.click(screen.getByTestId(TOGGLE));
    expect(await app.read()).toEqual(HIDDEN);
    cleanup();
    app = await load();
    expect(app.useSettingsStore.getState().stalwartSpamHeaders).toBe(false);
    expect(await app.read()).toEqual(HIDDEN);
  });

  it('follows config.json until the user chooses, who can turn it off', async () => {
    served = { stalwartSpamHeaders: true };
    let app = await load();
    render(<app.ReadingSettings />);
    expect(screen.getByTestId(TOGGLE).getAttribute('aria-checked')).toBe('true');
    expect(await app.read()).toEqual(SHOWN);

    fireEvent.click(screen.getByTestId(TOGGLE));
    cleanup();
    app = await load();
    expect(await app.read()).toEqual(HIDDEN);
  });

  it('is kept on this device: not exported, and left alone by a settings file', async () => {
    const app = await load();
    app.useSettingsStore.getState().updateSetting('stalwartSpamHeaders', true);
    expect(JSON.parse(app.useSettingsStore.getState().exportSettings())).not.toHaveProperty('stalwartSpamHeaders');

    app.useSettingsStore.getState().importSettings(JSON.stringify({ stalwartSpamHeaders: false }));
    expect(app.useSettingsStore.getState().stalwartSpamHeaders).toBe(true);
  });
});

describe('full edition', () => {
  beforeEach(() => vi.stubEnv('NEXT_PUBLIC_BULWARK_LITE', '0'));

  it('has no toggle, and a stored choice changes nothing', async () => {
    localStorage.setItem('settings-storage', JSON.stringify({ state: { stalwartSpamHeaders: true }, version: 18 }));
    let app = await load();
    render(<app.ReadingSettings />);
    expect(screen.queryByTestId(TOGGLE)).toBeNull();
    expect(await app.read()).toEqual(HIDDEN);

    served = { stalwartSpamHeaders: true };
    localStorage.setItem('settings-storage', JSON.stringify({ state: { stalwartSpamHeaders: false }, version: 18 }));
    app = await load();
    expect(await app.read()).toEqual(SHOWN);
  });
});

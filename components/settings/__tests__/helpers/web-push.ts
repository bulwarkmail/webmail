import { vi } from 'vitest';

/**
 * A browser without Web Push, for `vi.mock`:
 *
 *   vi.mock('@/lib/web-push', async () => (await import('./helpers/web-push')).noWebPush());
 */
export const noWebPush = () => ({
  WebPushUnsupportedError: class WebPushUnsupportedError extends Error {},
  isWebPushSupported: () => false,
  isWebPushEnabled: vi.fn(async () => false),
  enableWebPush: vi.fn(),
  enableWebPushForAccounts: vi.fn(),
  disableWebPush: vi.fn(),
  listPushDevices: vi.fn(async () => []),
  mailAccountsWithoutPush: vi.fn(() => []),
  revokePushDevice: vi.fn(),
  serverSupportsEmailPush: vi.fn(() => false),
});

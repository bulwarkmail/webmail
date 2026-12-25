import { beforeEach, expect, it, vi } from 'vitest';

// A security fetch or change still running for the previous account must not
// fill the page of the account switched to.

let release!: () => void;
let answer: unknown[] | null = null;
vi.mock('@/lib/stalwart/jmap-passthrough', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/stalwart/jmap-passthrough')>();
  return {
    ...actual,
    stalwartJmap: vi.fn(async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return answer ?? [
        ['x:AccountPassword/get', { list: [{ otpAuth: { otpUrl: 'otpauth://totp/a' } }] }, '0'],
        ['x:AppPassword/query', { ids: [] }, '1'],
        ['x:ApiKey/query', { ids: [] }, '2'],
      ];
    }),
  };
});

import { useAccountSecurityStore } from '@/stores/account-security-store';
import { useAuthStore } from '@/stores/auth-store';
import { clearAllStores } from '@/lib/account-state-manager';
import { stalwartJmap } from '@/lib/stalwart/jmap-passthrough';

beforeEach(() => {
  answer = null;
  vi.mocked(stalwartJmap).mockClear();
});

it('drops an auth-info answer that arrives after the stores were cleared', async () => {
  useAuthStore.setState({ client: {
    getAccountId: () => 'acc-a',
    hasAccountCapability: (cap: string) => cap === 'urn:stalwart:jmap',
  } as never });
  const pending = useAccountSecurityStore.getState().fetchAuthInfo();

  clearAllStores(); // switch to another account
  release();
  await pending;

  expect(useAccountSecurityStore.getState().otpEnabled).toBe(false);
});

type Store = ReturnType<typeof useAccountSecurityStore.getState>;
const changed = (method: string) => [[method, { updated: { singleton: null } }, '0']];
const refused = (method: string) => [[method, { notUpdated: { singleton: { type: 'forbidden' } } }, '0']];
const ACTIONS: Array<[string, unknown[], (store: Store) => Promise<unknown>]> = [
  ['two-factor sign-in turned on', changed('x:AccountPassword/set'), (s) => s.enableTotp('pw', 'otpauth://totp/a', '123456')],
  ['two-factor sign-in turned off', changed('x:AccountPassword/set'), (s) => s.disableTotp('pw', '123456')],
  ['a new password', changed('x:AccountPassword/set'), (s) => s.changePassword('pw', 'new-pw')],
  ['a refused password', refused('x:AccountPassword/set'), (s) => s.changePassword('pw', 'new-pw')],
  ['a new name', changed('x:AccountSettings/set'), (s) => s.updateDisplayName('Name of A')],
  ['encryption turned off', changed('x:AccountSettings/set'), (s) => s.updateEncryptionAtRest({ type: 'Disabled' })],
  ['a new app password', [['x:AppPassword/set', { created: { new: { id: 'p1', secret: 'fake' } } }, '0']], (s) => s.createAppPassword({ description: 'Phone' })],
  ['a removed API key', [['x:ApiKey/set', { destroyed: ['k1'] }, '0']], (s) => s.removeApiKey('k1')],
  ['a new public key', [['x:PublicKey/set', { created: { new1: { id: 'k1' } } }, '0']], (s) => s.createPublicKey({ description: 'Key', key: 'fake' })],
  ['a removed public key', [['x:PublicKey/set', { destroyed: ['k1'] }, '0']], (s) => s.removePublicKey('k1')],
];

it.each(ACTIONS)('leaves the next account\'s page alone when the answer to %s comes after a switch', async (_name, response, run) => {
  answer = response;
  useAuthStore.setState({ client: {
    getAccountId: () => 'acc-a',
    hasAccountCapability: (cap: string) => cap === 'urn:stalwart:jmap',
  } as never });
  const pending = run(useAccountSecurityStore.getState()).catch(() => {});

  clearAllStores(); // switch to another account, which is saving something itself
  useAccountSecurityStore.setState({ otpEnabled: true, displayName: 'Name of B', isSaving: true });
  const next = useAccountSecurityStore.getState();
  release();
  await pending;

  expect(useAccountSecurityStore.getState()).toEqual(next);
  expect(stalwartJmap).toHaveBeenCalledTimes(1);
});

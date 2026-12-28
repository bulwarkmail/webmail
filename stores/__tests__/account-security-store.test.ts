import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/stalwart/jmap-passthrough', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/stalwart/jmap-passthrough')>()),
  stalwartJmap: vi.fn(),
  turnOffTwoStepWithCode: vi.fn(async () => {}),
}));

// The passthrough check reads the server config; without this it waits for
// a real fetch to fail.
vi.mock('@/hooks/use-config', () => ({ fetchConfig: async () => ({}) }));

const updateBasicPassword = vi.fn(async (_password: string) => {});
const moveBasicSessionToTokens = vi.fn(async (_password: string, _code: string) => {});
const auth = vi.hoisted(() => ({ isDemoMode: false, mayManage: true }));

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: {
    getState: () => ({
      updateBasicPassword,
      moveBasicSessionToTokens,
      activeAccountId: 'me',
      isDemoMode: auth.isDemoMode,
      client: {
        getAccountId: () => 'acc-primary',
        hasAccountCapability: (cap: string) => auth.mayManage && cap === 'urn:stalwart:jmap',
      },
    }),
  },
}));
vi.mock('@/stores/account-store', () => ({
  useAccountStore: {
    getState: () => ({ getAccountById: () => ({ cookieSlot: 2, serverUrl: 'https://mail.example.com', username: 'me@example.com' }) }),
  },
}));

import { useAccountSecurityStore } from '../account-security-store';
import { stalwartJmap, turnOffTwoStepWithCode } from '@/lib/stalwart/jmap-passthrough';

const mockedJmap = stalwartJmap as unknown as ReturnType<typeof vi.fn>;

/** The answers to fetchAuthInfo of an account without TOTP, app passwords or API keys. */
const authInfo = [
  ['x:AccountPassword/get', { list: [{ otpAuth: {} }] }, '0'],
  ['x:AppPassword/query', { ids: [] }, '1'],
  ['x:ApiKey/query', { ids: [] }, '2'],
];

function resetStore() {
  useAccountSecurityStore.getState().clearState();
}

describe('account-security-store', () => {
  beforeEach(() => {
    mockedJmap.mockReset();
    resetStore();
    auth.isDemoMode = false;
    auth.mayManage = true;
    vi.mocked(turnOffTwoStepWithCode).mockClear();
  });
  afterEach(() => { vi.restoreAllMocks(); });

  describe('probe', () => {
    it('sets isStalwart=true when the account has the urn:stalwart:jmap capability', async () => {
      const ok = await useAccountSecurityStore.getState().probe();
      expect(ok).toBe(true);
      expect(useAccountSecurityStore.getState().isStalwart).toBe(true);
      expect(useAccountSecurityStore.getState().isProbing).toBe(false);
    });
  });

  describe('fetchAuthInfo', () => {
    it('reports TOTP enabled when AccountPassword singleton has otpUrl', async () => {
      mockedJmap.mockResolvedValueOnce([
        ['x:AccountPassword/get', { list: [{ id: 'singleton', otpAuth: { otpUrl: 'otpauth://totp/x' } }] }, '0'],
        ['x:AppPassword/query', { ids: [] }, '1'],
        ['x:ApiKey/query', { ids: [] }, '2'],
      ]);

      await useAccountSecurityStore.getState().fetchAuthInfo();

      expect(useAccountSecurityStore.getState().otpEnabled).toBe(true);
      expect(useAccountSecurityStore.getState().appPasswords).toEqual([]);
      expect(useAccountSecurityStore.getState().apiKeys).toEqual([]);
    });

    it('reports TOTP disabled when otpAuth is empty', async () => {
      mockedJmap.mockResolvedValueOnce([
        ['x:AccountPassword/get', { list: [{ id: 'singleton', otpAuth: {} }] }, '0'],
        ['x:AppPassword/query', { ids: [] }, '1'],
        ['x:ApiKey/query', { ids: [] }, '2'],
      ]);

      await useAccountSecurityStore.getState().fetchAuthInfo();

      expect(useAccountSecurityStore.getState().otpEnabled).toBe(false);
    });

    it('resolves app password and api key rows via a single follow-up batch when queries return ids', async () => {
      mockedJmap
        .mockResolvedValueOnce([
          ['x:AccountPassword/get', { list: [{ otpAuth: {} }] }, '0'],
          ['x:AppPassword/query', { ids: ['p1'] }, '1'],
          ['x:ApiKey/query', { ids: ['k1'] }, '2'],
        ])
        .mockResolvedValueOnce([
          ['x:AppPassword/get', {
            list: [{
              id: 'p1',
              description: 'Thunderbird',
              createdAt: '2026-01-01T00:00:00Z',
              expiresAt: null,
              allowedIps: { '10.0.0.1': true },
            }],
          }, 'app'],
          ['x:ApiKey/get', {
            list: [{
              id: 'k1',
              description: 'CI bot',
              createdAt: '2026-02-01T00:00:00Z',
              expiresAt: '2027-01-01T00:00:00Z',
              allowedIps: {},
            }],
          }, 'key'],
        ]);

      await useAccountSecurityStore.getState().fetchAuthInfo();

      const pw = useAccountSecurityStore.getState().appPasswords[0];
      expect(pw).toMatchObject({
        id: 'p1',
        description: 'Thunderbird',
        createdAt: '2026-01-01T00:00:00Z',
        expiresAt: null,
        allowedIps: ['10.0.0.1'],
      });
      const k = useAccountSecurityStore.getState().apiKeys[0];
      expect(k).toMatchObject({
        id: 'k1',
        description: 'CI bot',
        expiresAt: '2027-01-01T00:00:00Z',
        allowedIps: [],
      });
      expect(mockedJmap).toHaveBeenCalledTimes(2);
    });

    it('records error on failure and clears loading flag', async () => {
      mockedJmap.mockRejectedValueOnce(new Error('boom'));

      await useAccountSecurityStore.getState().fetchAuthInfo();

      expect(useAccountSecurityStore.getState().isLoadingAuth).toBe(false);
      expect(useAccountSecurityStore.getState().error).toBe('boom');
    });
  });

  describe('fetchCryptoInfo', () => {
    it('defaults to Disabled when @type is missing or unknown', async () => {
      mockedJmap.mockResolvedValueOnce([
        ['x:AccountSettings/get', { list: [{ encryptionAtRest: null }] }, '0'],
      ]);

      await useAccountSecurityStore.getState().fetchCryptoInfo();

      expect(useAccountSecurityStore.getState().encryptionConfig.type).toBe('Disabled');
    });

    it('reads the Enabled type', async () => {
      mockedJmap.mockResolvedValueOnce([
        ['x:AccountSettings/get', { list: [{ encryptionAtRest: { '@type': 'Enabled', publicKey: 'k1', headerProtection: 'noConfidentiality' } }] }, '0'],
      ]);

      await useAccountSecurityStore.getState().fetchCryptoInfo();

      expect(useAccountSecurityStore.getState().encryptionConfig).toMatchObject({ type: 'Enabled', publicKeyId: 'k1' });
    });
  });

  // Answers each method call from a handler, so a test can play a server.
  type Call = [string, Record<string, unknown>, string];
  function serve(handlers: Record<string, (args: Record<string, unknown>) => unknown>) {
    mockedJmap.mockImplementation(async (calls: Call[]) =>
      calls.map(([method, args, id]) => [method, handlers[method]?.(args) ?? { ids: [], list: [] }, id]),
    );
  }
  const sentCalls = (method: string) =>
    mockedJmap.mock.calls.flatMap(([calls]) => (calls as Call[]).filter((c) => c[0] === method).map((c) => c[1]));

  describe('createPublicKey', () => {
    it('leaves out emailAddresses, which Stalwart 1.1.0 sets from the key', async () => {
      serve({ 'x:PublicKey/set': () => ({ created: { new1: { id: 'pk1' } } }) });

      const id = await useAccountSecurityStore.getState().createPublicKey({ description: 'Mine', key: 'ARMORED' });

      expect(id).toBe('pk1');
      const create = (sentCalls('x:PublicKey/set')[0].create as Record<string, Record<string, unknown>>).new1;
      expect(create).toEqual({ description: 'Mine', key: 'ARMORED' });
    });

    it('still sends addresses when the caller names some', async () => {
      serve({ 'x:PublicKey/set': () => ({ created: { new1: { id: 'pk1' } } }) });

      await useAccountSecurityStore.getState().createPublicKey({ description: 'Mine', key: 'ARMORED', emailAddresses: ['a@example.com'] });

      const create = (sentCalls('x:PublicKey/set')[0].create as Record<string, Record<string, unknown>>).new1;
      expect(create.emailAddresses).toEqual({ 'a@example.com': true });
    });

    const serverSetRefused = (properties: string[]) => ({
      notCreated: { new1: { type: 'invalidPatch', description: 'Cannot modify server set property', properties } },
    });
    const sentCreates = () =>
      sentCalls('x:PublicKey/set').map((args) => (args.create as Record<string, Record<string, unknown>>).new1);

    it('drops addresses and expiry once when Stalwart refuses them as server-set', async () => {
      serve({
        'x:PublicKey/set': (args) => {
          const create = (args.create as Record<string, Record<string, unknown>>).new1;
          // Like Stalwart 1.1.0, name only the first server-set property sent.
          const sent = ['emailAddresses', 'expiresAt'].filter((p) => p in create);
          return sent.length ? serverSetRefused(sent.slice(0, 1)) : { created: { new1: { id: 'pk1' } } };
        },
      });

      const id = await useAccountSecurityStore.getState().createPublicKey({
        description: 'Mine', key: 'ARMORED', emailAddresses: ['a@example.com'], expiresAt: '2030-01-01T00:00:00Z',
      });

      expect(id).toBe('pk1');
      expect(sentCreates()).toEqual([
        { description: 'Mine', key: 'ARMORED', emailAddresses: { 'a@example.com': true }, expiresAt: '2030-01-01T00:00:00Z' },
        { description: 'Mine', key: 'ARMORED' },
      ]);
    });

    it('does not retry when another property is refused', async () => {
      serve({ 'x:PublicKey/set': () => serverSetRefused(['key']) });

      await expect(
        useAccountSecurityStore.getState().createPublicKey({ description: 'Mine', key: 'ARMORED', expiresAt: '2030-01-01T00:00:00Z' }),
      ).rejects.toThrow('Cannot modify server set property');
      expect(sentCreates()).toHaveLength(1);
    });
  });

  describe('updateEncryptionAtRest', () => {
    const sentTypes = () =>
      sentCalls('x:AccountSettings/set').map(
        (args) => ((args.update as Record<string, Record<string, Record<string, unknown>>>).singleton.encryptionAtRest)['@type'],
      );

    it('sends Enabled with the key', async () => {
      serve({ 'x:AccountSettings/set': () => ({ updated: { singleton: null } }) });

      await useAccountSecurityStore.getState().updateEncryptionAtRest({ type: 'Enabled', publicKeyId: 'pk1' });

      expect(sentTypes()).toEqual(['Enabled']);
      const enc = (sentCalls('x:AccountSettings/set')[0].update as Record<string, Record<string, unknown>>).singleton.encryptionAtRest;
      expect(enc).toEqual({ '@type': 'Enabled', publicKey: 'pk1', encryptOnAppend: false, allowSpamTraining: false });
    });

    it('does not retry other refusals and reports the server message', async () => {
      serve({
        'x:AccountSettings/set': () => ({
          notUpdated: { singleton: { type: 'invalidProperties', description: 'The selected public key does not exist.', properties: ['encryptionAtRest'] } },
        }),
      });

      await expect(
        useAccountSecurityStore.getState().updateEncryptionAtRest({ type: 'Enabled', publicKeyId: 'missing' }),
      ).rejects.toThrow('The selected public key does not exist.');
      expect(sentTypes()).toEqual(['Enabled']);
    });

    it('sends Disabled as is', async () => {
      serve({ 'x:AccountSettings/set': () => ({ updated: { singleton: null } }) });

      await useAccountSecurityStore.getState().updateEncryptionAtRest({ type: 'Disabled' });

      expect(sentTypes()).toEqual(['Disabled']);
    });
  });

  describe('fetchPrincipal', () => {
    // Demo Contacts and Calendar logged "Failed to fetch principal: Not
    // authenticated": the demo has no server session for the passthrough.
    it('does not ask the server in demo mode, and stays quiet', async () => {
      auth.isDemoMode = true;
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      await useAccountSecurityStore.getState().fetchPrincipal();
      expect(mockedJmap).not.toHaveBeenCalled();
      expect(useAccountSecurityStore.getState().error).toBeNull();
      expect(consoleError).not.toHaveBeenCalled();
    });

    it('combines primary name with enabled aliases', async () => {
      mockedJmap.mockResolvedValueOnce([
        ['x:AccountSettings/get', { list: [{ id: 'singleton', description: 'Display User' }] }, 's'],
        ['x:Account/get', {
          list: [{
            name: 'user@example.com',
            description: 'Stale Admin Copy',
            aliases: {
              a1: { name: 'alias1@example.com', enabled: true },
              a2: { name: 'alias2@example.com', enabled: false },
              a3: { name: 'alias3@example.com', enabled: true },
            },
          }],
        }, '0'],
      ]);

      await useAccountSecurityStore.getState().fetchPrincipal();

      const state = useAccountSecurityStore.getState();
      expect(state.displayName).toBe('Display User');
      expect(state.emails).toEqual(['user@example.com', 'alias1@example.com', 'alias3@example.com']);
    });

    it('reads the name from AccountSettings when x:Account/get is forbidden for this user', async () => {
      mockedJmap.mockResolvedValueOnce([
        ['x:AccountSettings/get', { list: [{ id: 'singleton', description: 'Plain User' }] }, 's'],
        ['error', { type: 'forbidden', description: 'You are not authorized to perform this action' }, '0'],
      ]);

      await useAccountSecurityStore.getState().fetchPrincipal();

      const state = useAccountSecurityStore.getState();
      expect(state.displayName).toBe('Plain User');
      expect(state.emails).toEqual([]);
      expect(state.error).toBeNull();
      expect(mockedJmap.mock.calls[0][0][0]).toEqual(
        ['x:AccountSettings/get', { accountId: 'acc-primary', ids: ['singleton'] }, 's'],
      );
    });

    it('swallows forbidden errors (non-admins cannot read their own Account) without setting error', async () => {
      mockedJmap.mockRejectedValueOnce(new Error('Forbidden: missing sysAccountGet permission'));

      await useAccountSecurityStore.getState().fetchPrincipal();

      expect(useAccountSecurityStore.getState().error).toBeNull();
    });

    it('recognises the forbidden method error Stalwart actually sends and stays quiet', async () => {
      // The passthrough surfaces a JMAP method error as Error(description)
      // with the type alongside - the description never says "forbidden".
      const refused = Object.assign(new Error('You are not authorized to perform this action'), {
        status: 200,
        methodError: { type: 'forbidden', description: 'You are not authorized to perform this action' },
      });
      mockedJmap.mockRejectedValueOnce(refused);
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      await useAccountSecurityStore.getState().fetchPrincipal();

      expect(useAccountSecurityStore.getState().error).toBeNull();
      expect(consoleError).not.toHaveBeenCalled();
    });

    it('records non-forbidden errors', async () => {
      mockedJmap.mockRejectedValueOnce(new Error('network down'));
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      await useAccountSecurityStore.getState().fetchPrincipal();

      expect(useAccountSecurityStore.getState().error).toBe('network down');
      expect(consoleError).toHaveBeenCalledTimes(1);
    });
  });

  describe('changePassword', () => {
    it('calls x:AccountPassword/set with currentSecret and secret', async () => {
      mockedJmap.mockResolvedValueOnce([
        ['x:AccountPassword/set', { updated: { singleton: null } }, '0'],
      ]);

      await useAccountSecurityStore.getState().changePassword('old', 'new');

      const calls = mockedJmap.mock.calls[0][0];
      expect(calls).toEqual([[
        'x:AccountPassword/set',
        {
          accountId: 'acc-primary',
          update: { singleton: { currentSecret: 'old', secret: 'new' } },
        },
        '0',
      ]]);
    });

    it('sends the current TOTP code as otpAuth/otpCode so TOTP stays on', async () => {
      mockedJmap.mockResolvedValueOnce([
        ['x:AccountPassword/set', { updated: { singleton: null } }, '0'],
      ]);

      await useAccountSecurityStore.getState().changePassword('old', 'new', ' 123456 ');
      expect(updateBasicPassword).toHaveBeenCalledWith('new');

      const args = mockedJmap.mock.calls[0][0][0][1];
      expect(args.update.singleton).toEqual({ currentSecret: 'old', secret: 'new', 'otpAuth/otpCode': '123456' });
    });

    it('propagates errors and records state', async () => {
      mockedJmap.mockRejectedValueOnce(new Error('forbidden'));

      await expect(useAccountSecurityStore.getState().changePassword('x', 'y')).rejects.toThrow('forbidden');
      expect(useAccountSecurityStore.getState().error).toBe('forbidden');
      expect(useAccountSecurityStore.getState().isSaving).toBe(false);
    });

    it('throws the server message when the set comes back as notUpdated (HTTP 200)', async () => {
      mockedJmap.mockResolvedValueOnce([
        ['x:AccountPassword/set', {
          notUpdated: { singleton: { type: 'invalidProperties', description: 'Current password is incorrect' } },
        }, '0'],
      ]);

      await expect(
        useAccountSecurityStore.getState().changePassword('wrong', 'new'),
      ).rejects.toThrow('Current password is incorrect');
      expect(useAccountSecurityStore.getState().error).toBe('Current password is incorrect');
      expect(useAccountSecurityStore.getState().isSaving).toBe(false);
    });
  });

  describe('updateDisplayName', () => {
    it('patches AccountSettings.description and updates local state', async () => {
      mockedJmap.mockResolvedValueOnce([
        ['x:AccountSettings/set', { updated: { singleton: null } }, '0'],
      ]);

      await useAccountSecurityStore.getState().updateDisplayName('New Name');

      expect(useAccountSecurityStore.getState().displayName).toBe('New Name');
      const args = mockedJmap.mock.calls[0][0][0][1];
      expect(args).toEqual({ accountId: 'acc-primary', update: { singleton: { description: 'New Name' } } });
    });

    it('throws when the server refuses the update', async () => {
      useAccountSecurityStore.setState({ displayName: 'Old' });
      mockedJmap.mockResolvedValueOnce([
        ['x:AccountSettings/set', { notUpdated: { singleton: { type: 'forbidden', description: 'Operation not allowed.' } } }, '0'],
      ]);

      await expect(useAccountSecurityStore.getState().updateDisplayName('New')).rejects.toThrow('Operation not allowed.');
      expect(useAccountSecurityStore.getState().displayName).toBe('Old');
    });
  });

  describe('enableTotp / disableTotp', () => {
    it('enableTotp sends currentSecret + otpAuth.otpUrl + otpCode', async () => {
      mockedJmap.mockResolvedValueOnce([
        ['x:AccountPassword/set', { updated: { singleton: null } }, '0'],
      ]);

      await useAccountSecurityStore.getState().enableTotp('pw', 'otpauth://totp/x?secret=S', '123456');

      expect(useAccountSecurityStore.getState().otpEnabled).toBe(true);
      const args = mockedJmap.mock.calls[0][0][0][1];
      expect(args.update.singleton).toEqual({
        currentSecret: 'pw',
        otpAuth: { otpUrl: 'otpauth://totp/x?secret=S', otpCode: '123456' },
      });
    });

    it('disableTotp clears otpUrl', async () => {
      useAccountSecurityStore.setState({ otpEnabled: true });
      mockedJmap.mockResolvedValueOnce([
        ['x:AccountPassword/set', { updated: { singleton: null } }, '0'],
      ]);

      await useAccountSecurityStore.getState().disableTotp('pw');

      expect(useAccountSecurityStore.getState().otpEnabled).toBe(false);
      const args = mockedJmap.mock.calls[0][0][0][1];
      expect(args.update.singleton).toEqual({ currentSecret: 'pw', otpAuth: { otpUrl: null } });
    });

    it('disableTotp sends the current code', async () => {
      mockedJmap.mockResolvedValueOnce([
        ['x:AccountPassword/set', { updated: { singleton: null } }, '0'],
      ]);

      await useAccountSecurityStore.getState().disableTotp('pw', '654321');

      const args = mockedJmap.mock.calls[0][0][0][1];
      expect(args.update.singleton).toEqual({ currentSecret: 'pw', otpAuth: { otpUrl: null, otpCode: '654321' } });
      expect(turnOffTwoStepWithCode).not.toHaveBeenCalled();
    });

    it('enableTotp takes the session over to tokens, and says when that failed', async () => {
      mockedJmap.mockResolvedValue([['x:AccountPassword/set', { updated: { singleton: null } }, '0']]);
      const enable = () => useAccountSecurityStore.getState().enableTotp('pw', 'otpauth://totp/x?secret=S', '123456');

      expect(await enable()).toBe(true);
      expect(moveBasicSessionToTokens).toHaveBeenCalledWith('pw', '123456');

      moveBasicSessionToTokens.mockRejectedValueOnce(new Error('TOKEN_EXCHANGE_FAILED'));
      expect(await enable()).toBe(false);
      expect(useAccountSecurityStore.getState().otpEnabled).toBe(true);
    });

    it.each([
      ['a password session, refused without the code', () => mockedJmap.mockRejectedValueOnce(Object.assign(new Error('HTTP 402'), { status: 402 }))],
      ['tokens without a right to the settings', () => mockedJmap.mockRejectedValueOnce(Object.assign(new Error('no'), { status: 200, methodError: { type: 'forbidden' } }))],
      ['a sign-in with a code, which sees no settings', () => { auth.mayManage = false; }],
    ])('disableTotp signs in for the change with what was typed: %s', async (_name, session) => {
      useAccountSecurityStore.setState({ otpEnabled: true });
      session();

      await useAccountSecurityStore.getState().disableTotp('pw', ' 654321 ');

      expect(turnOffTwoStepWithCode).toHaveBeenCalledWith({
        slot: 2, accountId: 'acc-primary', serverUrl: 'https://mail.example.com', username: 'me@example.com', password: 'pw', code: '654321',
      });
      expect(useAccountSecurityStore.getState().otpEnabled).toBe(false);
    });

    it('disableTotp does not try a wrong password a second time', async () => {
      mockedJmap.mockResolvedValueOnce([
        ['x:AccountPassword/set', { notUpdated: { singleton: { type: 'forbidden', description: 'Current secret is incorrect.' } } }, '0'],
      ]);
      await expect(useAccountSecurityStore.getState().disableTotp('pw', '654321')).rejects.toThrow('Current secret is incorrect.');
      expect(turnOffTwoStepWithCode).not.toHaveBeenCalled();
    });
  });

  describe('createAppPassword', () => {
    it('returns the server-generated id and secret then refreshes auth info', async () => {
      mockedJmap
        .mockResolvedValueOnce([
          ['x:AppPassword/set', { created: { new: { id: 'p-new', secret: 'S3CR3T' } } }, '0'],
        ])
        .mockResolvedValueOnce(authInfo);

      const result = await useAccountSecurityStore
        .getState()
        .createAppPassword({ description: 'CLI', expiresAt: '2026-12-01T00:00:00Z', allowedIps: ['10.0.0.1', '192.168.1.0/24'] });

      expect(result).toEqual({ id: 'p-new', secret: 'S3CR3T' });

      const createArgs = mockedJmap.mock.calls[0][0][0][1];
      expect(createArgs.create.new).toEqual({
        description: 'CLI',
        expiresAt: '2026-12-01T00:00:00Z',
        allowedIps: { '10.0.0.1': true, '192.168.1.0/24': true },
      });
      expect(mockedJmap).toHaveBeenCalledTimes(2);
    });

    it('throws with server-provided description when notCreated is returned', async () => {
      mockedJmap.mockResolvedValueOnce([
        ['x:AppPassword/set', { notCreated: { new: { type: 'invalidProperties', description: 'description too short' } } }, '0'],
      ]);

      await expect(
        useAccountSecurityStore.getState().createAppPassword({ description: 'x' })
      ).rejects.toThrow('description too short');
    });

    it('throws when the server does not return a secret', async () => {
      mockedJmap.mockResolvedValueOnce([
        ['x:AppPassword/set', { created: { new: { id: 'p' } } }, '0'],
      ]);

      await expect(
        useAccountSecurityStore.getState().createAppPassword({ description: 'x' })
      ).rejects.toThrow(/did not return/i);
    });

    // Stalwart 1.1/1.2 with an OAuth session that lacks the "full" scope (#1853).
    const refusal = (names: string) => [
      'x:AppPassword/set',
      { notCreated: { new: { type: 'forbidden', description: `You are not authorized to grant permissions: ${names}` } } },
      '0',
    ];

    it('leaves out the permissions the session may not grant and asks again', async () => {
      mockedJmap
        .mockResolvedValueOnce([refusal('interactAi, sysArchivedItemQuery, sysArchivedItemDestroy, sysArchivedItemUpdate, sysArchivedItemGet')])
        .mockResolvedValueOnce([['x:AppPassword/set', { created: { new: { id: 'p', secret: 's' } } }, '0']])
        .mockResolvedValueOnce(authInfo);

      const result = await useAccountSecurityStore.getState().createAppPassword({ description: 'Phone' });

      expect(result).toEqual({ id: 'p', secret: 's' });
      expect(mockedJmap.mock.calls[0][0][0][1].create.new).toEqual({ description: 'Phone' });
      expect(mockedJmap.mock.calls[1][0][0][1].create.new).toEqual({
        description: 'Phone',
        permissions: {
          '@type': 'Disable',
          permissions: {
            interactAi: true, sysArchivedItemQuery: true, sysArchivedItemDestroy: true,
            sysArchivedItemUpdate: true, sysArchivedItemGet: true,
          },
        },
      });
      expect(useAccountSecurityStore.getState().error).toBeNull();
    });

    it('keeps asking while the server names more than five', async () => {
      mockedJmap
        .mockResolvedValueOnce([refusal('a1, a2, a3, a4, a5 and 2 more')])
        .mockResolvedValueOnce([refusal('a6, a7')])
        .mockResolvedValueOnce([['x:AppPassword/set', { created: { new: { id: 'p', secret: 's' } } }, '0']])
        .mockResolvedValueOnce(authInfo);

      await useAccountSecurityStore.getState().createAppPassword({ description: 'Phone' });

      expect(Object.keys(mockedJmap.mock.calls[2][0][0][1].create.new.permissions.permissions))
        .toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']);
    });

    it('gives up when the server refuses the same permissions again', async () => {
      mockedJmap
        .mockResolvedValueOnce([refusal('interactAi')])
        .mockResolvedValueOnce([refusal('interactAi')]);

      await expect(
        useAccountSecurityStore.getState().createAppPassword({ description: 'x' })
      ).rejects.toThrow('You are not authorized to grant permissions: interactAi');
      expect(mockedJmap).toHaveBeenCalledTimes(2);
    });

    it('does not ask again after any other refusal', async () => {
      mockedJmap.mockResolvedValueOnce([
        ['x:AppPassword/set', { notCreated: { new: { type: 'forbidden', description: 'Too many app passwords' } } }, '0'],
      ]);

      await expect(
        useAccountSecurityStore.getState().createAppPassword({ description: 'x' })
      ).rejects.toThrow('Too many app passwords');
      expect(mockedJmap).toHaveBeenCalledTimes(1);
    });
  });

  describe('removeAppPassword', () => {
    it('calls AppPassword/set with destroy and refreshes auth info', async () => {
      mockedJmap
        .mockResolvedValueOnce([['x:AppPassword/set', { destroyed: ['p1'] }, '0']])
        .mockResolvedValueOnce(authInfo);

      await useAccountSecurityStore.getState().removeAppPassword('p1');

      const args = mockedJmap.mock.calls[0][0][0][1];
      expect(args).toEqual({ accountId: 'acc-primary', destroy: ['p1'] });
      expect(mockedJmap).toHaveBeenCalledTimes(2);
    });
  });

  describe('a removal the server refuses', () => {
    const REMOVALS = [
      ['app password', 'x:AppPassword/set', 'removeAppPassword'],
      ['API key', 'x:ApiKey/set', 'removeApiKey'],
      ['public key', 'x:PublicKey/set', 'removePublicKey'],
    ] as const;

    it.each(REMOVALS)('fails with what the server says: %s', async (_kind, method, remove) => {
      mockedJmap.mockResolvedValueOnce([[method, { notDestroyed: { x1: { type: 'forbidden', description: 'Still in use' } } }, '0']]);

      await expect(useAccountSecurityStore.getState()[remove]('x1')).rejects.toThrow('Still in use');

      expect(useAccountSecurityStore.getState()).toMatchObject({ isSaving: false, error: 'Still in use' });
    });

    it('counts a public key that is already gone as removed', async () => {
      mockedJmap
        .mockResolvedValueOnce([['x:PublicKey/set', { notDestroyed: { x1: { type: 'notFound' } } }, '0']])
        .mockResolvedValueOnce([['x:PublicKey/query', { ids: [] }, '0']]);

      await expect(useAccountSecurityStore.getState().removePublicKey('x1')).resolves.toBeUndefined();
    });
  });

  describe('createApiKey / removeApiKey', () => {
    it('routes through x:ApiKey/set and refreshes auth info', async () => {
      mockedJmap
        .mockResolvedValueOnce([
          ['x:ApiKey/set', { created: { new: { id: 'k1', secret: 'API_KEY' } } }, '0'],
        ])
        .mockResolvedValueOnce(authInfo);

      const result = await useAccountSecurityStore.getState().createApiKey({ description: 'bot', allowedIps: ['127.0.0.1'] });

      expect(result).toEqual({ id: 'k1', secret: 'API_KEY' });
      const createArgs = mockedJmap.mock.calls[0][0][0][1];
      expect(createArgs.create.new).toEqual({ description: 'bot', allowedIps: { '127.0.0.1': true } });
    });

    it('removes via x:ApiKey/set destroy', async () => {
      mockedJmap
        .mockResolvedValueOnce([['x:ApiKey/set', { destroyed: ['k1'] }, '0']])
        .mockResolvedValueOnce(authInfo);

      await useAccountSecurityStore.getState().removeApiKey('k1');

      const args = mockedJmap.mock.calls[0][0][0][1];
      expect(args).toEqual({ accountId: 'acc-primary', destroy: ['k1'] });
    });
  });

  describe('clearState', () => {
    it('resets all derived fields back to defaults', () => {
      useAccountSecurityStore.setState({
        isStalwart: true,
        otpEnabled: true,
        appPasswords: [{ id: 'p', description: 'd', createdAt: null, expiresAt: null, allowedIps: [] }],
        apiKeys: [{ id: 'k', description: 'd', createdAt: null, expiresAt: null, allowedIps: [] }],
        encryptionConfig: { type: 'Disabled', publicKeyId: null, encryptOnAppend: false, allowSpamTraining: false },
        displayName: 'user',
        emails: ['a@b'],
        error: 'x',
      });

      useAccountSecurityStore.getState().clearState();

      const state = useAccountSecurityStore.getState();
      expect(state.isStalwart).toBeNull();
      expect(state.otpEnabled).toBe(false);
      expect(state.appPasswords).toEqual([]);
      expect(state.apiKeys).toEqual([]);
      expect(state.encryptionConfig.type).toBe('Disabled');
      expect(state.displayName).toBe('');
      expect(state.emails).toEqual([]);
      expect(state.error).toBeNull();
    });
  });
});
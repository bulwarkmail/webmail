import { create } from 'zustand';
import { registerAccountStore } from '@/lib/account-state-manager';
import { debug } from '@/lib/debug';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { stalwartJmap, requireResult, turnOffTwoStepWithCode } from '@/lib/stalwart/jmap-passthrough';
import type { JmapInvocation as JmapMethodCall, JmapInvocation as JmapMethodResponse } from '@/lib/stalwart/jmap-api';
import { isStalwartJmapPassthroughEnabled } from '@/lib/stalwart/principal';
import { getManagementCapability } from '@/lib/stalwart/management-capability';
import { getActiveAccountSlot } from '@/lib/auth/active-account-slot';
import { currentStoreEpoch, setUntilSwitch } from '@/lib/store-epoch';
import { accountSecurityHooks } from '@/lib/plugin-hooks';

// Security hooks fire only once the server confirmed the change, and carry no
// secrets: never a password, TOTP seed or code, or an app password value.

/** With `Enabled`, the cipher comes from the public key. */
export type EncryptionType = 'Disabled' | 'Enabled';

export interface EncryptionAtRestConfig {
  type: EncryptionType;
  publicKeyId: string | null;
  encryptOnAppend?: boolean;
  allowSpamTraining?: boolean;
}

export interface AppPasswordInfo {
  id: string;
  description: string;
  createdAt: string | null;
  expiresAt: string | null;
  allowedIps: string[];
}

export type ApiKeyInfo = AppPasswordInfo;

export interface AppCredentialInput {
  description: string;
  expiresAt?: string | null;
  allowedIps?: string[];
}

export interface PublicKeyInfo {
  id: string;
  accountId: string;
  description: string;
  key: string;
  createdAt?: string | null;
  expiresAt?: string | null;
  emailAddresses: string[];
}

export interface PublicKeyInput {
  description: string;
  key: string;
  emailAddresses?: string[];
  expiresAt?: string | null;
}

interface AccountSecurityState {
  isStalwart: boolean | null;
  isProbing: boolean;

  // Auth info
  otpEnabled: boolean;
  appPasswords: AppPasswordInfo[];
  apiKeys: ApiKeyInfo[];
  isLoadingAuth: boolean;

  // Encryption-at-rest
  encryptionConfig: EncryptionAtRestConfig;
  publicKeys: PublicKeyInfo[];

  // Profile
  displayName: string;
  emails: string[];

  isSaving: boolean;
  error: string | null;

  probe: () => Promise<boolean>;
  fetchAuthInfo: () => Promise<void>;
  fetchCryptoInfo: () => Promise<void>;
  fetchPrincipal: () => Promise<void>;
  fetchPublicKeys: () => Promise<void>;
  fetchAll: () => Promise<void>;

  /** `otpCode` is required once TOTP is on. */
  changePassword: (currentPassword: string, newPassword: string, otpCode?: string) => Promise<void>;
  updateDisplayName: (displayName: string) => Promise<void>;

  /** Resolves to false when it is on, but this session could not go on with it and has to be signed in again. */
  enableTotp: (currentPassword: string, otpUrl: string, otpCode: string) => Promise<boolean>;
  disableTotp: (currentPassword: string, otpCode?: string) => Promise<void>;

  createAppPassword: (input: AppCredentialInput) => Promise<{ id: string; secret: string }>;
  removeAppPassword: (id: string) => Promise<void>;

  createApiKey: (input: AppCredentialInput) => Promise<{ id: string; secret: string }>;
  removeApiKey: (id: string) => Promise<void>;

  createPublicKey: (input: PublicKeyInput) => Promise<string>;
  removePublicKey: (id: string) => Promise<void>;
  updateEncryptionAtRest: (config: {
    type: EncryptionType;
    publicKeyId?: string | null;
    encryptOnAppend?: boolean;
    allowSpamTraining?: boolean;
  }) => Promise<void>;

  clearState: () => void;
}

/** Keep follow-up requests on the same account even if the active account changes while awaiting a response. */
function getManagementContext() {
  const client = useAuthStore.getState().client;
  if (!client) throw new Error('Not authenticated');
  const accountId = client.getAccountId();
  const capability = getManagementCapability(client, accountId);
  if (!capability) throw new Error('Account management is not supported by this account');
  // An account without a stored slot uses the legacy primary session (slot 0).
  const slot = getActiveAccountSlot() ?? 0;
  const epoch = currentStoreEpoch();
  const options = { slot, management: { accountId, capability } };
  return {
    accountId,
    request: (calls: JmapMethodCall[]) => {
      // A cleared account's cookie slot may already belong to a new session.
      if (currentStoreEpoch() !== epoch) throw new Error('Account management context changed');
      return stalwartJmap(calls, options);
    },
    isCurrent: () => currentStoreEpoch() === epoch &&
      useAuthStore.getState().client?.getAccountId() === accountId &&
      (getActiveAccountSlot() ?? 0) === slot,
  };
}

/**
 * A refused request. Stalwart answers a missing permission with a
 * `forbidden` method error whose description reads "You are not authorized
 * to perform this action", so the JMAP error type is the reliable signal;
 * the wording checks keep older passthrough messages covered.
 */
function isForbiddenError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { status, methodError } = error as { status?: number; methodError?: { type?: string } };
  if (methodError?.type === 'forbidden' || status === 403) return true;
  const msg = error.message.toLowerCase();
  return msg.includes('forbidden') || msg.includes('not authorized');
}

/**
 * Whether the session itself may not turn two-step sign-in off: a password
 * session once it is on (402), or tokens without a right to the settings.
 */
function sessionCannotTurnOffTotp(error: unknown): boolean {
  const { status, methodError } = error as { status?: number; methodError?: { type?: string } };
  return status === 402 || methodError?.type === 'forbidden';
}

/** Turns two-step sign-in off with the typed password and code, for the account on screen. */
async function turnOffTotpWithCode(password: string, code: string): Promise<void> {
  const { client, activeAccountId } = useAuthStore.getState();
  const account = activeAccountId ? useAccountStore.getState().getAccountById(activeAccountId) : undefined;
  if (!client || !account) throw new Error('Not authenticated');
  await turnOffTwoStepWithCode({
    slot: account.cookieSlot,
    accountId: client.getAccountId(),
    serverUrl: account.serverUrl,
    username: account.username,
    password,
    code,
  });
}

function credentialFromResult(raw: Record<string, unknown>): AppPasswordInfo {
  const allowedIps = raw.allowedIps && typeof raw.allowedIps === 'object'
    ? Object.keys(raw.allowedIps as Record<string, unknown>)
    : [];
  return {
    id: String(raw.id ?? ''),
    description: typeof raw.description === 'string' ? raw.description : '',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : null,
    expiresAt: typeof raw.expiresAt === 'string' ? raw.expiresAt : null,
    allowedIps,
  };
}

function publicKeyFromResult(raw: Record<string, unknown>, accountId: string): PublicKeyInfo {
  const emailAddresses = raw.emailAddresses && typeof raw.emailAddresses === 'object'
    ? Object.keys(raw.emailAddresses as Record<string, unknown>)
    : [];

  return {
    id: String(raw.id ?? ''),
    accountId: raw.accountId ? String(raw.accountId) : accountId,
    description: typeof raw.description === 'string' ? raw.description : '',
    key: typeof raw.key === 'string' ? raw.key : '',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : null,
    expiresAt: typeof raw.expiresAt === 'string' ? raw.expiresAt : null,
    emailAddresses,
  };
}

function toTrueMap(values?: string[]): Record<string, true> | undefined {
  if (!values || values.length === 0) return undefined;
  return Object.fromEntries(values.map((value) => [value, true]));
}

/** PublicKey properties Stalwart takes from the key itself. */
const SERVER_SET_KEY_PROPERTIES = ['emailAddresses', 'expiresAt'];

function buildCreateBody(input: AppCredentialInput): Record<string, unknown> {
  const body: Record<string, unknown> = { description: input.description };
  if (input.expiresAt) body.expiresAt = input.expiresAt;
  const allowed = toTrueMap(input.allowedIps);
  if (allowed) body.allowedIps = allowed;
  return body;
}

/**
 * The permissions Stalwart names when it refuses a credential, from its
 * "You are not authorized to grant permissions: a, b, c and 3 more". Null for
 * any other refusal.
 */
function refusedGrantPermissions(description: string | undefined): string[] | null {
  const match = /^You are not authorized to grant permissions: (.+)$/.exec(description ?? '');
  if (!match) return null;
  return match[1].replace(/ and \d+ more$/, '').split(', ').map((name) => name.trim()).filter(Boolean);
}

/**
 * Rounds of leaving out what the server refused. Stalwart names up to five
 * per answer; a session that lacks more than this many is not one to make
 * credentials from.
 */
const MAX_GRANT_ROUNDS = 10;

type SetMethod = 'x:AppPassword/set' | 'x:ApiKey/set';

type StoreGet = () => AccountSecurityState;

async function createCredential(
  get: StoreGet,
  method: SetMethod,
  input: AppCredentialInput,
  fallbackError: string,
  onCreated?: () => void,
): Promise<{ id: string; secret: string }> {
  const set = setWhileCurrent();
  set({ isSaving: true, error: null });
  try {
    const { accountId, request, isCurrent } = getManagementContext();
    const tmpId = 'new';
    // Without `permissions` the credential gets all of the account's. A
    // session that holds less (an OAuth sign-in without Stalwart's "full"
    // scope) may not grant that, so leave out what the server names as
    // refused and ask again (Stalwart's `Disable`).
    const leftOut: Record<string, true> = {};
    let created: { id: string; secret: string } | undefined;
    for (let round = 0; !created; round++) {
      const body = buildCreateBody(input);
      if (round > 0) body.permissions = { '@type': 'Disable', permissions: { ...leftOut } };
      const responses = await request([
        [method, { accountId, create: { [tmpId]: body } }, '0'],
      ]);
      const result = requireResult<{
        created?: Record<string, { id: string; secret: string; createdAt?: string }>;
        notCreated?: Record<string, { type: string; description?: string }>;
      }>(responses, method);

      const notCreated = result.notCreated?.[tmpId];
      if (notCreated) {
        const refused = notCreated.type === 'forbidden' && round < MAX_GRANT_ROUNDS
          ? refusedGrantPermissions(notCreated.description)?.filter((name) => !leftOut[name])
          : null;
        if (!refused?.length) throw new Error(notCreated.description || notCreated.type || fallbackError);
        for (const name of refused) leftOut[name] = true;
        continue;
      }
      created = result.created?.[tmpId];
      if (!created) break;
    }
    if (!created?.id || !created.secret) {
      throw new Error(`Server did not return created credential`);
    }
    onCreated?.();

    if (isCurrent()) await get().fetchAuthInfo();
    set({ isSaving: false });
    return { id: created.id, secret: created.secret };
  } catch (error) {
    set({
      isSaving: false,
      error: error instanceof Error ? error.message : fallbackError,
    });
    throw error;
  }
}

/**
 * Throws with the server's words when it refused to delete `id`, which it
 * reports inside a successful answer. False when `id` was already gone.
 */
function requireDestroyed(responses: JmapMethodResponse[], method: string, id: string, fallbackError: string): boolean {
  const result = requireResult<{
    destroyed?: string[] | null;
    notDestroyed?: Record<string, { type?: string; description?: string }> | null;
  }>(responses, method);
  if (result.destroyed?.includes(id)) return true;
  const failed = result.notDestroyed?.[id];
  if (failed?.type === 'notFound') return false;
  throw new Error(failed?.description || failed?.type || fallbackError);
}

async function removeCredential(
  get: StoreGet,
  method: SetMethod,
  id: string,
  fallbackError: string,
  onRemoved?: () => void,
): Promise<void> {
  const set = setWhileCurrent();
  set({ isSaving: true, error: null });
  try {
    const { accountId, request, isCurrent } = getManagementContext();
    const responses = await request([
      [method, { accountId, destroy: [id] }, '0'],
    ]);
    if (requireDestroyed(responses, method, id, fallbackError)) onRemoved?.();
    if (isCurrent()) await get().fetchAuthInfo();
    set({ isSaving: false });
  } catch (error) {
    set({
      isSaving: false,
      error: error instanceof Error ? error.message : fallbackError,
    });
    throw error;
  }
}

/**
 * With TOTP on, Stalwart wants the current code for any password or OTP
 * change. Patch only `otpAuth/otpCode`: sending a whole `otpAuth` object
 * would reset `otpUrl` and switch TOTP off.
 */
function otpCodePatch(otpCode: string | undefined): Record<string, string> {
  const code = otpCode?.trim();
  return code ? { 'otpAuth/otpCode': code } : {};
}

/**
 * A JMAP `/set` reports per-object failures (wrong current password, weak
 * password, …) inside `notUpdated` with an HTTP 200 — `stalwartJmap` does not
 * throw for these. Inspect the response and surface the server's message so the
 * UI doesn't report a failed change as successful.
 */
function requireAccountPasswordUpdate(responses: JmapMethodResponse[], fallbackError: string): void {
  const result = requireResult<{
    updated?: Record<string, unknown>;
    notUpdated?: Record<string, { type?: string; description?: string }>;
  }>(responses, 'x:AccountPassword/set');
  const failed = result.notUpdated?.singleton;
  if (failed) {
    throw new Error(failed.description || failed.type || fallbackError);
  }
}

type SecurityStateUpdate =
  | Partial<AccountSecurityState>
  | ((state: AccountSecurityState) => Partial<AccountSecurityState>);

/**
 * A setter for one fetch or change (setUntilSwitch). With a plain one an answer for the
 * previous account landed on the next account's page, whose "Remove" buttons
 * then sent that account's credential ids to this one.
 */
const setWhileCurrent = () => setUntilSwitch<SecurityStateUpdate>(useAccountSecurityStore.setState);

export const useAccountSecurityStore = create<AccountSecurityState>()((set, get) => ({
  isStalwart: null,
  isProbing: false,
  otpEnabled: false,
  appPasswords: [],
  apiKeys: [],
  publicKeys: [],
  isLoadingAuth: false,
  encryptionConfig: {
    type: 'Disabled',
    publicKeyId: null,
    encryptOnAppend: false,
    allowSpamTraining: false,
  },
  displayName: '',
  emails: [],
  isSaving: false,
  error: null,

  probe: async () => {
    const set = setWhileCurrent();
    set({ isProbing: true });
    try {
      const client = useAuthStore.getState().client;
      // No live client yet (e.g. the OAuth session is still reconnecting after
      // a reload). Don't record a verdict — leave isStalwart null so the caller
      // re-probes once the client is ready, instead of caching a false "not a
      // Stalwart server" from a session that hasn't loaded its capabilities.
      if (!client) {
        set({ isProbing: false });
        return false;
      }
      // Every management call below goes through the server-side passthrough;
      // when the operator switched it off, behave like a non-Stalwart server. (#904)
      const isStalwart =
        getManagementCapability(client) !== null &&
        (await isStalwartJmapPassthroughEnabled());
      set({ isStalwart, isProbing: false });
      return isStalwart;
    } catch (error) {
      debug.error('Stalwart probe failed:', error);
      set({ isStalwart: false, isProbing: false });
      return false;
    }
  },

  fetchAuthInfo: async () => {
    const set = setWhileCurrent();
    set({ isLoadingAuth: true, error: null });
    try {
      const { accountId, request } = getManagementContext();
      const responses = await request([
        ['x:AccountPassword/get', { accountId, ids: ['singleton'] }, '0'],
        ['x:AppPassword/query', { accountId }, '1'],
        ['x:ApiKey/query', { accountId }, '2'],
      ]);

      const passwordResult = requireResult<{ list: Array<{ otpAuth?: { otpUrl?: string | null } }> }>(
        responses,
        'x:AccountPassword/get',
      );
      const appPwQuery = requireResult<{ ids: string[] }>(responses, 'x:AppPassword/query');
      const apiKeyQuery = requireResult<{ ids: string[] }>(responses, 'x:ApiKey/query');

      const otpAuth = passwordResult.list?.[0]?.otpAuth;
      const otpEnabled = !!(otpAuth && typeof otpAuth === 'object' && otpAuth.otpUrl);

      const followUps: [string, Record<string, unknown>, string][] = [];
      if (appPwQuery.ids?.length) {
        followUps.push(['x:AppPassword/get', { accountId, ids: appPwQuery.ids }, 'app']);
      }
      if (apiKeyQuery.ids?.length) {
        followUps.push(['x:ApiKey/get', { accountId, ids: apiKeyQuery.ids }, 'key']);
      }

      let appPasswords: AppPasswordInfo[] = [];
      let apiKeys: ApiKeyInfo[] = [];
      if (followUps.length) {
        const followUpResponses = await request(followUps);
        if (appPwQuery.ids?.length) {
          const r = requireResult<{ list: Array<Record<string, unknown>> }>(followUpResponses, 'x:AppPassword/get');
          appPasswords = (r.list ?? []).map(credentialFromResult);
        }
        if (apiKeyQuery.ids?.length) {
          const r = requireResult<{ list: Array<Record<string, unknown>> }>(followUpResponses, 'x:ApiKey/get');
          apiKeys = (r.list ?? []).map(credentialFromResult);
        }
      }

      set({ otpEnabled, appPasswords, apiKeys, isLoadingAuth: false });
    } catch (error) {
      debug.error('Failed to fetch auth info:', error);
      set({
        isLoadingAuth: false,
        error: error instanceof Error ? error.message : 'Failed to fetch auth info',
      });
    }
  },

  fetchCryptoInfo: async () => {
    const set = setWhileCurrent();
    set({ error: null });
    try {
      const { accountId, request } = getManagementContext();
      const responses = await request([
        [
          'x:AccountSettings/get',
          {
            accountId,
            ids: ['singleton'],
          },
          '0',
        ],
      ]);

      const result = requireResult<{ list: Array<{ encryptionAtRest?: Record<string, unknown> }> }>(
        responses,
        'x:AccountSettings/get'
      );

      const settings = result.list?.[0];
      const enc = settings?.encryptionAtRest ?? {};

      // The backend returns type via "@type": "Disabled" or "Enabled".
      const rawType: EncryptionType = enc['@type'] === 'Enabled' ? 'Enabled' : 'Disabled';
      const publicKeyId = typeof enc.publicKey === 'string' ? enc.publicKey : null;
      const encryptOnAppend = Boolean(enc.encryptOnAppend);
      const allowSpamTraining = Boolean(enc.allowSpamTraining);

      set({
        encryptionConfig: {
          type: rawType,
          publicKeyId,
          encryptOnAppend,
          allowSpamTraining,
        },
      });
    } catch (error) {
      debug.error('Failed to fetch encryption settings:', error);
      set({ error: error instanceof Error ? error.message : 'Failed to fetch encryption settings' });
    }
  },

  updateEncryptionAtRest: async ({ type, publicKeyId, encryptOnAppend = false, allowSpamTraining = false }) => {
    const set = setWhileCurrent();
    set({ isSaving: true, error: null });
    try {
      const { accountId, request, isCurrent } = getManagementContext();

      type SetError = { type: string; description?: string; properties?: string[] };
      const send = async (encryptionAtRest: Record<string, unknown>): Promise<SetError | undefined> => {
        const responses = await request([
          [
            'x:AccountSettings/set',
            { accountId, update: { singleton: { encryptionAtRest } } },
            '0',
          ],
        ]);
        const result = requireResult<{
          updated?: Record<string, unknown>;
          notUpdated?: Record<string, SetError>;
        }>(responses, 'x:AccountSettings/set');
        return result.notUpdated?.singleton;
      };

      let notUpdated: SetError | undefined;
      if (type === 'Disabled') {
        notUpdated = await send({ '@type': 'Disabled' });
      } else {
        if (!publicKeyId) {
          throw new Error('A Public Key ID is required to enable encryption.');
        }
        notUpdated = await send({
          '@type': 'Enabled',
          publicKey: publicKeyId,
          encryptOnAppend,
          allowSpamTraining,
        });
      }

      if (notUpdated) {
        throw new Error(notUpdated.description || notUpdated.type || 'Failed to update encryption settings');
      }
      void accountSecurityHooks.onEncryptionChange.emit({ enabled: type !== 'Disabled' });

      // Refresh settings after success
      if (isCurrent()) await get().fetchCryptoInfo();
      set({ isSaving: false });
    } catch (error) {
      set({
        isSaving: false,
        error: error instanceof Error ? error.message : 'Failed to update encryption settings',
      });
      throw error;
    }
  },

  fetchPrincipal: async () => {
    const set = setWhileCurrent();
    set({ error: null });
    try {
      // Without the passthrough (operator switched it off, or the static Lite
      // build) the principal cannot be read at all; skip the round trip and
      // leave the aliases unknown, as for a non-Stalwart server. (#904) The
      // demo has no server session either: the passthrough only answers
      // "Not authenticated" there.
      if (useAuthStore.getState().isDemoMode || !(await isStalwartJmapPassthroughEnabled())) {
        return;
      }
      const { accountId, request } = getManagementContext();
      // The name comes from x:AccountSettings, which every user can read.
      // x:Account/get (the aliases) is admin-only; its "forbidden"
      // arrives as the second response and leaves them unknown.
      const responses = await request([
        ['x:AccountSettings/get', { accountId, ids: ['singleton'] }, 's'],
        ['x:Account/get', { accountId, ids: [accountId] }, '0'],
      ]);
      const settings = requireResult<{ list?: Array<{ description?: string | null }> }>(
        responses, 'x:AccountSettings/get',
      ).list?.[0];
      set({ displayName: settings?.description ?? '' });
      const accountError = responses.find((r) => r[0] === 'error' && r[2] === '0')?.[1] as
        { type?: string; description?: string } | undefined;
      if (accountError) {
        debug.log('Principal not readable for this account, aliases unavailable:', accountError.type);
        return;
      }
      const result = requireResult<{
        list: Array<{
          description?: string | null;
          aliases?: Record<string, { name?: string; domainId?: string; enabled?: boolean }>;
          name?: string;
          domainId?: string;
        }>;
      }>(responses, 'x:Account/get');

      const acc = result.list?.[0];
      const aliasAddresses = acc?.aliases
        ? Object.values(acc.aliases)
            .flatMap((a) => (a && a.enabled !== false && a.name ? [a.name] : []))
        : [];
      const primaryEmail = acc?.name ? [acc.name] : [];
      set({ emails: [...primaryEmail, ...aliasAddresses] });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to fetch principal';
      // Non-admins usually cannot read their own Account object (no
      // sysAccountGet): that is a normal condition, not an error - the
      // aliases simply stay unknown.
      if (isForbiddenError(error)) {
        debug.log('Principal not readable for this account, aliases unavailable:', msg);
        return;
      }
      debug.error('Failed to fetch principal:', error);
      set({ error: msg });
    }
  },

  fetchAll: async () => {
    const { fetchAuthInfo, fetchCryptoInfo, fetchPrincipal, fetchPublicKeys } = get();
    await Promise.allSettled([fetchAuthInfo(), fetchCryptoInfo(), fetchPrincipal(), fetchPublicKeys()]);
  },

  changePassword: async (currentPassword, newPassword, otpCode) => {
    const set = setWhileCurrent();
    set({ isSaving: true, error: null });
    try {
      const { accountId, request, isCurrent } = getManagementContext();
      const responses = await request([
        [
          'x:AccountPassword/set',
          {
            accountId,
            update: {
              singleton: {
                currentSecret: currentPassword,
                secret: newPassword,
                ...otpCodePatch(otpCode),
              },
            },
          },
          '0',
        ],
      ]);
      requireAccountPasswordUpdate(responses, 'Failed to change password');
      void accountSecurityHooks.onPasswordChange.emit({});
      // The session still authenticates with the old password; switch it over
      // so the next request does not bounce the user to the login page.
      try {
        if (isCurrent()) await useAuthStore.getState().updateBasicPassword(newPassword);
      } catch (error) {
        debug.warn('auth', 'Password changed, but the session could not switch to it:', error);
      }
      set({ isSaving: false });
    } catch (error) {
      set({
        isSaving: false,
        error: error instanceof Error ? error.message : 'Failed to change password',
      });
      throw error;
    }
  },

  updateDisplayName: async (displayName) => {
    const set = setWhileCurrent();
    set({ isSaving: true, error: null });
    try {
      const { accountId, request } = getManagementContext();
      const responses = await request([
        [
          'x:AccountSettings/set',
          { accountId, update: { singleton: { description: displayName } } },
          '0',
        ],
      ]);
      const failed = requireResult<{ notUpdated?: Record<string, { type?: string; description?: string }> }>(
        responses, 'x:AccountSettings/set',
      ).notUpdated?.singleton;
      if (failed) throw new Error(failed.description || failed.type || 'Failed to update display name');
      void accountSecurityHooks.onDisplayNameChange.emit({ displayName });
      set({ displayName, isSaving: false });
    } catch (error) {
      set({
        isSaving: false,
        error: error instanceof Error ? error.message : 'Failed to update display name',
      });
      throw error;
    }
  },

  enableTotp: async (currentPassword, otpUrl, otpCode) => {
    const set = setWhileCurrent();
    set({ isSaving: true, error: null });
    try {
      const { accountId, request, isCurrent } = getManagementContext();
      const responses = await request([
        [
          'x:AccountPassword/set',
          {
            accountId,
            update: {
              singleton: {
                currentSecret: currentPassword,
                otpAuth: { otpUrl, otpCode },
              },
            },
          },
          '0',
        ],
      ]);
      requireAccountPasswordUpdate(responses, 'Failed to enable TOTP');
      void accountSecurityHooks.onTotpChange.emit({ enabled: true });
      // The server refuses the password alone from now on, mail included.
      let goesOn = true;
      try {
        if (isCurrent()) await useAuthStore.getState().moveBasicSessionToTokens(currentPassword, otpCode);
      } catch (error) {
        goesOn = false;
        debug.warn('auth', 'Two-step sign-in is on, but the session could not go over to tokens:', error);
      }
      set({ otpEnabled: true, isSaving: false });
      return goesOn;
    } catch (error) {
      set({
        isSaving: false,
        error: error instanceof Error ? error.message : 'Failed to enable TOTP',
      });
      throw error;
    }
  },

  disableTotp: async (currentPassword, otpCode) => {
    const set = setWhileCurrent();
    set({ isSaving: true, error: null });
    try {
      const code = otpCode?.trim();
      const client = useAuthStore.getState().client;
      if (code && client && !getManagementCapability(client)) {
        await turnOffTotpWithCode(currentPassword, code);
      } else {
        const { accountId, request, isCurrent } = getManagementContext();
        try {
          const responses = await request([
            [
              'x:AccountPassword/set',
              {
                accountId,
                update: {
                  singleton: {
                    currentSecret: currentPassword,
                    otpAuth: { otpUrl: null, ...(code ? { otpCode: code } : {}) },
                  },
                },
              },
              '0',
            ],
          ]);
          requireAccountPasswordUpdate(responses, 'Failed to disable TOTP');
        } catch (error) {
          // What was typed belongs to the account this started on.
          if (!code || !sessionCannotTurnOffTotp(error) || !isCurrent()) throw error;
          await turnOffTotpWithCode(currentPassword, code);
        }
      }
      void accountSecurityHooks.onTotpChange.emit({ enabled: false });
      set({ otpEnabled: false, isSaving: false });
    } catch (error) {
      set({
        isSaving: false,
        error: error instanceof Error ? error.message : 'Failed to disable TOTP',
      });
      throw error;
    }
  },

  createAppPassword: async (input) => {
    return createCredential(get, 'x:AppPassword/set', input, 'Failed to create app password',
      () => void accountSecurityHooks.onAppPasswordChange.emit({ change: 'created' }));
  },

  removeAppPassword: async (id) => {
    return removeCredential(get, 'x:AppPassword/set', id, 'Failed to remove app password',
      () => void accountSecurityHooks.onAppPasswordChange.emit({ change: 'removed' }));
  },

  createApiKey: async (input) => {
    return createCredential(get, 'x:ApiKey/set', input, 'Failed to create API key');
  },

  removeApiKey: async (id) => {
    return removeCredential(get, 'x:ApiKey/set', id, 'Failed to remove API key');
  },

  fetchPublicKeys: async () => {
    const set = setWhileCurrent();
    set({ error: null });
    try {
      const { accountId, request } = getManagementContext();
      const queryResponses = await request([
        ['x:PublicKey/query', { accountId }, '0'],
      ]);

      const queryResult = requireResult<{ ids: string[] }>(queryResponses, 'x:PublicKey/query');

      if (!queryResult.ids || queryResult.ids.length === 0) {
        set({ publicKeys: [] });
        return;
      }

      const getResponses = await request([
        ['x:PublicKey/get', {accountId, ids: queryResult.ids }, '0'],
      ]);
      const getResult = requireResult<{ list: Array<Record<string, unknown>> }>(getResponses, 'x:PublicKey/get');

      const publicKeys = (getResult.list ?? []).map((key) => publicKeyFromResult(key, accountId));
      set({ publicKeys });
    } catch (error) {
      debug.error('Failed to fetch public keys:', error);
      set({ error: error instanceof Error ? error.message : 'Failed to fetch public keys' });
    }
  },

  createPublicKey: async (input) => {
    const set = setWhileCurrent();
    set({ isSaving: true, error: null });
    try {
      const { accountId, request, isCurrent } = getManagementContext();
      const tmpId = 'new1';

      const createPayload: Record<string, unknown> = {
        description: input.description,
        key: input.key,
      };

      // Stalwart reads the addresses and the expiry from the
      // key itself and refuse any value here ("Cannot modify server set
      // property"), even an empty one. They are only sent when a caller names
      // them, and both are dropped in one retry when the server refuses one
      // (Stalwart names only the first refused property).
      const emailAddresses = toTrueMap(input.emailAddresses);
      if (emailAddresses) createPayload.emailAddresses = emailAddresses;

      if (input.expiresAt) {
        createPayload.expiresAt = input.expiresAt;
      }

      type SetError = { type: string; description?: string; properties?: string[] };
      const send = async (payload: Record<string, unknown>) => {
        const responses = await request([
          ['x:PublicKey/set', { accountId, create: { [tmpId]: payload } }, '0'],
        ]);
        return requireResult<{
          created?: Record<string, { id: string }>;
          notCreated?: Record<string, SetError>;
        }>(responses, 'x:PublicKey/set');
      };

      let result = await send(createPayload);
      let notCreated = result.notCreated?.[tmpId];
      const refused = notCreated?.properties ?? [];
      if (
        notCreated?.type === 'invalidPatch' &&
        refused.length > 0 &&
        refused.every((p) => SERVER_SET_KEY_PROPERTIES.includes(p) && p in createPayload)
      ) {
        const retryPayload = { ...createPayload };
        for (const p of SERVER_SET_KEY_PROPERTIES) delete retryPayload[p];
        result = await send(retryPayload);
        notCreated = result.notCreated?.[tmpId];
      }

      if (notCreated) {
        throw new Error(notCreated.description || notCreated.type || 'Failed to create public key');
      }

      const created = result.created?.[tmpId];
      if (!created?.id) {
        throw new Error('Server did not return created public key');
      }

      if (isCurrent()) await get().fetchPublicKeys();
      set({ isSaving: false });
      return created.id;
    } catch (error) {
      set({
        isSaving: false,
        error: error instanceof Error ? error.message : 'Failed to create public key',
      });
      throw error;
    }
  },

  removePublicKey: async (id) => {
    const set = setWhileCurrent();
    set({ isSaving: true, error: null });
    try {
      const { accountId, request, isCurrent } = getManagementContext();
      const responses = await request([
        [
          'x:PublicKey/set',
          {
            accountId,
            destroy: [id],
          },
          '0',
        ],
      ]);
      requireDestroyed(responses, 'x:PublicKey/set', id, 'Failed to remove public key');
      if (isCurrent()) await get().fetchPublicKeys();
      set({ isSaving: false });
    } catch (error) {
      set({
        isSaving: false,
        error: error instanceof Error ? error.message : 'Failed to remove public key',
      });
      throw error;
    }
  },

  clearState: () => set({
    isStalwart: null,
    isProbing: false,
    otpEnabled: false,
    appPasswords: [],
    apiKeys: [],
    publicKeys: [],
    isLoadingAuth: false,
    encryptionConfig: {
      type: 'Disabled',
      publicKeyId: null,
      encryptOnAppend: false,
      allowSpamTraining: false,
    },
    displayName: '',
    emails: [],
    isSaving: false,
    error: null,
  }),
}));

registerAccountStore('accountSecurity', {
  clear: () => useAccountSecurityStore.getState().clearState(),
});

import { create } from 'zustand';
import type { SettingsPolicy, FeatureGates, SettingRestriction, ThemePolicy, ColorMode } from '@/lib/admin/types';
import { DEFAULT_POLICY, DEFAULT_THEME_POLICY, POLICY_DOMAINS_HEADER, POLICY_SCOPE_HEADER } from '@/lib/admin/types';
import { apiFetch } from '@/lib/browser-navigation';
import { IS_LITE, IS_LITE_STALWART, LITE_POLICY_PATH, withLiteBuildId } from '@/lib/lite';
import { applyLitePolicy } from '@/lib/lite-config';
import { configureErrorReporting } from '@/lib/error-reporting/client';
import { liteErrorReporting } from '@/lib/error-reporting/lite';
import { resolvePolicy, type PolicySubject } from '@/lib/admin/policy-scopes';
import { ALL_DEVICE_LIMITS, DEFAULT_ORGANISATION_POLICY, sanitizeOrganisationPolicy, type OrganisationPolicy } from '@/lib/admin/organisation-policy';
import { isDesktopApp } from '@/lib/desktop/bridge';
import { IS_DESKTOP_BUILD } from '@/lib/desktop/flag';
import { persistedAuthState } from '@/lib/persisted-auth';
import { writeStoredJson } from '@/lib/stored-record';
import { waitUntil } from '@/lib/wait-until';
import { isRecord } from '@/lib/is-record';

interface PolicyState {
  /**
   * The effective policy for the active account: the policy as fetched with
   * the domain and group scopes that match the account applied. Everything
   * that reads the policy reads this.
   */
  policy: SettingsPolicy;
  /** The policy as fetched, scopes included. */
  rawPolicy: SettingsPolicy;
  /** The account `policy` was resolved for; null before one is known. */
  subject: PolicySubject | null;
  /**
   * The active account's subject is being worked out (signed in, its groups
   * not known yet). Until it is, a group scope's lock may not be applied yet.
   */
  subjectPending: boolean;
  setSubjectPending: (pending: boolean) => void;
  /**
   * The domains the server picked the scopes for, or null when it sent all
   * of them. An account of another domain needs a fresh fetch.
   */
  scopeDomains: string[] | null;
  /** Whether the fetched scopes cover this address's domain. */
  coversAddress: (email: string) => boolean;
  /**
   * Whether the first answer is in (from the server, or the kept copy or the
   * defaults after a failed fetch). Before it is, `rawPolicy` is the copy
   * the last visit kept (`remembered`) or the defaults: good for drawing the
   * page as it was, never as the organisation's word.
   */
  loaded: boolean;
  /**
   * `rawPolicy` is the copy the last visit of this login kept, drawn before
   * the first fetch answers. False once any answer is in.
   */
  remembered: boolean;
  /**
   * A policy fetch is on its way. While it is and nothing has loaded yet,
   * things the policy may lock fail closed (hooks/use-third-party-mode.ts).
   */
  fetching: boolean;
  /**
   * Where `rawPolicy` came from: the server, the copy of the last fetched
   * policy kept in this browser (the fetch failed), or the built-in
   * defaults (nothing was ever fetched; see `missing` for a page somebody is
   * signed in to). A loaded server policy is never replaced by the copy or
   * the defaults, so a network blip can't lift the organisation's locks.
   */
  source: 'none' | 'server' | 'cache' | 'fallback';
  /**
   * Signed in without the organisation's policy: the server never answered
   * this login and this browser keeps no copy. Until one loads, `policy` has every
   * device switch on (ALL_DEVICE_LIMITS) and remote content stays blocked
   * (hooks/use-third-party-mode.ts). Reading and sending go on, nothing kept
   * on the device is deleted, and the page asks again with a growing pause.
   * The same in a pop-out window, which has no line saying so. Always false in
   * the desktop app and in the demo.
   */
  missing: boolean;
  /** Whether somebody is signed in on this page (the demo doesn't count); the auth store says so. */
  setSignedIn: (signedIn: boolean) => void;
  /**
   * The server answered with the public subset (not signed in yet); the
   * full policy is fetched again once a session exists.
   */
  partial: boolean;
  /**
   * Gates the demo switches on regardless of the deployment's policy, so the
   * demo's two accounts and shared mailbox can show the merged views. Set by
   * the demo login only; empty everywhere else.
   */
  demoFeatureOverrides: Partial<FeatureGates>;
  setDemoFeatureOverrides: (overrides: Partial<FeatureGates>) => void;
  fetchPolicy: () => Promise<void>;
  /**
   * For a check that only needs a current policy, not a new one: the fetch on
   * its way, or the full policy the server sent less than maxAgeMs ago; else a
   * fetch.
   */
  fetchPolicyIfOlder: (maxAgeMs: number) => Promise<void>;
  /** Resolve the policy for this account (the active one); null for none. */
  setPolicySubject: (subject: PolicySubject | null) => void;
  /** The effective policy of another account, without making it the active one. */
  resolveFor: (subject: PolicySubject | null) => SettingsPolicy;
  /** The organisation settings of the effective policy. */
  getOrganisation: () => OrganisationPolicy;
  /** Fetch the full policy if only the public subset is loaded. */
  refreshIfPartial: () => Promise<void>;
  /** Whether the server has answered since `time` (Date.now()), also with the public part that didn't replace a kept policy. */
  answeredSince: (time: number) => boolean;
  /** Another of the browser's logins is the active one now: the copy goes with it, so the next visit starts from it. */
  keepCopyFor: (login: string) => void;
  isSettingLocked: (key: string) => boolean;
  isSettingHidden: (key: string) => boolean;
  isFeatureEnabled: (feature: keyof FeatureGates) => boolean;
  getRestriction: (key: string) => SettingRestriction | undefined;
  getEffectiveDefault: (key: string) => unknown;
  getThemePolicy: () => ThemePolicy;
  /**
   * The theme policy's color mode (#1280): `mode` for users who have not
   * picked one, and for everyone while `locked`. A lock without a valid
   * defaultColorMode pins the built-in default, system.
   */
  getColorModePolicy: () => { mode: ColorMode | null; locked: boolean };
  getForcedThemeId: (availableThemeIds?: string[]) => string | null;
  isThemeDisabled: (themeId: string, isBuiltIn: boolean) => boolean;
  isPluginForceEnabled: (pluginId: string) => boolean;
  isThemeForceEnabled: (themeId: string) => boolean;
}

let policyRequest = 0;
/** The fetch on its way, settled when it is done. */
let inFlight: Promise<void> | null = null;
/** When the server's last answer landed (Date.now()). */
let lastServerAt = -Infinity;
/** The body of the last server answer that landed. */
let lastServerJson: string | null = null;

/**
 * The last full policy the server sent, kept so a failed fetch (network
 * down, a refetch that errors) doesn't fall back to the defaults and lift
 * every lock, and so the next visit of the same login draws the page as the
 * policy had it before the fetch answers. Removed at full sign-out
 * (lib/sign-out-cleanup.ts).
 */
export const POLICY_CACHE_KEY = 'bulwark-policy-last';
/** The login that was active when the copy was kept, stored next to the policy's fields. */
const POLICY_CACHE_LOGIN = '__login';

function readCachedPolicy(): Record<string, unknown> | null {
  return readCachedPolicyWithLogin()?.policy ?? null;
}

function readCachedPolicyWithLogin(): { policy: Record<string, unknown>; login: string | null } | null {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(POLICY_CACHE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const { [POLICY_CACHE_LOGIN]: login, ...policy } = parsed as Record<string, unknown>;
    return { policy, login: typeof login === 'string' ? login : null };
  } catch {
    return null;
  }
}

/** Storage full or blocked: the in-memory policy still applies. */
function writeCachedPolicy(data: unknown, login = persistedActiveLogin()): void {
  writeStoredJson(POLICY_CACHE_KEY, isRecord(data) ? (login ? { ...data, [POLICY_CACHE_LOGIN]: login } : data) : null);
}

/**
 * The kept copy to draw the first render with: only when the same login is
 * active again and the copy has the policy's shape. Its fields go over the
 * defaults, so a copy from an older version lacks nothing.
 */
function rememberedPolicy(): SettingsPolicy | null {
  const kept = readCachedPolicyWithLogin();
  const login = persistedActiveLogin();
  if (!kept || !login || kept.login !== login) return null;
  const { policy } = kept;
  if (['features', 'restrictions', 'defaults'].some((field) => field in policy && !isRecord(policy[field]))) return null;
  const merged = { ...DEFAULT_POLICY, ...policy } as SettingsPolicy;
  return IS_LITE ? applyLitePolicy(merged as unknown as Record<string, unknown>) : merged;
}

/**
 * Resolves once the first policy fetch has settled (or after `timeoutMs`).
 * Sending waits for it, so a required label or a send check the policy
 * turns on can't be skipped by sending in the first moment after load.
 */
export async function whenPolicySettled(timeoutMs = 5000): Promise<void> {
  const settled = () => {
    const { fetching, loaded } = usePolicyStore.getState();
    return loaded || !fetching;
  };
  await waitUntil(usePolicyStore.subscribe, settled, timeoutMs);
}

/** An answer to a policy request, with its body when that is a policy. */
interface PolicyResponse {
  res: Response;
  data?: SettingsPolicy;
  /** Lite: the host has no policy.json. `probably` when something else than a 404 says so. */
  noFile?: 'surely' | 'probably';
}

async function readPolicy(res: Response): Promise<PolicyResponse> {
  const isPage = res.headers.get('content-type')?.includes('text/html') === true;
  return { res, data: res.ok && !isPage ? await res.json() : undefined };
}

const HTML_START = /^\s*<(?:!doctype|html|head|body|!--)/i;

/**
 * Lite: what the host says about policy.json. Hosts without one answer with a
 * 404, with the app's own page (Stalwart for every file its bundle doesn't
 * have, others for every unknown path) or with a refusal (a bucket whose files
 * can't be listed). A server error, a request that timed out or came too often
 * and a file that isn't JSON say nothing about what the admin set.
 */
async function readPolicyFile(res: Response): Promise<PolicyResponse> {
  if (res.status === 404) return { res, noFile: 'surely' };
  if (res.status >= 500 || res.status === 408 || res.status === 429) return { res };
  if (!res.ok) return { res, noFile: 'probably' };
  const text = await res.text();
  if (res.headers.get('content-type')?.includes('text/html') || HTML_START.test(text)) return { res, noFile: 'probably' };
  try {
    return { res, data: JSON.parse(text) as SettingsPolicy };
  } catch (error) {
    console.warn('[lite] policy.json is not valid JSON, so nobody gets its settings:', error);
    return { res };
  }
}

/** The policy request on its way. There is never more than one. */
let onItsWay: AbortController | null = null;

/** Asks one address, and gives it up after `limitMs` (null: as long as the browser waits) or when another request starts. */
async function ask(path: string, init: RequestInit, limitMs: number | null, read: (res: Response) => Promise<PolicyResponse>): Promise<PolicyResponse> {
  const controller = new AbortController();
  onItsWay = controller;
  const { signal } = controller;
  const timer = limitMs === null ? null : setTimeout(() => controller.abort(), limitMs);
  const givenUp = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const answer = async () => read(await apiFetch(path, { ...init, signal }));
  try {
    return await Promise.race([answer(), givenUp]);
  } finally {
    if (timer) clearTimeout(timer);
    if (onItsWay === controller) onItsWay = null;
  }
}

/** The last address gets this long: there is nothing else left to ask. */
const LAST_ADDRESS_MS = 20_000;

/**
 * The answer to a policy request: Lite's policy.json, or the server's policy.
 * That one lives in the admin API, which an instance may keep to its management
 * network at the reverse proxy: anything but the policy there, a server error
 * included, sends the request to the second address. Which of them the proxy
 * answers with is up to its setup.
 *
 * A page that keeps asking waits only so long for each address, so requests
 * that are held back don't take up the browser's connections to this host. From
 * the second try on it waits twice as long, for a line that is only slow.
 */
async function requestPolicy(isCurrent: () => boolean): Promise<PolicyResponse> {
  const patience = strictWithoutPolicy() ? Math.min(askPause / ASK_AGAIN_MS, 2) : null;
  const limit = (ms: number) => (patience === null ? null : ms * patience);
  // Stalwart serves bundle files as immutable for a year, and the build id
  // in the URL only changes with a new release. An admin who edits
  // policy.json in the bundle needs every browser to see it on the next
  // load (#1563), so the browser asks again each time.
  if (IS_LITE_STALWART) return ask(withLiteBuildId(LITE_POLICY_PATH), { cache: 'no-cache' }, limit(LAST_ADDRESS_MS), readPolicyFile);
  if (IS_LITE) return ask(LITE_POLICY_PATH, { cache: 'no-store' }, limit(LAST_ADDRESS_MS), readPolicyFile);
  try {
    const first = await ask('/api/admin/policy', {}, limit(POLICY_ANSWER_WAIT_MS), readPolicy);
    if (first.data) return first;
  } catch (error) {
    if (navigator.onLine === false) throw error;
  }
  // Another request took this one's place.
  if (!isCurrent()) throw new DOMException('Superseded', 'AbortError');
  return ask('/api/policy', {}, limit(LAST_ADDRESS_MS), readPolicy);
}

const COLOR_MODES: readonly ColorMode[] = ['light', 'dark', 'system'];

const sameSubject = (a: PolicySubject | null, b: PolicySubject | null) =>
  a === b || (!!a && !!b && a.email === b.email && a.groups.join(',') === b.groups.join(','));

function resolved(rawPolicy: SettingsPolicy, subject: PolicySubject | null) {
  return { rawPolicy, policy: resolvePolicy(rawPolicy, subject).policy };
}

/** The active login auth-store keeps, read without importing it. */
function persistedActiveLogin(): string | null {
  const state = persistedAuthState();
  return state?.isAuthenticated === true && typeof state.activeAccountId === 'string' ? state.activeAccountId : null;
}

/**
 * No answer for this long counts as none. Until then nothing changes on
 * screen: a slow first load must not take buttons away and put them back.
 */
export const POLICY_ANSWER_WAIT_MS = 10_000;
/** The pause before a page without a policy asks again, doubled after each try. */
const ASK_AGAIN_MS = 5_000;
const ASK_AGAIN_MAX_MS = 5 * 60_000;

/** What setSignedIn was told last; null before the auth store has said anything. */
let signedInHere: boolean | null = null;
let answerTimer: ReturnType<typeof setTimeout> | null = null;
let askTimer: ReturnType<typeof setTimeout> | null = null;
let askPause = ASK_AGAIN_MS;
/** The policy the strict values went over, for a page that signs out without ever getting one. */
let beforeMissing: SettingsPolicy | null = null;
/**
 * The public part came for a request sent while signed in. It is what this
 * server says to this login (it couldn't store the sign-in), so it stays when a
 * later fetch fails, like any answer.
 */
let publicPartIsAnswer = false;

/**
 * Whether the policy here is what this server says to whoever is signed in:
 * not the public part that comes before a sign-in, nor the strict stand-in for
 * one that couldn't be had. A server that can't store sign-ins only ever gives
 * the public part.
 */
export const isPolicyAnswered = (state: Pick<PolicyState, 'loaded' | 'missing' | 'partial'>): boolean =>
  state.loaded && !state.missing && (!state.partial || publicPartIsAnswer);

const signedIn = () => signedInHere ?? persistedAuthState()?.isAuthenticated === true;

/** Whether this page holds to the strict values when it can't get a policy (see `missing`). */
function strictWithoutPolicy(): boolean {
  return signedIn() && !IS_DESKTOP_BUILD && !isDesktopApp();
}

function withAllDeviceLimits(policy: SettingsPolicy): SettingsPolicy {
  return { ...policy, organisation: sanitizeOrganisationPolicy({ ...policy.organisation, devices: ALL_DEVICE_LIMITS }) };
}

function stopWaiting(): void {
  if (answerTimer) clearTimeout(answerTimer);
  answerTimer = null;
}

function stopAsking(): void {
  if (askTimer) clearTimeout(askTimer);
  askTimer = null;
  askPause = ASK_AGAIN_MS;
  if (typeof window !== 'undefined') window.removeEventListener('online', askNow);
}

/** Back on the network: no reason to sit out the pause. */
function askNow(): void {
  stopAsking();
  void usePolicyStore.getState().fetchPolicy();
}

/** Counts from the first unanswered fetch: another one on top doesn't start it over. */
function waitForAnswer(): void {
  if (answerTimer || !strictWithoutPolicy()) return;
  answerTimer = setTimeout(() => {
    answerTimer = null;
    if (strictWithoutPolicy()) settleWithoutServer();
  }, POLICY_ANSWER_WAIT_MS);
}

/** The next try, after a pause that starts once the last request is over. */
function askAgain(): void {
  if (askTimer) return;
  askTimer = setTimeout(() => {
    askTimer = null;
    askPause = Math.min(askPause * 2, ASK_AGAIN_MAX_MS);
    const { missing, fetching } = usePolicyStore.getState();
    if (missing && !fetching) void usePolicyStore.getState().fetchPolicy();
  }, askPause);
}

/**
 * The fetch failed, or no answer came in time: keep a policy the server
 * already gave, else the last one this browser saw. With neither, a page
 * somebody is signed in to takes the strict values, any other the defaults.
 */
function settleWithoutServer(): void {
  const { source, partial, remembered, missing, rawPolicy, subject } = usePolicyStore.getState();
  const strict = strictWithoutPolicy();
  // The public part from before the sign-in is no policy for a page that is signed in.
  if (source === 'server' && (!partial || !strict || publicPartIsAnswer)) {
    usePolicyStore.setState({ loaded: true });
    return;
  }
  const cached = readCachedPolicy();
  if (cached) {
    stopAsking();
    beforeMissing = null;
    usePolicyStore.setState({
      ...resolved(IS_LITE ? applyLitePolicy(cached) : (cached as unknown as SettingsPolicy), subject),
      loaded: true, source: 'cache', partial: false, remembered: false, missing: false,
    });
    return;
  }
  // The copy is gone from the browser, but it is what this page goes by.
  if (source === 'cache' || remembered) {
    usePolicyStore.setState({ loaded: true, source: 'cache', remembered: false });
    return;
  }
  const open = IS_LITE ? applyLitePolicy({}) : rawPolicy;
  if (!strict) {
    usePolicyStore.setState({ ...(IS_LITE ? resolved(open, subject) : {}), loaded: true, source: 'fallback' });
    return;
  }
  if (!missing) {
    beforeMissing = open;
    usePolicyStore.setState({ ...resolved(withAllDeviceLimits(open), subject), loaded: true, source: 'fallback', missing: true });
  }
  window.addEventListener('online', askNow);
}

const REMEMBERED = rememberedPolicy();
const INITIAL = resolved(REMEMBERED ?? { ...DEFAULT_POLICY }, null);

export const usePolicyStore = create<PolicyState>()((set, get) => ({
  ...INITIAL,
  subject: null,
  subjectPending: false,
  scopeDomains: null,
  loaded: false,
  remembered: REMEMBERED !== null,
  fetching: false,
  source: 'none',
  missing: false,
  partial: false,
  demoFeatureOverrides: {},

  setDemoFeatureOverrides: (overrides) => set({ demoFeatureOverrides: overrides }),

  setSignedIn: (now) => {
    signedInHere = now;
    if (!now) {
      publicPartIsAnswer = false;
      stopWaiting();
      stopAsking();
      if (get().missing) set({ ...resolved(beforeMissing ?? { ...DEFAULT_POLICY }, get().subject), missing: false });
      // What the login that ended kept isn't the next one's.
      if (get().remembered) set({ remembered: false });
      beforeMissing = null;
      return;
    }
    const { fetching, source, partial, loaded } = get();
    if (fetching && (IS_LITE || (loaded && !partial))) {
      // Sent before this sign-in, for nobody or for the login before it, and with no limit to its waiting.
      // Otherwise refreshIfPartial, which the auth store calls next, starts a new one.
      void get().fetchPolicy();
    } else if (fetching) {
      waitForAnswer();
    } else if (source === 'fallback' && !partial) {
      // The sign-in page couldn't get a policy: that says nothing about this login's.
      void get().fetchPolicy();
    } else if (source === 'none' && strictWithoutPolicy()) {
      // The policy is asked for once the config is in (hooks/use-config.ts). Without a config it still has to be.
      setTimeout(() => {
        if (get().source === 'none' && !get().fetching && strictWithoutPolicy()) void get().fetchPolicy();
      }, POLICY_ANSWER_WAIT_MS);
    }
  },

  fetchPolicy: async () => {
    // A fetch started before signing in may answer after the one started
    // after it; only the latest may land.
    const request = ++policyRequest;
    onItsWay?.abort();
    const sentSignedIn = signedIn();
    set({ fetching: true });
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => { settle = resolve; });
    inFlight = settled;
    // Static Lite build: an optional policy.json next to index.html stands in
    // for the admin server; missing means defaults, and the gates that need
    // the server stay pinned off either way (lib/lite-config.ts).
    const fallback = IS_LITE ? { policy: applyLitePolicy({}) } : {};
    waitForAnswer();
    /** An answer landed: whatever this page did without one is over. */
    const answered = () => {
      stopAsking();
      beforeMissing = null;
      return { loaded: true, source: 'server' as const, missing: false };
    };
    try {
      const { res, data, noFile } = await requestPolicy(() => request === policyRequest);
      if (request !== policyRequest) return;
      if (data) {
        const partial = res.headers.get(POLICY_SCOPE_HEADER) === 'public';
        const domainsHeader = res.headers.get(POLICY_DOMAINS_HEADER);
        const scopeDomains = domainsHeader !== null ? domainsHeader.split(',').filter(Boolean) : null;
        // Lite has no /api/config: error reporting is set in policy.json.
        if (IS_LITE) configureErrorReporting(liteErrorReporting(data));
        lastServerAt = Date.now();
        publicPartIsAnswer = partial && sentSignedIn;
        // A refetch that brings nothing new (the periodic one, hooks/use-policy-refresh.ts)
        // keeps the resolved objects, so nothing that reads the policy re-runs.
        const json = JSON.stringify(data);
        const current = get();
        if (current.source === 'server' && lastServerJson === json && current.partial === partial
          && (current.scopeDomains ?? []).join(',') === (scopeDomains ?? []).join(',')) {
          set({ loaded: true });
          return;
        }
        // A signed-in page that got the public part (its cookie wasn't there yet)
        // keeps the whole policy it has, the one remembered from the last visit
        // included: the public part has no caps and no scopes.
        if (partial && !current.partial && (current.source === 'server' || current.source === 'cache' || current.remembered) && signedIn()) {
          set(current.remembered ? { loaded: true, source: 'cache' } : { loaded: true });
          return;
        }
        lastServerJson = json;
        set({ ...resolved(IS_LITE ? applyLitePolicy(data) : data, get().subject), ...answered(), partial, scopeDomains });
        if (!partial) writeCachedPolicy(data);
      } else if (noFile) {
        // No policy.json: the deployment set nothing, which is an answer.
        configureErrorReporting(null);
        // Behind a captive portal every file is a page: that doesn't undo the policy this page or this browser has.
        const { source, remembered } = get();
        if (noFile === 'probably' && (source === 'server' || source === 'cache' || remembered || readCachedPolicy())) {
          settleWithoutServer();
          return;
        }
        // The same file counts as new once it is back.
        lastServerJson = null;
        set({ ...(fallback.policy ? resolved(fallback.policy, get().subject) : {}), ...answered() });
        // Kept like a policy, as one that sets nothing: a later visit that can't ask goes by it.
        writeCachedPolicy({});
      } else {
        if (IS_LITE) configureErrorReporting(null);
        settleWithoutServer();
      }
    } catch {
      if (IS_LITE && request === policyRequest) configureErrorReporting(null);
      if (request === policyRequest) settleWithoutServer();
    } finally {
      if (request === policyRequest) {
        stopWaiting();
        set({ fetching: false, ...(get().loaded ? { remembered: false } : {}) });
        if (get().missing) askAgain();
      }
      // Whoever waits for this one waits for the request that took its place.
      if (inFlight && inFlight !== settled) await inFlight;
      settle();
      if (inFlight === settled) inFlight = null;
    }
  },

  setSubjectPending: (pending) => { if (get().subjectPending !== pending) set({ subjectPending: pending }); },

  fetchPolicyIfOlder: (maxAgeMs) => {
    if (inFlight) return inFlight;
    const { source, partial } = get();
    if (source === 'server' && !partial && Date.now() - lastServerAt < maxAgeMs) return Promise.resolve();
    return get().fetchPolicy();
  },

  setPolicySubject: (subject) => {
    if (get().subjectPending) set({ subjectPending: false });
    if (sameSubject(subject, get().subject)) return;
    set({ ...resolved(get().rawPolicy, subject), subject });
  },

  resolveFor: (subject) => resolvePolicy(get().rawPolicy, subject).policy,

  coversAddress: (email) => {
    const domains = get().scopeDomains;
    if (!domains) return true;
    const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
    return domains.includes(domain);
  },

  getOrganisation: () => get().policy.organisation ?? DEFAULT_ORGANISATION_POLICY,


  answeredSince: (time) => lastServerAt >= time,

  keepCopyFor: (login) => {
    const { source, partial } = get();
    const cached = readCachedPolicy();
    if (cached && !partial && (source === 'server' || source === 'cache')) writeCachedPolicy(cached, login);
  },

  refreshIfPartial: async () => {
    // A copy is asked for again too: it may be from days ago.
    if (IS_LITE || (get().loaded && !get().partial && get().source !== 'cache')) return;
    await get().fetchPolicy();
  },

  isSettingLocked: (key) => {
    const r = get().policy.restrictions[key];
    return r?.locked === true;
  },

  isSettingHidden: (key) => {
    const r = get().policy.restrictions[key];
    return r?.hidden === true;
  },

  isFeatureEnabled: (feature) => {
    const override = get().demoFeatureOverrides[feature];
    if (override !== undefined) return override;
    return get().policy.features[feature] ?? true;
  },

  getRestriction: (key) => {
    return get().policy.restrictions[key];
  },

  getEffectiveDefault: (key) => {
    return get().policy.defaults[key];
  },

  getThemePolicy: () => {
    return get().policy.themePolicy || { ...DEFAULT_THEME_POLICY };
  },

  getColorModePolicy: () => {
    const tp = get().policy.themePolicy || DEFAULT_THEME_POLICY;
    // policy.json is written by hand: anything but the three modes is no default.
    const mode = COLOR_MODES.find((m) => m === tp.defaultColorMode) ?? null;
    const locked = tp.lockColorMode === true;
    return { mode: locked ? mode ?? 'system' : mode, locked };
  },

  getForcedThemeId: (availableThemeIds) => {
    const forceEnabledThemes = get().policy.forceEnabledThemes || [];
    if (!availableThemeIds || availableThemeIds.length === 0) {
      return forceEnabledThemes[0] || null;
    }

    const available = new Set(availableThemeIds);
    return forceEnabledThemes.find((themeId) => available.has(themeId)) || null;
  },

  isThemeDisabled: (themeId, isBuiltIn) => {
    const tp = get().policy.themePolicy || DEFAULT_THEME_POLICY;
    if (isBuiltIn) {
      return (tp.disabledBuiltinThemes || []).includes(themeId);
    }
    return (tp.disabledThemes || []).includes(themeId);
  },

  isPluginForceEnabled: (pluginId) => {
    return (get().policy.forceEnabledPlugins || []).includes(pluginId);
  },

  isThemeForceEnabled: (themeId) => {
    return (get().policy.forceEnabledThemes || []).includes(themeId);
  },
}));

// A lookup that never ends must not keep a login's settings away for good.
const SUBJECT_WAIT_MS = 10_000;

/**
 * Resolves once the policy is the one of the login now active: at once when
 * it is, and at the latest after a while.
 */
export function policySubjectSettled(): Promise<void> {
  if (!usePolicyStore.getState().subjectPending) return Promise.resolve();
  return new Promise((resolve) => {
    let stop = () => {};
    const done = () => {
      clearTimeout(timer);
      stop();
      resolve();
    };
    const timer = setTimeout(done, SUBJECT_WAIT_MS);
    stop = usePolicyStore.subscribe((state) => {
      if (!state.subjectPending) done();
    });
  });
}

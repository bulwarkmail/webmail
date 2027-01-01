'use client';

// Runtime that boots inside the null-origin plugin sandbox iframe.
//
// Lifecycle:
//   1. Iframe loads → posts 'sandbox-ready' to the window that framed it
//      (`window.parent`, targeted at this document's own URL origin - see
//      `resolveHost`). A top-level load has no host and stays inert.
//   2. Parent posts 'init' with the bundle code + manifest + mode/slot.
//   3. We evaluate the bundle in a `new Function` scope with React/ReactDOM
//      injected as globals; the bundle is CommonJS-style (`module.exports = {
//      slots, hooks, activate }`). ES-module syntax inside the bundle is a
//      build-time concern handled by the plugin's bundler.
//   4. In background mode: register hook handlers and call `activate(api)`.
//      The host installs HookBus stubs and dispatches via 'hook-invoke'.
//   5. In slot mode: look up `slots[slot].component`, render it into the
//      iframe body, push height back via ResizeObserver.

import { useEffect } from 'react';
import * as React from 'react';
import * as ReactJSXRuntime from 'react/jsx-runtime';
import type {
  HostToSandbox,
  SandboxToHost,
  InitPayload,
  BackgroundInit,
  SlotInit,
  RegionalSnapshot,
} from './protocol';
import { BUNDLE_KEY_META, HOST_ORIGIN_META, TEST_HOST_MESSAGE } from './protocol';
import { applyThemeAttributes, themeSnapshotToCSS, type ThemeSnapshot } from './host-theme';
import { backgroundReactDom, backgroundUiKit } from './ui-kit/background-kit';
import { initFloatingDropdownBridge, dispatchFloatingDropdownEvent, dispatchFloatingMenuEvent, initKitLinkOpener } from './ui-kit/floating-dropdown-bridge';
import { interpolate, lookup, textDirection, type LocaleTables } from './plugin-i18n';
import { isFillableSlot, isInlineSlot, MAX_INLINE_SLOT_WIDTH, maxSlotHeight } from './slot-layout';
import { frameEscapeListener } from './frame-escape';
import { watchScriptFocus } from './focus-report';
import { closeFrameNetwork } from './frame-network';
import { blockMediaSaving, NO_SAVE_MEDIA_IMPORTANT_CSS } from '../device-frame';
import type {
  AppInfoView, AppSettingsView, HostFeaturesView, SettingsSearchResult, CalendarEventInput, CalendarEventView, CalendarView, ComposeInput, DraftInput, EmailForwardInput, EmailForwardResult, EmailReadView,
  EmailSummary, IdentityPatch, IdentityView, MailboxView, NotificationInput, SlotName, TaskInput,
  TaskView, TemplateInput, TemplateView, VacationInput, VacationView, ComposerSnapshot, ComposerAttachmentData,
} from '../plugin-types';
import { AddressBook, ContactCard } from '../jmap/types';
import type { FileLink, FileService } from '../compose/file-links';
import { withAssistantRuntime } from './assistant/runtime';
import { DEFAULT_API_TIMEOUT_MS, NETWORK_API_TIMEOUT_MS } from './api-timeouts';
import { apiErrorFromHost, apiTimeoutError } from './api-errors';
import { thrownText } from '@/lib/error-message';
import { EncryptionAtRestConfig, PublicKeyInput } from '@/stores/account-security-store';
import { parseSharedJson, type PlainDataCache } from './plain-data';

const plainDataCache: PlainDataCache = new Map();

// ─── Module-scope state ──────────────────────────────────────

interface PluginExports {
  slots?: Record<string, { component: React.ComponentType<Record<string, unknown>>; shouldShow?: (ctx: unknown) => boolean; order?: number; fill?: boolean; startFolded?: boolean; placeholderHeight?: number }>;
  hooks?: Record<string, (...args: unknown[]) => unknown>;
  /**
   * Keyboard shortcut bindings. Each entry's `handler` is registered as a
   * hook named `shortcut:<id>` so the host's keydown dispatcher can fire it.
   * The handler gets what the shortcut is about: { view, composerId } and,
   * with email:read, { emailId, accountId, selection } (app-context.ts).
   */
  shortcuts?: Record<string, {
    keys: string;
    label: string;
    category?: string;
    handler: (context?: { view: string; emailId?: string; accountId?: string; selection?: { text: string }; composerId?: string }) => void | Promise<void>;
  }>;
  activate?: (api: unknown) => void | Promise<void> | { dispose: () => void };
  default?: unknown;
}

let parentWindow: Window | null = null;
let parentOrigin: string | null = null;
let pluginExports: PluginExports | null = null;
let mode: 'background' | 'slot' | null = null;
let bootDone = false;
// Guards the initial sandbox-ready post against React strict mode's double
// useEffect invocation; the parent only needs to be pinged once per iframe.
let readyPosted = false;

const pendingApi = new Map<string, { resolve: (v: unknown) => void; reject: (err: Error) => void }>();

// The plugin's settings. One object for the iframe's lifetime, updated in
// place on 'settings-change', so code that kept a reference sees new values.
const settingsState: Record<string, unknown> = {};

// The app language and regional settings, pushed by the host on init and on every change.
let currentRegional: RegionalSnapshot = {
  locale: 'en',
  dateLocale: 'en',
  hour12: false,
  timeZone: 'UTC',
  firstDayOfWeek: 1,
};

const localeListeners = new Set<(locale: string) => void>();

// The plugin's strings. The host sends only the tables of the current locale
// chain (plugin-i18n tablesFor) and the next ones with each locale-change.
let localeTables: LocaleTables = {};

/** Add the tables a locale-change brought; strings the plugin added itself win. */
function mergeLocaleTables(next: LocaleTables | undefined): void {
  if (!next) return;
  for (const [locale, table] of Object.entries(next)) {
    localeTables[locale] = { ...table, ...(localeTables[locale] ?? {}) };
  }
}
function currentLocale(): string {
  return (globalThis as unknown as { __PLUGIN_LOCALE__?: string }).__PLUGIN_LOCALE__ || 'en';
}

function applyLocale(locale: string, regional?: RegionalSnapshot): void {
  (globalThis as unknown as { __PLUGIN_LOCALE__?: string }).__PLUGIN_LOCALE__ = locale;
  if (regional) {
    currentRegional = regional;
  } else {
    currentRegional = {
      ...currentRegional,
      locale,
      dateLocale: locale,
    };
  }
  // The kit's date and time fields read these.
  (globalThis as unknown as { __PLUGIN_REGIONAL__?: RegionalSnapshot }).__PLUGIN_REGIONAL__ = currentRegional;
  document.documentElement.lang = locale;
  // Slots sit inside an RTL page in Arabic, Hebrew and Persian; their own
  // document has to flip too.
  document.documentElement.dir = textDirection(locale);
  for (const listener of localeListeners) {
    try { listener(locale); } catch (err) { console.error('[plugin] locale listener failed', err); }
  }
}

function formatIntl(date: Date | number | string, options: Intl.DateTimeFormatOptions): string {
  try {
    const d = date instanceof Date ? date : new Date(date);
    if (isNaN(d.getTime())) return '';
    const locale = currentRegional.dateLocale || currentRegional.locale || 'en';
    return new Intl.DateTimeFormat(locale, { timeZone: currentRegional.timeZone, ...options }).format(d);
  } catch {
    return '';
  }
}

function formatTime(date: Date | number | string, options?: Intl.DateTimeFormatOptions): string {
  return formatIntl(date, { hour12: currentRegional.hour12, hour: 'numeric', minute: 'numeric', ...options });
}

function formatDate(date: Date | number | string, options?: Intl.DateTimeFormatOptions): string {
  return formatIntl(date, options ?? {});
}
const settingsListeners = new Set<(settings: Record<string, unknown>) => void>();

function applySettings(next: Record<string, unknown>): void {
  for (const key of Object.keys(settingsState)) delete settingsState[key];
  Object.assign(settingsState, next);
  for (const listener of settingsListeners) {
    try { listener(settingsState); } catch (err) { console.error('[plugin] settings listener failed', err); }
  }
}
/** The parts ui.confirm and ui.alert take. */
interface DialogOptions {
  title?: string;
  message?: string;
  confirmLabel?: string;
  items?: string[];
  detail?: string;
  link?: { label?: string; url: string };
  checkbox?: DialogCheckbox;
}
interface DialogCheckbox { label: string; checked?: boolean }

/** What api.storage.onChange hands a listener. */
export interface StorageChange { key: string; value: unknown; removed: boolean }
type StorageSelector = string | { prefix: string } | null;
const storageListeners = new Set<{ selector: StorageSelector; listener: (change: StorageChange) => void }>();

function storageSelects(selector: StorageSelector, key: string): boolean {
  if (selector === null) return true;
  if (typeof selector === 'string') return selector === key;
  return key.startsWith(selector.prefix);
}

function applyStorageChange(change: StorageChange): void {
  for (const { selector, listener } of storageListeners) {
    if (!storageSelects(selector, change.key)) continue;
    try { listener(change); } catch (err) { console.error('[plugin] storage listener failed', err); }
  }
}

/**
 * api.storage.onChange(key, listener), onChange({ prefix }, listener) or
 * onChange(listener) for every key. Returns an unsubscribe function.
 */
function onStorageChange(first: unknown, second?: unknown): () => void {
  const listener = (typeof first === 'function' ? first : second) as ((change: StorageChange) => void) | undefined;
  if (typeof listener !== 'function') throw new Error('storage.onChange: pass a listener function');
  let selector: StorageSelector = null;
  if (typeof first === 'string') selector = first;
  else if (first && typeof first === 'object' && typeof (first as { prefix?: unknown }).prefix === 'string') {
    selector = { prefix: (first as { prefix: string }).prefix };
  } else if (typeof first !== 'function' && first !== null && first !== undefined) {
    throw new Error('storage.onChange: the first argument is a key, { prefix } or the listener');
  }
  const entry = { selector, listener };
  storageListeners.add(entry);
  return () => { storageListeners.delete(entry); };
}

const configListeners = new Set<(config: Record<string, unknown>) => void>();
let configWatched = false;

/** api.config.onChange: tells the host once per frame that this frame listens. */
function onConfigChange(listener: (config: Record<string, unknown>) => void): () => void {
  if (typeof listener !== 'function') throw new Error('onConfigChange: pass a listener function');
  configListeners.add(listener);
  if (!configWatched) {
    configWatched = true;
    void callApi('plugin.watchConfig', []).catch(() => { configWatched = false; });
  }
  return () => { configListeners.delete(listener); };
}

function applyConfigChange(config: Record<string, unknown>): void {
  for (const listener of configListeners) {
    try { listener(config); } catch (err) { console.error('[plugin] config listener failed', err); }
  }
}

// What api.host.features says: one object for the iframe's lifetime,
// updated in place on 'host-change' like the settings.
// noThirdPartyTraffic starts on, as the host's own mode does until it knows.
const hostFeaturesState: HostFeaturesView = { externalSenderLabel: false, externalRecipientWarning: false, noThirdPartyTraffic: true };
const hostFeatureListeners = new Set<(features: HostFeaturesView) => void>();

function applyHostFeatures(next: HostFeaturesView | undefined): void {
  if (!next) return;
  hostFeaturesState.externalSenderLabel = next.externalSenderLabel === true;
  hostFeaturesState.externalRecipientWarning = next.externalRecipientWarning === true;
  // A host older than 1.20 doesn't send it, and never let such a plugin run in the mode.
  hostFeaturesState.noThirdPartyTraffic = next.noThirdPartyTraffic === true;
  // The AI assistant's flags (lib/plugin-sandbox/assistant): whatever the host
  // names, true or false; one it no longer names turns false.
  const flags = hostFeaturesState as unknown as Record<string, boolean>;
  const core = new Set(['externalSenderLabel', 'externalRecipientWarning', 'noThirdPartyTraffic']);
  for (const key of Object.keys(flags)) {
    if (!core.has(key) && !(key in next)) flags[key] = false;
  }
  for (const [key, value] of Object.entries(next)) {
    if (!core.has(key)) flags[key] = value === true;
  }
  for (const listener of hostFeatureListeners) {
    try { listener(hostFeaturesState); } catch (err) { console.error('[plugin] host feature listener failed', err); }
  }
}
const pendingCallbacks = new Map<string, { resolve: (v: unknown) => void; reject: (err: Error) => void }>();

// ─── Text checkers (api.composer.registerChecker) ─────────────

type CheckKindName = 'spelling' | 'grammar' | 'style' | 'other';
/** What the host sends a checker. Segment text uses U+FFFC for inline objects. */
interface CheckRequest {
  composerId: string;
  revision: string;
  language: string;
  full: boolean;
  order: string[];
  segments: { id: string; text: string }[];
  objectReplacement: string;
}
interface CheckAnnotation {
  segmentId: string;
  offset: number;
  length: number;
  kind: CheckKindName;
  message: string;
  shortMessage?: string;
  replacements?: string[];
  ruleId?: string;
  ruleLabel?: string;
  id?: string;
}
type CheckResult = CheckAnnotation[] | { annotations?: CheckAnnotation[]; status?: 'ok' | 'unavailable' | 'paused'; message?: string; retryAfterMs?: number };
interface CheckerDefinition {
  id: string;
  label: string;
  kinds: CheckKindName[];
  debounceMs?: number;
  languages?: string[];
  mode?: 'typing' | 'on-demand';
  warnBeforeSend?: boolean;
  check?: (request: CheckRequest) => CheckResult | Promise<CheckResult>;
  onAction?: (event: { composerId: string; annotation: CheckAnnotation & { text: string }; action: 'ignore' | 'dictionary' | 'disable-rule' }) => unknown;
}
interface CheckerHandle {
  id: string;
  update: (patch: { label?: string; kinds?: CheckKindName[]; debounceMs?: number; warnBeforeSend?: boolean }) => Promise<true>;
  recheck: () => Promise<true>;
  dispose: () => Promise<void>;
}
const hookHandlers: Record<string, (...args: unknown[]) => unknown> = {};

function sendToHost(msg: SandboxToHost, transfer?: Transferable[]): void {
  if (!parentWindow || !parentOrigin) return;
  if (transfer) parentWindow.postMessage(msg, parentOrigin, transfer);
  else parentWindow.postMessage(msg, parentOrigin);
}

// ─── Activity reports ────────────────────────────────────────

/**
 * Input that counts as the user being here for the host's idle timeout: the
 * host window's own list (components/session/session-timeout-guard.tsx),
 * which input in this frame never reaches. Focus doesn't count there and
 * doesn't here: a focused frame left alone would keep the session open.
 */
const ACTIVITY_EVENTS = ['pointermove', 'touchstart', 'wheel'] as const;
/** A click or a key: the user acted in this frame, which lets the plugin open a full-screen panel on a phone (user-actions.ts). */
const ACTED_EVENTS = ['pointerdown', 'keydown'] as const;

/**
 * At most one report this often. The idle limit is whole minutes, so a
 * report up to 15 s late costs at most 15 s of it, while a user working in
 * the frame sends no more than four messages a minute.
 */
export const ACTIVITY_REPORT_MS = 15_000;

let reportActivity: ((what: null | 'acted' | 'script-focus') => void) | null = null;
let lastActivityReport = -Infinity;
let lastActedReport = -Infinity;
/** At most one report of acting this often. */
export const ACTED_REPORT_MS = 1000;

/**
 * Reports the user's input until the returned function is called. What an
 * event was is known from the listener that got it, and the clock is taken
 * here: the plugin's code, which runs later in the same page, can redefine
 * what `event.type` and `Date.now` answer. `isTrusted` it can't: that one is
 * fixed on each event, and false for an event a script dispatches.
 */
function reportUserInput(): () => void {
  const now = Date.now;
  const onActivity = (event: Event) => {
    if (!event.isTrusted || !reportActivity) return;
    const at = now();
    if (at - lastActivityReport < ACTIVITY_REPORT_MS) return;
    lastActivityReport = at;
    reportActivity(null);
  };
  const onActed = (event: Event) => {
    if (!event.isTrusted || !reportActivity) return;
    const at = now();
    if (at - lastActedReport < ACTED_REPORT_MS) return;
    lastActedReport = at;
    lastActivityReport = at;
    reportActivity('acted');
  };
  const stopWatchingFocus = watchScriptFocus(() => reportActivity?.('script-focus'));
  for (const event of ACTIVITY_EVENTS) window.addEventListener(event, onActivity, { capture: true, passive: true });
  for (const event of ACTED_EVENTS) window.addEventListener(event, onActed, { capture: true, passive: true });
  return () => {
    stopWatchingFocus();
    for (const event of ACTIVITY_EVENTS) window.removeEventListener(event, onActivity, { capture: true });
    for (const event of ACTED_EVENTS) window.removeEventListener(event, onActed, { capture: true });
  };
}

/**
 * The port reports go through, handed to the host with 'sandbox-ready',
 * before any plugin code runs. The plugin shares this frame and can post to
 * the host as the runtime does, but it never sees this port, and the host
 * counts only what comes through it. `postMessage` is bound now, so a
 * plugin patching MessagePort.prototype later doesn't get hold of the port.
 * (A privileged, same-origin plugin can reach the host page anyway.)
 */
function openActivityPort(): MessagePort | null {
  if (typeof MessageChannel === 'undefined') return null;
  const channel = new MessageChannel();
  const post = channel.port1.postMessage.bind(channel.port1);
  reportActivity = (what) => {
    try { post(what); } catch { /* host gone */ }
  };
  return channel.port2;
}

// ─── Host binding ────────────────────────────────────────────

/**
 * The one window allowed to drive this runtime, and the origin it must post
 * from. Both are fixed from browser-owned facts at load time and never
 * learned from a message:
 *
 *  - `window.parent` is the document that framed us. The host bridge creates
 *    that iframe itself, so this is the mirror of its own contentWindow check.
 *    A top-level load (window.open from another site, a typed URL) has no
 *    parent - `parent === window` - and gets no host at all: `window.opener`
 *    is never a host.
 *  - `location.origin` is the URL origin even when this iframe runs with an
 *    opaque origin (sandbox="allow-scripts"), and the host page is served
 *    from that same origin: the bridge loads a same-origin path. The route
 *    CSP's frame-ancestors also admits the portals the operator lets frame
 *    the mail UI (#1533), so the origin check on every message is what keeps
 *    a portal that frames this route directly from driving it.
 *  - On the plugin origin (PLUGIN_FRAME_SUBDOMAIN, frame-origin.ts) the host
 *    page is not served from this document's origin. The server then names
 *    the webmail's origin in the document it writes (sandbox-document.ts),
 *    from the host name of the request: a fact of the response, like the
 *    script that reads it, and never a message or a part of the URL.
 *
 * Pinning the first sender instead (pre-fix) let any website window.open()
 * the route, post its own `init` before a real host could, and run its code
 * under this document's `'unsafe-eval'` CSP in the webmail origin
 * (GHSA-96cx-gx36-3g79). Returns null when there is no acceptable host.
 */
function resolveHost(): { window: Window; origin: string } | null {
  if (typeof window === 'undefined') return null;
  const parent = window.parent;
  if (!parent || parent === window) return null;
  const origin = hostOriginOfDocument() ?? window.location.origin;
  // 'null' is what opaque URL origins (blob:, data:, file:) serialise to; an
  // attacker frame could match it, so it never counts as a host origin.
  if (!origin || origin === 'null') return null;
  return { window: parent, origin };
}

/** The webmail's origin as the server wrote it into a plugin-origin document. */
function hostOriginOfDocument(): string | null {
  if (typeof document === 'undefined') return null;
  const value = document.querySelector(`meta[name="${HOST_ORIGIN_META}"]`)?.getAttribute('content');
  if (!value) return null;
  try {
    const url = new URL(value);
    // An origin and nothing else, over http(s).
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.origin !== value) return null;
    // The scheme is this frame's own. The plugin host and its webmail always
    // share one (frame-origin.ts), and the browser knows it for certain; the
    // server, behind a TLS proxy that sends no X-Forwarded-Proto, takes an
    // HTTPS webmail for plain HTTP, and every message from it would miss the
    // origin pin.
    return `${window.location.protocol}//${url.host}`;
  } catch {
    return null;
  }
}

// ─── Theme replay ────────────────────────────────────────────

const THEME_STYLE_ID = '__plugin_host_theme';

/**
 * Replay a host theme snapshot inside the iframe: inject the token + font CSS
 * and mirror the `.dark` class onto <html> so plugin styles that key off
 * `.dark` (or read `var(--color-*)`) behave like the host. Idempotent — safe
 * to call again on every 'theme-change'.
 */
function applyHostTheme(theme: ThemeSnapshot): void {
  if (typeof document === 'undefined') return;
  let styleEl = document.getElementById(THEME_STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = THEME_STYLE_ID;
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = themeSnapshotToCSS(theme);
  document.documentElement.classList.toggle('dark', theme.dark);
  // Large targets, layout and motion, which the kit follows.
  applyThemeAttributes(document.documentElement, theme);
}

function uid(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

// ─── Sandboxed API facade (calls flow to host via postMessage) ─


function callApi(method: string, args: unknown[], timeoutMs: number = DEFAULT_API_TIMEOUT_MS): Promise<unknown> {
  const id = uid();
  return new Promise((resolve, reject) => {
    pendingApi.set(id, { resolve, reject });
    sendToHost({ type: 'api-request', id, method, args });
    // Bounded so a hung host can't leak the promise forever. Interactive UI
    // dialogs (ui.confirm/ui.alert) pass timeoutMs <= 0 to opt out: they wait
    // for human input, the host always resolves them on confirm/cancel/close,
    // and any still-pending call dies with the iframe on teardown - so there's
    // nothing to leak, and a thinking user must not trip a 30s timeout.
    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      setTimeout(() => {
        const entry = pendingApi.get(id);
        if (!entry) return;
        pendingApi.delete(id);
        entry.reject(apiTimeoutError(method, timeoutMs));
      }, timeoutMs);
    }
  });
}

// ─── api.proxy streams ───────────────────────────────────────

interface ProxyStream {
  controller?: ReadableStreamDefaultController<Uint8Array>;
  onProgress?: (loaded: number, total: number) => void;
}
const proxyStreams = new Map<string, ProxyStream>();

interface ProxyFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | ArrayBuffer | Uint8Array | Blob | null;
  /** "text" (default), "json", "arraybuffer", or "stream" for a ReadableStream body. */
  responseType?: 'text' | 'json' | 'arraybuffer' | 'stream';
  /** Upload progress, in bytes. */
  onProgress?: (loaded: number, total: number) => void;
  /** Store these JSON fields of the response as the credential instead of returning them. */
  capture?: { secret: string; username?: string };
  /** Stops the request (and a streamed body). */
  signal?: AbortSignal;
}

async function proxyFetch(credentialId: string, url: string, init: ProxyFetchInit = {}): Promise<unknown> {
  // The abort event of a signal already aborted doesn't come again.
  if (init.signal?.aborted) throw new Error('cancelled');
  const streamId = uid().replace(/[^a-z0-9]/g, '').slice(0, 24);
  const entry: ProxyStream = { onProgress: init.onProgress };
  proxyStreams.set(streamId, entry);
  const stream = init.responseType === 'stream'
    ? new ReadableStream<Uint8Array>({
        start(controller) { entry.controller = controller; },
        cancel() {
          proxyStreams.delete(streamId);
          void callApi('proxy.cancel', [streamId]).catch(() => {});
        },
      })
    : null;
  const abort = () => {
    void callApi('proxy.cancel', [streamId]).catch(() => {});
    try { entry.controller?.error(new Error('cancelled')); } catch { /* closed */ }
    proxyStreams.delete(streamId);
  };
  init.signal?.addEventListener('abort', abort, { once: true });
  const { onProgress: _p, signal: _s, ...plain } = init;
  void _p; void _s;
  try {
    // No overall timeout: a big upload or a long AI answer takes as long as
    // it takes, and api.proxy.cancel / the signal stop it.
    const res = await callApi('proxy.fetch', [credentialId, url, { ...plain, streamId }], 0) as Record<string, unknown>;
    if (!stream || !res.ok) proxyStreams.delete(streamId);
    return stream && res.ok ? { ...res, body: stream } : res;
  } catch (err) {
    proxyStreams.delete(streamId);
    throw err;
  }
}

// ─── api.http.eventSource ────────────────────────────────────

interface EventSourceInit {
  /** Sent with every connection, e.g. Authorization. */
  headers?: Record<string, string>;
  /** Each event the server sends; `type` is "message" when the server names none. */
  onEvent: (event: { type: string; data: string; lastEventId: string }) => void;
  /** The connection stands (again, after a reconnect). */
  onOpen?: () => void;
  /**
   * The connection failed or the server ended it. `closed: false`: the host
   * reconnects by itself. `closed: true`: it gave up (the server refused,
   * `status` says how); subscribe anew, e.g. with a fresh token.
   */
  onError?: (error: { message: string; status?: number; closed: boolean }) => void;
}
const eventSources = new Map<string, EventSourceInit>();

async function openEventSource(url: string, init: EventSourceInit): Promise<{ close: () => void }> {
  if (!init || typeof init.onEvent !== 'function') throw new Error('onEvent must be a function');
  const streamId = uid().replace(/[^a-z0-9]/g, '').slice(0, 24);
  eventSources.set(streamId, init);
  try {
    await callApi('http.openEventStream', [url, { headers: init.headers, streamId }]);
  } catch (err) {
    eventSources.delete(streamId);
    throw err;
  }
  return {
    close: () => {
      if (!eventSources.delete(streamId)) return;
      void callApi('http.closeEventStream', [streamId]).catch(() => {});
    },
  };
}

function invokeHostCallback(callbackId: string, args: unknown[]): Promise<unknown> {
  const id = uid();
  return new Promise((resolve, reject) => {
    pendingCallbacks.set(id, { resolve, reject });
    sendToHost({ type: 'callback-invoke', id, callbackId, args });
    setTimeout(() => {
      const entry = pendingCallbacks.get(id);
      if (!entry) return;
      pendingCallbacks.delete(id);
      entry.reject(new Error('host callback timed out after 30s'));
    }, 30_000);
  });
}

/**
 * Walks an object graph received from the host and rehydrates
 * `{ __pluginCallback: id }` markers into stub functions that round-trip via
 * the 'callback-invoke' RPC. Mirrors `encodeCallbacks` in host-bridge.ts.
 */
function decodeCallbacks(value: unknown, depth = 0): unknown {
  if (depth > 6) return null;
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => decodeCallbacks(v, depth + 1));
  const obj = value as Record<string, unknown>;
  if (typeof obj.__pluginCallback === 'string') {
    const cbId = obj.__pluginCallback;
    return (...args: unknown[]) => invokeHostCallback(cbId, args);
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = decodeCallbacks(v, depth + 1);
  }
  return out;
}

type PluginManifest = BackgroundInit['manifest'];

type PluginKeywordVisibility = 'show' | 'hide' | 'unread';

interface PluginKeywordDefinition {
  id: string;
  label: string;
  color: string;
  visibility?: PluginKeywordVisibility;
  /** The plugin that added it with keywords.add; absent on the user's own tags. */
  addedBy?: string;
}

type PluginKeywordDefinitionInput = Omit<PluginKeywordDefinition, 'color' | 'addedBy'> & { color?: string };

type PluginKeywordPatch = Pick<PluginKeywordDefinition, 'id'> &
  Partial<Pick<PluginKeywordDefinition, 'label' | 'color' | 'visibility'>>;

interface PluginKeywordCounts {
  total: number;
  unread: number;
}

/** The plugin's api, with the AI assistant's host APIs (lib/plugin-sandbox/assistant) added. */
function buildPluginApi(manifest: PluginManifest) {
  return withAssistantRuntime(buildCoreApi(manifest), callApi);
}

function buildCoreApi(manifest: PluginManifest) {
  applySettings({ ...manifest.settings });
  localeTables = JSON.parse(JSON.stringify(manifest.locales ?? {}));
  return {
    plugin: {
      id: manifest.id,
      version: manifest.version,
      /** Current settings, defaults filled in. Updated in place when the user changes them. */
      settings: settingsState,
      /** Called with the new settings whenever the user changes them. Returns an unsubscribe function. */
      onSettingsChange: (listener: (settings: Record<string, unknown>) => void) => {
        settingsListeners.add(listener);
        return () => { settingsListeners.delete(listener); };
      },
    },
    /**
     * Bulwark features that replace what plugins did, so a plugin can step
     * back while Bulwark does its job. Updated in place; no permission needed.
     */
    host: {
      features: hostFeaturesState,
      /** Called with the new features whenever one turns on or off. Returns an unsubscribe function. */
      onFeaturesChange: (listener: (features: HostFeaturesView) => void) => {
        hostFeatureListeners.add(listener);
        return () => { hostFeatureListeners.delete(listener); };
      },
    },
    /**
     * The OS certificate store and smart cards, in the desktop app. Privileged tier
     * with the `keystore` permission, when api.host.features.keystore is true. The
     * shell asks the user first, so any call can answer keystore:cancelled. Key
     * operations have no timeout here: the OS may be showing a PIN prompt, and the shell
     * gives up by itself. Errors are bare codes: keystore:cancelled, ask-first, not-found,
     * unsupported, locked, invalid, failed. `{ quiet: true }` never opens a dialog: it
     * answers from what's already allowed, or with ask-first. Use it for anything the user
     * didn't just ask for.
     */
    keystore: {
      /** Certificates fit for mail that have a private key. The OS doesn't prompt, and it has the usual timeout. */
      list: (options?: { quiet?: boolean }) => callApi('keystore.list', [options]),
      /**
       * Signs a CMS message's signed attributes, given as their DER (a SET): content type,
       * message digest and signing time at least. The shell hashes them, and asks every time.
       * scheme: { scheme: 'rsa-pkcs1' | 'rsa-pss' | 'ecdsa', hash }. RSA gives the raw signature, ECDSA DER.
       */
      sign: (id: string, signedAttributes: Uint8Array, scheme: unknown) => callApi('keystore.sign', [id, signedAttributes, scheme], 0) as Promise<Uint8Array>,
      /** Unwraps a content key. scheme: { scheme: 'rsa-pkcs1' } or { scheme: 'rsa-oaep', hash, label? }. */
      decrypt: (id: string, data: Uint8Array, scheme: unknown, options?: { quiet?: boolean }) => callApi('keystore.decrypt', [id, data, scheme, options], 0) as Promise<Uint8Array>,
      /** ECDH: the raw shared secret, big-endian, from the peer's SubjectPublicKeyInfo. */
      agree: (id: string, peerPublicKey: Uint8Array, options?: { quiet?: boolean }) => callApi('keystore.agree', [id, peerPublicKey, options], 0) as Promise<Uint8Array>,
    },
    /** The app the plugin runs in: product, the administrator's name for it, version, edition. No permission needed. */
    app: {
      getInfo: () => callApi('app.getInfo', []) as Promise<AppInfoView>,
      /** Settings matching a query (the user's language or English): page, label, description. No permission needed. */
      searchSettings: (query: string, options?: { limit?: number }) =>
        callApi('app.searchSettings', [query, options]) as Promise<SettingsSearchResult[]>,
      /** The user's preferences: layout, formats, reading and sending behaviour. Needs settings:read. */
      getSettings: () => callApi('app.getSettings', []) as Promise<AppSettingsView>,
    },
    crypto: {
      getPublicKeys: () => callApi('crypto.getPublicKeys', []),
      createPublicKey: (input: PublicKeyInput) => callApi('crypto.createPublicKey', [input]),
      removePublicKey: (keyId: string) => callApi('crypto.removePublicKey', [keyId]),
      setEncryptionAtRest: (config: EncryptionAtRestConfig) => callApi('crypto.setEncryptionAtRest', [config]),
      getEncryptionAtRest: () => callApi('crypto.getEncryptionAtRest', []),
      getWebAuthn: (masterCredentialIdBytes: number[]) => callApi('crypto.getWebAuthn', [masterCredentialIdBytes, manifest.id], 0),
      createWebAuthn: (name: string, displayName: string) => callApi('crypto.createWebAuthn', [manifest.id, name, displayName], 0),
      getPublicKeyFromWKD: (email: string) => callApi('crypto.getPublicKeyFromWKD', [email]),
    },
    storage: {
      get: (key: string) => callApi('storage.get', [key]),
      /**
       * `{ sync: true }` keeps the key in the account's synced settings: it
       * reaches every browser of the account, and later sets and removes of
       * the key follow. At most 16 KB per plugin; past that the set throws
       * "Synced plugin storage is full". Never put a secret here.
       */
      set: (key: string, value: unknown, options?: { sync?: boolean }) =>
        callApi('storage.set', options === undefined ? [key, value] : [key, value, options]),
      remove: (key: string) => callApi('storage.remove', [key]),
      keys: () => callApi('storage.keys', []),
      /**
       * Called when a key changes, in every frame of the plugin and its
       * background, also when another tab or (for synced keys) another
       * browser of the account changed it: onChange('key', fn),
       * onChange({ prefix: 'notes:' }, fn) or onChange(fn) for all keys. The
       * listener gets { key, value, removed }; setting a key to the value it
       * has is no change. Returns an unsubscribe function.
       */
      onChange: (keyOrListener: string | { prefix: string } | ((change: StorageChange) => void), listener?: (change: StorageChange) => void) =>
        onStorageChange(keyOrListener, listener),
    },
    /**
     * Translation through the service the administrator set up on this
     * server. Needs `translate`. text() takes `text` or `html` (cut to text
     * first), at most 5000 characters, and rejects with an error whose `code`
     * says why: not_configured (no service: tell the user to ask their
     * administrator), rate_limited, too_long, empty, timeout, failed.
     * detect() guesses a language in the browser and sends nothing.
     */
    translate: {
      text: (opts: { text?: string; html?: string; to: string; from?: string }) =>
        callApi('translate.text', [opts], 30_000) as Promise<{ text: string; from: string | null; to: string }>,
      languages: () =>
        callApi('translate.languages', []) as Promise<{ available: boolean; provider: string | null; languages: string[] }>,
      detect: (opts: { text?: string; html?: string }) =>
        callApi('translate.detect', [opts]) as Promise<{ language: string | null }>,
    },
    user: {
      getAccounts: () => callApi('user.getAccounts', []),
      /**
       * The signed-in user: their own JMAP account id (Stalwart's principal
       * id), address and name. Needs account:read.
       */
      getSelf: () => callApi('user.getSelf', []) as Promise<{ accountId: string; email: string; name: string }>,
      /**
       * Every mail account of the signed-in login: their own ('personal'),
       * team mailboxes they are a member of ('group') and mailboxes others
       * shared with them ('shared'); `isOpen` marks the open folder's.
       * Needs account:read.
       */
      getMailAccounts: () => callApi('user.getMailAccounts', []) as Promise<Array<{
        accountId: string; name: string; kind: 'personal' | 'group' | 'shared'; isReadOnly: boolean; isOpen: boolean;
      }>>,
      /**
       * People from the server's directory, as the named mail account (else
       * the user's own) sees it: by principal id (at most 20) or by a part
       * of their name or address (3 characters or more). At most 20 results
       * and 10 lookups a minute. `complete` is false when the administrator
       * turned directory lookups off; only the people the user shares an
       * account with are known then. Needs directory:read.
       */
      findPeople: (query: { text?: string; ids?: string[]; accountId?: string }) =>
        callApi('user.findPeople', [query], NETWORK_API_TIMEOUT_MS) as Promise<{
          people: Array<{ id: string; type: string; name: string; email: string }>; complete: boolean;
        }>,
      getIdentities: () => callApi('user.getIdentities', []),
      /** The IANA time zone the app shows times in (the user's setting, else the browser's). */
      getTimeZone: () => callApi('user.getTimeZone', []) as Promise<string>,
      logout: () => callApi('user.logout', []),
      /**
       * End the impersonation and sign back in to the account that started
       * it; signs out when the server holds nothing to return to. Only in an
       * impersonated session (the app-top-banner slot's `canReturn` says
       * whether a return is waiting). Needs auth:impersonation-return.
       */
      returnToOwnAccount: () => callApi('user.returnToOwnAccount', []) as Promise<void>,
    },
    http: {
      // A Blob/File body is sent as a binary request; options.headers may then
      // carry Content-Type and X-Plugin-* metadata for the receiving route.
      // Any other body keeps the stock JSON behaviour.
      post: (path: string, body: Record<string, unknown> | Blob, options?: { headers?: Record<string, string> }) =>
        callApi('http.post', [path, body, options], NETWORK_API_TIMEOUT_MS),
      fetch: (url: string, init?: unknown) => callApi('http.fetch', [url, init], NETWORK_API_TIMEOUT_MS),
      /**
       * Subscribes to Server-Sent Events from one of the manifest's
       * `httpOrigins` (permission `http:fetch`). The host holds the
       * connection, reconnects by itself and closes it with this frame.
       * Rejects as `fetch` does for an address the plugin may not reach.
       */
      eventSource: (url: string, init: EventSourceInit) => openEventSource(url, init),
    },
    // Safe keyword methods are available to untrusted plugins with the
    // matching email permission. Raw blob/submission methods remain restricted
    // to the privileged tier for crypto plugins.
    jmap: {
      /**
       * Enumerate keywords in the active account. JMAP servers supporting
       * Keyword/get supply exact counts and provider-label metadata; other
       * servers fall back to scanning message keywords.
       */
      getKeywords: (options?: { limit?: number }) =>
        callApi('jmap.getKeywords', [options]) as Promise<{
          keywords: Record<string, number>;
          scanned: number;
          total: number;
          complete: boolean;
          labels: Array<{
            id: string;
            name: string;
            color: string | null;
            total: number;
            unread: number;
            isProviderLabel: boolean;
            source: 'provider' | 'message';
          }>;
        }>,
      /**
       * Replace an email's complete keyword map. Omitted keywords are removed;
       * use api.email.setKeyword/removeKeyword for an incremental mutation.
       */
      setKeywords: (emailId: string, keywords: Record<string, true>, accountId?: string) =>
        callApi('jmap.setKeywords', [emailId, keywords, accountId]) as Promise<void>,
      /** Add one keyword without changing the message's other keywords. */
      setKeyword: (emailId: string, keyword: string, accountId?: string) =>
        callApi('jmap.setKeyword', [emailId, keyword, accountId]) as Promise<void>,
      /** Remove one keyword without changing the message's other keywords. */
      removeKeyword: (emailId: string, keyword: string, accountId?: string) =>
        callApi('jmap.removeKeyword', [emailId, keyword, accountId]) as Promise<void>,
      /** Fetch a blob's raw bytes by id. Resolves to a Uint8Array. */
      fetchBlob: (blobId: string, opts?: { name?: string; type?: string, rangeHeader?: number }) =>
        callApi('jmap.fetchBlob', [blobId, opts]) as Promise<Uint8Array>,
      /** Upload bytes to the mail server (email:blob-write); pass the blob id to a composer's onAttach. */
      uploadBlob: (content: Uint8Array, name: string, type: string) =>
        callApi('jmap.uploadBlob', [content, name, type]) as Promise<{ blobId: string; size: number; type: string; }>,
      /**
       * Submit a fully-formed raw RFC822 message (already signed/encrypted).
       * Rejects with an error named SendUnconfirmedError (code
       * 'send_unconfirmed') when the answer was lost and the message may have
       * gone out: don't send it again. A second send of the same Message-ID
       * is refused that way until the server shows the first didn't arrive.
       */
      sendRaw: (
        rawBytes: ArrayBuffer | ArrayBufferView,
        identityId: string,
        opts?: { delayedUntil?: string; envelopeRecipients?: string[] },
      ) => callApi('jmap.sendRaw', [rawBytes, identityId, opts]),
      /** Submit without putting in sent box a fully-formed raw RFC822 message (already signed/encrypted). Unconfirmed as with sendRaw. */
      submitRaw: (
        rawBytes: ArrayBuffer | ArrayBufferView,
        identityId: string,
        opts?: { delayedUntil?: string; envelopeRecipients?: string[] },
      ) => callApi('jmap.submitRaw', [rawBytes, identityId, opts]),
      /** Import a fully-formed raw RFC822 message into the user's mailbox. */
      importRaw: (
        rawBytes: ArrayBuffer | ArrayBufferView,
        mailboxRoles: string[],
        opts?:  { keywords?: Record<string, boolean>; accountId?: string },
      ) => callApi('jmap.importRaw', [rawBytes, mailboxRoles, opts]),
    },
    contacts: {
      get: (contactId: string) => callApi('contact.get', [contactId]) as Promise<ContactCard | null>,
      update: (contactId: string, updates: Partial<ContactCard>) => callApi('contact.update', [contactId, updates]) as Promise<void>,
      create: (contact: ContactCard) => callApi('contact.create', [contact]) as Promise<ContactCard>,
      search: (query: string) => callApi('contact.search', [query]) as Promise<ContactCard[]>,
      list: (addressBookId?: string) => callApi('contact.list', [addressBookId]) as Promise<ContactCard[]>,
      remove: (contactId: string) => callApi('contact.delete', [contactId]) as Promise<void>,
    },
    addressBooks: {
      list: () => callApi('addressbook.list', []) as Promise<AddressBook[]>,
      create: (name: string) => callApi('addressbook.create', [name]) as Promise<AddressBook>,
    },
    /**
     * Used to alterate files before they are uploaded to server.
     * Edited files are saved on indexedDB and remove once the upload to server begins.
     * `get` needs the email:blob-read permission. `save` needs
     * email:blob-write AND the privileged tier - replacing the bytes of a file
     * the user is about to send is not something an untrusted plugin may do.
     */
    upfiles: {
      save: (formerFileId:string, file:File) =>
        callApi('upfiles.save', [formerFileId, file]) as Promise<string>,
      get: (fileId:string) =>
        callApi('upfiles.get', [fileId]) as Promise<File>,
      /**
       * While an onBeforeBlobUpload handler moves the file elsewhere: how far
       * it is, for the attachment's chip (Bulwark 1.26 and later). The hook's
       * 15 minutes count from the last report. Resolves to false once the
       * user removed the file: stop the transfer then. Needs email:blob-write.
       */
      progress: (fileId: string, loaded: number, total: number) =>
        callApi('upfiles.progress', [fileId, loaded, total]) as Promise<boolean>,
    },
    // Notifications (permission: ui:notifications).
    notifications: {
      /**
       * A system notification when the user allowed them for the webmail,
       * otherwise a toast; either way it names this plugin. At most 5 a
       * minute. Clicking a system notification brings the webmail to the
       * front and fires this plugin's onNotificationClick hook with the tag.
       * Resolves to 'system' or 'toast'.
       */
      show: (notification: NotificationInput) =>
        callApi('notifications.show', [notification]) as Promise<'system' | 'toast'>,
    },
    // The message being written. `composerId` comes from the composer: the
    // context of a click on a composer action, or a composer slot's props.
    composer: {
      /** Capture own text and metadata for a conditional edit. Needs compose:read. */
      getSnapshot: (composerId: string) => callApi('composer.getSnapshot', [composerId]) as Promise<ComposerSnapshot>,
      /** Read a currently attached file. Needs email:blob-read. */
      readAttachment: (composerId: string, attachmentId: string) => callApi('composer.readAttachment', [composerId, attachmentId]) as Promise<ComposerAttachmentData>,
      /** The user's own text (no signature, no quote) as { html, text }. Needs compose:read. */
      getBody: (composerId: string) =>
        callApi('composer.getBody', [composerId]) as Promise<{ html: string; text: string }>,
      /** The selection as { html, text, empty }. Needs compose:read. */
      getSelection: (composerId: string) =>
        callApi('composer.getSelection', [composerId]) as Promise<{ html: string; text: string; empty: boolean }>,
      /**
       * Replace the selection, or insert at the caret when nothing is
       * selected; `{ below: true }` adds after the selection instead. One
       * Ctrl+Z undoes it. Needs compose:write.
       */
      replaceSelection: (composerId: string, content: { text: string } | { html: string }, options?: { below?: boolean }) =>
        callApi('composer.replaceSelection', [composerId, content, options]) as Promise<boolean>,
      /** Replace own text, optionally only at expectedRevision; signature and quote stay. Needs compose:write. */
      replaceBody: (composerId: string, content: { text: string } | { html: string }, options?: { expectedRevision: string }) =>
        callApi('composer.replaceBody', [composerId, content, options]) as Promise<boolean>,
      /**
       * Replace the subject with plain text (Bulwark 1.21 and later). Line
       * breaks and other control characters become spaces; at most 998
       * characters. One Ctrl+Z undoes it, and the draft saves as after
       * typing. Needs compose:write.
       */
      setSubject: (composerId: string, subject: string) =>
        callApi('composer.setSubject', [composerId, subject]) as Promise<boolean>,
      /**
       * Files on a file service the message links to (Bulwark 1.26 and
       * later). They go into one block at the end of the message, above a
       * quoted original, a row each with a Download button; more calls add to
       * it. `service` gives the block its bar with the service's logo and
       * colours. In a plain-text message they are lines of text. Needs
       * compose:write.
       */
      addFileLinks: (composerId: string, links: FileLink[], service?: FileService) =>
        callApi('composer.addFileLinks', [composerId, links, service]) as Promise<boolean>,
      /** Attach a blob from jmap.uploadBlob. Needs email:blob-write. */
      attach: (composerId: string, file: { blobId: string; name: string; type?: string; size: number }) =>
        callApi('composer.attach', [composerId, file]) as Promise<boolean>,
      /**
       * Register a text checker (needs compose:check), from activate(). In
       * every composer where the user (or the admin) turned proofreading on,
       * the host calls `check` with the user's own text in paragraphs while
       * they type, and draws what it returns as underlines. Never for a
       * message that will be signed or encrypted. `onAction` hears Ignore,
       * Add to dictionary and Turn off rule. Mode 'on-demand' gets no text
       * while typing: use getCheckText and setAnnotations from a user action.
       */
      registerChecker: async (def: CheckerDefinition): Promise<CheckerHandle> => {
        if (mode !== 'background') throw new Error('composer.registerChecker: register checkers from activate(), not from a slot');
        if (!def || typeof def !== 'object') throw new Error('composer.registerChecker: needs an object');
        const { check, onAction, ...data } = def;
        if (data.mode !== 'on-demand' && typeof check !== 'function') throw new Error('composer.registerChecker: check must be a function');
        if (check !== undefined && typeof check !== 'function') throw new Error('composer.registerChecker: check must be a function');
        if (onAction !== undefined && typeof onAction !== 'function') throw new Error('composer.registerChecker: onAction must be a function');
        const id = String(data.id);
        const checkKey = `checker:${id}`;
        const actionKey = `checker-action:${id}`;
        // In place before the host knows the checker, so its first request finds them.
        if (check) hookHandlers[checkKey] = check as (...args: unknown[]) => unknown; else delete hookHandlers[checkKey];
        if (onAction) hookHandlers[actionKey] = onAction as (...args: unknown[]) => unknown; else delete hookHandlers[actionKey];
        try {
          await callApi('composer.registerChecker', [data]);
        } catch (err) {
          delete hookHandlers[checkKey];
          delete hookHandlers[actionKey];
          throw err;
        }
        return {
          id,
          update: (patch) => callApi('composer.updateChecker', [id, patch]) as Promise<true>,
          recheck: () => callApi('composer.recheck', [id]) as Promise<true>,
          dispose: async () => {
            delete hookHandlers[checkKey];
            delete hookHandlers[actionKey];
            await callApi('composer.unregisterChecker', [id]);
          },
        };
      },
      /** The whole text of a composer the plugin was handed, request-shaped, for an on-demand check. Needs compose:check, or compose:read for an on-demand checker. */
      getCheckText: (composerId: string, checkerId: string) =>
        callApi('composer.getCheckText', [composerId, checkerId]) as Promise<CheckRequest>,
      /** Results for a request from getCheckText; resolves to how many were kept. Needs compose:check, or compose:read for an on-demand checker. */
      setAnnotations: (composerId: string, checkerId: string, revision: string, annotations: CheckAnnotation[]) =>
        callApi('composer.setAnnotations', [composerId, checkerId, revision, annotations]) as Promise<number>,
    },
    toast: {
      /** Stay visible until dismissed or this frame closes; returns a frame-owned handle. */
      progress: (m: string) => callApi('toast.progress', [m]) as Promise<string>,
      /** Dismiss this frame's progress handle, even after the burst limit. */
      dismiss: (id: string) => callApi('toast.dismiss', [id]) as Promise<void>,
      success: (m: string) => { void callApi('toast.success', [m]); },
      error: (m: string) => { void callApi('toast.error', [m]); },
      info: (m: string) => { void callApi('toast.info', [m]); },
      warning: (m: string) => { void callApi('toast.warning', [m]); },
    },
    ui: {
      /** Opens a host-rendered confirm dialog. Resolves to true on confirm, false otherwise.
       *  No timeout - it waits for the user's choice.
       *  `items` lists lines under the message (recipients, files), `detail` adds a
       *  smaller paragraph, `link` ({ label?, url }, http or https) a link that opens
       *  like ui.openExternalUrl while the dialog stays. With `checkbox`
       *  ({ label, checked? }) it resolves to { confirmed, checked } instead. */
      confirm: ((opts: DialogOptions & { cancelLabel?: string; danger?: boolean }) =>
        callApi('ui.confirm', [opts], 0)) as {
          (opts: DialogOptions & { cancelLabel?: string; danger?: boolean; checkbox: DialogCheckbox }): Promise<{ confirmed: boolean; checked: boolean }>;
          (opts: DialogOptions & { cancelLabel?: string; danger?: boolean }): Promise<boolean>;
        },
      /** Opens a host-rendered alert (one button). Resolves once dismissed. No timeout.
       *  Takes items, detail, link and checkbox as confirm does; with a checkbox it
       *  resolves to { checked }. */
      alert: ((opts: DialogOptions) => callApi('ui.alert', [opts], 0)) as {
        (opts: DialogOptions & { checkbox: DialogCheckbox }): Promise<{ checked: boolean }>;
        (opts: DialogOptions): Promise<void>;
      },
      /** Opens a host-rendered prompt collecting one or more (optionally masked)
       *  fields. Resolves to a name→value map on submit, or null if cancelled.
       *  No timeout. `validate(values)` runs on submit before the dialog closes:
       *  return (or resolve to) null when the values are fine, else a message the
       *  dialog shows under the fields, or { [fieldName]: message }; the dialog
       *  stays open for another try (a wrong passphrase). */
      prompt: (opts: {
        title?: string;
        message?: string;
        confirmLabel?: string;
        cancelLabel?: string;
        fields?: Array<{ name: string; label: string; type?: 'text' | 'password'; placeholder?: string; required?: boolean }>;
        validate?: (values: Record<string, string>) => string | Record<string, string> | null | undefined | Promise<string | Record<string, string> | null | undefined>;
      }) => {
        if (typeof opts?.validate !== 'function') {
          return callApi('ui.prompt', [opts], 0) as Promise<Record<string, string> | null>;
        }
        // The host runs the validator here, in this frame, as a handler of its own.
        const handlerName = `__prompt-validate:${uid()}`;
        const validate = opts.validate;
        hookHandlers[handlerName] = (values: unknown) => validate((values ?? {}) as Record<string, string>);
        return (callApi('ui.prompt', [{ ...opts, validate: handlerName }], 0) as Promise<Record<string, string> | null>)
          .finally(() => { delete hookHandlers[handlerName]; });
      },
      /** Opens one of this plugin's OWN slots (see the 'plugin-dialog'
       *  SlotName) inside a real, app-root, full-size dialog - unlike every
       *  other slot, which renders wherever it's placed in the page and is
       *  constrained by that spot's own layout. Use this for anything that
       *  needs to be a large, genuinely clickable custom UI (a file browser,
       *  a multi-step form, etc.) rather than a toolbar/row-sized control.
       *  Resolves to whatever value the slot component passes to its
       *  `onResult` prop, or null if the user closes the dialog without
       *  calling it. No timeout - it waits for the user.
       *
       *  `anchor: 'trigger'` draws it as a popover next to what the user
       *  activated last - an action button (message row, reader), the
       *  place a menu was opened at for a menu entry, the flag whose toggle
       *  a hook intercepted - when that was at most 2 s ago and no other
       *  key was pressed since; else centred as without it. Meant for a
       *  small menu of choices. The popover has a one-line header naming
       *  the plugin, takes `width` as the dialog does and the content's
       *  height, and closes on Escape or a click outside (null). Hosts
       *  without it ignore the option.
       *
       *  `anchor: 'frame'` draws the popover beside the frame that called
       *  openDialog instead - at its end side (right in LTR, left in RTL),
       *  its bottom lined up with the frame's bottom, inside the window. No
       *  click needed, so it stands at the same place when opened by
       *  keyboard or again after another dialog. Meant for a slot's own
       *  flyout (a `navigation-rail-bottom` button); from the background
       *  frame, which has no place, the dialog is centred. Any other value
       *  is ignored (centred).
       *
       *  `anchor: { left, top, right, bottom }` names a spot inside the
       *  calling frame, in its own CSS pixels, as a plain object (copy a
       *  tile's getBoundingClientRect() into one: a DOMRect's sides are
       *  getters and do not survive the message): the popover stands below
       *  it (above when only that fits), over the page, the frame keeping
       *  its size. Meant for a menu of a tile in a top banner. Clamped to
       *  the frame; from the background frame, or without four numbers,
       *  centred. Like `trigger` and `frame`, the place is measured when
       *  the dialog opens; the popover does not follow the frame after.
       *
       *  `fill: true` gives the dialog (or the popover) a fixed height, as
       *  tall as the window lets it be up to 640 px, and the plugin's root
       *  fills it, for a chat whose input stays at the bottom. */
      openDialog: (opts: { title?: string; slot: string; extraProps?: Record<string, unknown>; width?: number; anchor?: 'trigger' | 'frame' | { left: number; top: number; right: number; bottom: number }; fill?: boolean }) =>
        callApi('ui.openDialog', [opts], 0) as Promise<unknown>,
      /** Shows one of this plugin's OWN slots ('plugin-notice' unless `slot`
       *  names another) as a notice in the toasts' stack at the bottom end
       *  corner: no backdrop, never takes the focus, the page stays usable.
       *  Don't focus a field in it by script: in its first 2 s the host
       *  gives the focus back to where the user had it.
       *  The host draws a line with the plugin's name and a close button
       *  over it; `title` is read out, not shown. `height` fixes the frame's
       *  height in px (40-400) and the plugin's root fills it; without it the
       *  frame takes its content's height, up to 400 px. On a short screen
       *  the host gives each notice less, so all notices up fit, and what
       *  doesn't fit scrolls. The frame gets
       *  `extraProps` and `noticeId`, and may open a dialog (openDialog),
       *  which stands above it. At most 3 per plugin: a fourth closes the
       *  oldest. It stays until closeNotice, the user's close button, or the
       *  frame that showed it going (show it from the background to keep it
       *  while the plugin runs). Resolves to the notice's id. Needs
       *  `ui:notices`. */
      showNotice: (opts: { slot?: string; extraProps?: Record<string, unknown>; title?: string; height?: number }) =>
        callApi('ui.showNotice', [opts]) as Promise<string>,
      /** Closes one of this plugin's notices, from any of its frames; one
       *  already closed is ignored. Needs `ui:notices`. */
      closeNotice: (id: string) => callApi('ui.closeNotice', [id]) as Promise<void>,
      /** Re-runs the onRenderEmailBody hook for the open message (e.g. after a
       *  crypto plugin unlocks a key) so its body re-renders without a reload. */
      rerenderEmail: () => callApi('ui.rerenderEmail', []) as Promise<void>,
      rerenderFetchedEmails: () => callApi('ui.rerenderFetchedEmails', []) as Promise<void>,
      /** Opens an http/https URL in a new tab via host `window.open`. */
      openExternalUrl: (url: string, target?: string) =>
        callApi('ui.openExternalUrl', [url, target]) as Promise<void>,
      /**
       * Print a page the plugin made, such as a document drawn from data:
       * HTML with <style>, sanitised like a message body, no scripts, images
       * as data: URLs only. Opens the browser's print dialog (where the user
       * can also save a PDF); 3 times a minute.
       *
       * Bulwark 1.21 and later: `{ title?, pdf }` with a PDF's bytes in place
       * of `html` prints that PDF: it opens in the app's file preview, which
       * brings up the print dialog. Same limits as for openFile.
       */
      print: (page: { title?: string; html: string } | { title?: string; pdf: ArrayBuffer | ArrayBufferView | Blob }) =>
        callApi('ui.print', [page], 0) as Promise<boolean>,
      /**
       * Show a file the plugin made in Bulwark's own file preview, the one
       * attachments and Files use, with its Download and Print (Bulwark 1.21
       * and later). Only PDF and PNG, JPEG, GIF or WebP images, checked by
       * their bytes; at most 25 MiB; 5 a minute. The file stays in memory
       * and is gone when the user closes the preview. Resolves to true once
       * it shows.
       */
      openFile: (file: { content: ArrayBuffer | ArrayBufferView | Blob; filename: string; contentType: string }) =>
        callApi('ui.openFile', [file]) as Promise<boolean>,
      /** Downloads a file generated by the plugin. Not a user's file or attachment. */
      /** `content` is text, or the file's bytes (ArrayBuffer / Uint8Array). */
      downloadFile: (opts: { content: string | ArrayBuffer | Uint8Array; filename: string; contentType?: string }) =>
        callApi('ui.downloadFile', [opts]) as Promise<void>,
      /**
       * Buttons or menu entries on an action surface (see the slot catalogue:
       * message rows, the selection toolbar, attachment menus, the command
       * palette, ...). Replaces what this plugin set there before; [] removes
       * them. Clicks arrive in the `onAction({ surface, actionId, context })` hook.
       */
      setActions: (surface: string, actions: Array<{
        id: string; label: string; icon?: string; order?: number; mailboxRoles?: string[]; mimeTypes?: string[]; danger?: boolean;
        accounts?: Array<'personal' | 'group' | 'shared'>; hasKeyword?: string; notKeyword?: string;
      }>) =>
        callApi('ui.setActions', [surface, actions]) as Promise<void>,
      /**
       * What one composer shows for one of your actions on a composer surface
       * (composer-options-menu, composer-toolbar-actions, ...): `checked`,
       * `pressed`, `label`, `description`, `disabled`, on top of what
       * setActions declared, so Sign and Encrypt can be per draft. Pass
       * `{ composerId }` alone to go back to the declared state. Dropped when
       * the composer closes.
       */
      setActionState: (surface: string, actionId: string, state: { composerId: string; checked?: boolean; pressed?: boolean; label?: string; description?: string; disabled?: boolean }) =>
        callApi('ui.setActionState', [surface, actionId, state]) as Promise<void>,
      /**
       * Keyword filters for the message list, drawn as chips in the list
       * header of the folders they apply to. A chip the user turns on adds
       * its condition to the folder's query; replaces this plugin's earlier
       * filters, [] removes them. Needs ui:message-list.
       */
      setListFilters: (filters: Array<{
        id: string; label: string; icon?: string; hasKeyword?: string; notKeyword?: string;
        accounts?: Array<'personal' | 'group' | 'shared'>; mailboxRoles?: string[]; order?: number;
      }>) => callApi('ui.setListFilters', [filters]) as Promise<void>,
      /**
       * Ask every visible message row for its onEmailListItemRender badges
       * again, e.g. after a task was created elsewhere. At most once a second:
       * calls within the second come together into one refresh after it.
       */
      refreshRowBadges: () => callApi('ui.refreshRowBadges', []) as Promise<void>,
      /**
       * Which of the slots in exports.slots this plugin offers now, e.g. by a
       * setting: the host takes the others down and puts them back without
       * a reload, and keeps the choice for the next page load. Call it at
       * start and in onSettingsChange. null offers every declared slot.
       */
      setOfferedSlots: (slots: string[] | null) => callApi('ui.setOfferedSlots', [slots]) as Promise<void>,
      /**
       * Badges on message-list rows whose message has a keyword, declared
       * once and drawn by the host without asking the plugin per row (as
       * onEmailListItemRender does). Replaces this plugin's earlier ones; []
       * removes them. Kept for the next page load. Needs ui:message-list.
       */
      setKeywordBadges: (badges: Array<{ keyword: string; label?: string; icon?: string; tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger'; title?: string }>) =>
        callApi('ui.setKeywordBadges', [badges]) as Promise<void>,
      /**
       * This plugin's notices for one message in the reader, replacing what
       * it showed there (also what onReaderNotices answered), e.g.
       * "Translating…" and then the result. [] removes them. Needs
       * ui:email-banner. See ReaderNotice for the fields.
       */
      setReaderNotices: (email: { id: string; accountId?: string } | string, notices: Array<{
        id: string; tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger'; icon?: string; title?: string; text?: string;
        actions?: Array<{ id: string; label: string; icon?: string; primary?: boolean }>; dismissible?: boolean; busy?: boolean;
      }>) => callApi('ui.setReaderNotices', [email, notices]) as Promise<void>,
      /** Short labels and dots on calendar days. Replaces this plugin's earlier labels. */
      setDayLabels: (labels: Array<{ date: string; text?: string; title?: string; dot?: boolean }>) =>
        callApi('ui.setDayLabels', [labels]) as Promise<void>,
      /**
       * A print style the user can pick under Settings > Appearance >
       * Printing: CSS for printed messages, contacts and calendars, and a
       * letterhead (plain text above and below a printed message). The CSS
       * is scoped to the printout; url(), @import and other at-rules except
       * @media, @supports and @page { margin } are removed, and the
       * warnings say what. Same id again replaces it; at most 5 per plugin.
       */
      registerPrintTheme: (theme: { id: string; label: string; css?: string; header?: string; footer?: string }) =>
        callApi('ui.registerPrintTheme', [theme]) as Promise<{ warnings: string[] }>,
      /** Removes one of this plugin's print styles; printouts that used it go back to Standard. */
      unregisterPrintTheme: (id: string) => callApi('ui.unregisterPrintTheme', [id]) as Promise<void>,
      /**
       * Full pages with a button in the navigation bar; the `app-page` slot
       * renders them. `badge` puts a count on a page's entry, drawn like the
       * mail's unread count (0 or none: no mark). Declaring the pages again
       * replaces them, counts included.
       */
      setPages: (pages: Array<{ id: string; title: string; icon?: string; badge?: number }>) =>
        callApi('ui.setPages', [pages]) as Promise<void>,
      /**
       * Changes the count on one of this plugin's pages (set with setPages)
       * without declaring the pages again. null or 0 removes it.
       */
      setPageBadge: (pageId: string, badge: number | null) =>
        callApi('ui.setPageBadge', [pageId, badge]) as Promise<void>,
      /**
       * Moves this tab to one of this plugin's own pages (set with setPages),
       * e.g. from a dialog's link to the record its page shows. `path` is
       * what the `app-page` slot gets as `path` (segments joined by "/").
       * Resolves to false when the app could not take it, so the plugin can
       * open the page in a new tab with openExternalUrl instead.
       */
      openPage: (pageId: string, path?: string) =>
        callApi('ui.openPage', [pageId, path]) as Promise<boolean>,
      /**
       * Closes this plugin's own page tab (set with setPages) in the Tabs
       * layout. Does nothing and resolves when the page is not open or the
       * Tabs layout is not active. Rejects for any page this plugin did not
       * register. Needs `ui:app-page`.
       */
      closePage: (pageId: string) =>
        callApi('ui.closePage', [pageId]) as Promise<void>,
      /**
       * Moves this tab to a view of the calendar: 'month', 'week', 'day',
       * 'agenda' (needs ui:calendar-action or calendar:read) or 'tasks', the
       * task view (needs ui:tasks or tasks:read), which a plugin offering the
       * calendar-task-view slot draws. Resolves to false when the app could
       * not take it (not ready yet, or the user has tasks turned off). At
       * most 10 a minute.
       */
      openCalendar: (options: { view: 'month' | 'week' | 'day' | 'agenda' | 'tasks' }) =>
        callApi('ui.openCalendar', [options]) as Promise<boolean>,
      /**
       * Opens one of the user's tasks (an id from tasks.list) in Bulwark's
       * task editor, as a click on it in the calendar's task list does: for
       * a plugin drawing the task view (calendar-task-view). Where the
       * calendar is not on screen, or has not loaded the task, the tab moves
       * to the task view and the task opens there (webmails that say
       * `openTaskAnywhere` in api.host.features; older ones resolve to false
       * then). Resolves to false when the task view can't be opened or does
       * not have the task. Needs ui:tasks or tasks:read; at most 20 a minute.
       */
      openTask: (taskId: string) => callApi('ui.openTask', [taskId]) as Promise<boolean>,
      /**
       * Opens a message in the reader of this tab, as a click on it in the
       * list does: in place on the mail page, in an email tab in the Pro
       * shell, else the tab loads the message's link (at most 5 times a
       * minute). `accountId` names the JMAP account holding it (a shared or
       * group account); the signed-in account's own when missing. Rejects
       * when no account of the user reads it, the account has no such
       * message, or the mail page could not open it. Needs `email:read`.
       */
      openEmail: (email: { id: string; accountId?: string }) =>
        callApi('ui.openEmail', [email]) as Promise<void>,
      /**
       * Opens one of the user's calendar events (an id from calendar.getEvents),
       * as a click on it in the calendar does: in place when the calendar is
       * on screen, else the tab moves to the event. `accountId` names the
       * JMAP account holding it (a shared calendar). Resolves to false when
       * the app could not take it yet. Needs calendar:read; at most 10 a minute.
       */
      openEvent: (event: string | { id: string; accountId?: string }) =>
        callApi('ui.openEvent', [event]) as Promise<boolean>,
      /**
       * Puts text on the clipboard and shows the app's "Copied" toast, for
       * a Copy button: only right after the user clicked or pressed a key
       * (rejects otherwise). Resolves to false when the browser refused (the
       * toast says so). At most 100,000 characters, 20 a minute.
       */
      copyText: (text: string) => callApi('ui.copyText', [text]) as Promise<boolean>,
      /**
       * The header of this plugin's sidebar section (the host draws it like
       * Folders and Tags), e.g. a translated "Upcoming birthdays". null goes
       * back to the plugin's name. At most 40 characters.
       */
      setSectionTitle: (title: string | null) => callApi('ui.setSectionTitle', [title]) as Promise<void>,
      /**
       * This plugin's sidebar section as data, drawn by the host with the
       * mail sidebar's own header and rows (no frame): up to 50 rows, up to
       * 3 header icon buttons, an `empty` line. Clicks arrive in onAction
       * with surface 'sidebar-rows', the row's or button's id and
       * `context.place` ('row' | 'header'). Kept for the next page load and
       * drawn at once then. null removes it. Needs ui:sidebar-widget.
       */
      setSidebarSection: (section: {
        title?: string; empty?: string; order?: number;
        rows: Array<{ id: string; label: string; icon?: string; detail?: string; badge?: number; tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger'; title?: string }>;
        actions?: Array<{ id: string; label: string; icon: string }>;
      } | null) => callApi('ui.setSidebarSection', [section]) as Promise<void>,
      /**
       * The button and header of this plugin's `side-panel` slot, the panel
       * beside the mail: a title (at most 40 characters, e.g. a translated
       * "Upcoming for me") and a host icon by name (as for setPages). null
       * goes back to the plugin's name and a puzzle piece. `rail: false`
       * draws no button in the rail: the plugin opens the panel itself
       * with openPanel / togglePanel('side-panel'), e.g. from a top bar
       * action.
       */
      setSidePanel: (look: { title?: string; icon?: string; rail?: boolean } | null) => callApi('ui.setSidePanel', [look]) as Promise<void>,
      /**
       * Open, close or toggle the panel this plugin's slot sits in:
       * 'composer-sidebar', 'composer-sidebar-right' (pass the composerId
       * from the click context or the slot's props), 'email-detail-sidebar'
       * or 'side-panel' (this plugin's panel beside the mail and its pages). Resolve to
       * whether the panel is open afterwards, or null when no such panel is
       * on screen (no composer or message open, or a phone), so the
       * plugin can fall back to a dialog. A panel opened this way gets a new
       * `focusRequest` prop, so the slot can focus its input.
       */
      openPanel: (slot: string, opts?: { composerId?: string }) => callApi('ui.setPanel', [slot, 'open', opts]) as Promise<boolean | null>,
      closePanel: (slot: string, opts?: { composerId?: string }) => callApi('ui.setPanel', [slot, 'close', opts]) as Promise<boolean | null>,
      togglePanel: (slot: string, opts?: { composerId?: string }) => callApi('ui.setPanel', [slot, 'toggle', opts]) as Promise<boolean | null>,
    },
    // Requests with an account or key the manifest declares under
    // `credentials`; the server adds the secret (permission http:proxy).
    proxy: {
      fetch: proxyFetch,
      /** Show the host's dialog to connect a user credential. */
      connect: (credentialId: string, opts?: { mode?: 'password' | 'signin'; server?: string; username?: string }) =>
        callApi('proxy.connect', [credentialId, opts ?? {}], 0) as Promise<{ connected: boolean; origin?: string }>,
      /**
       * Which credentials are ready: accounts the user connected (scope
       * 'user', with server and user name) and the admin's (scope 'admin',
       * connected = set up). No secrets.
       */
      accounts: () => callApi('proxy.accounts', []) as Promise<Array<{ credentialId: string; scope: 'user' | 'admin'; origin?: string; username?: string; connected: boolean }>>,
      disconnect: (credentialId: string) => callApi('proxy.disconnect', [credentialId]) as Promise<boolean>,
    },
    // Reading mail (permission: email:read) and keyword mutations
    // (permission: email:write). Keywords follow JMAP syntax, e.g.
    // '$category-promotions' or '$label:<tagId>'.
    email: {
      /**
       * One message with its plain text, headers and source, or null when
       * there is none with that id. Any message of the account, not only the
       * open one. Ids repeat across accounts: pass the view's `accountId` to
       * name the message of that account.
       */
      get: (emailId: string, accountId?: string) =>
        callApi('email.get', [emailId, accountId]) as Promise<EmailReadView | null>,
      /**
       * Move messages (at most 100) into a folder of their account, like the
       * user would; the move hooks run. 20 moves a minute. Needs email:write.
       * Ids repeat across accounts: for messages of a shared or team
       * account, pass its `accountId` (or entries `{ id, accountId }`, one
       * account per call) and one of its folders. Without one, the user's
       * own messages, and only while a folder of their own is open.
       */
      move: (emailIds: Array<string | { id: string; accountId?: string }>, mailboxId: string, accountId?: string) =>
        callApi('email.move', [emailIds, mailboxId, accountId]) as Promise<void>,
      /** Move messages into the Archive folder of their account (see move). Needs email:write. */
      archive: (emailIds: Array<string | { id: string; accountId?: string }>, accountId?: string) =>
        callApi('email.archive', [emailIds, accountId]) as Promise<void>,
      /**
       * A page of a folder (or of all mail without mailboxId), in the user's
       * list order: summaries without the body. limit 1-100 (default 50).
       */
      list: (options?: { mailboxId?: string; limit?: number; position?: number }) =>
        callApi('email.list', [options]) as Promise<EmailSummary[]>,
      /**
       * Messages matching a search, newest first, as summaries without the
       * body: `text` (sender, recipients, subject and body, whole words),
       * `from`, `to`, `subject`, `after`/`before` (dates), `hasAttachment`,
       * in one folder with `mailboxId`. At least one condition; limit 1-50
       * (default 20); `position` skips that many results (paging).
       */
      search: (query: { text?: string; from?: string; to?: string; subject?: string; after?: string; before?: string; hasAttachment?: boolean; mailboxId?: string; limit?: number; position?: number }) =>
        callApi('email.search', [query]) as Promise<EmailSummary[]>,
      /**
       * The bytes of one attachment of a message (email:blob-read, at most
       * 25 MB). `blobId` must be one of that message's attachments, e.g.
       * from an `attachment-actions` slot or onAttachmentDownload.
       */
      getAttachment: (emailId: string, blobId: string, accountId?: string) =>
        callApi('email.getAttachment', [emailId, blobId, accountId], NETWORK_API_TIMEOUT_MS) as Promise<{
          name: string; type: string; size: number; data: ArrayBuffer;
        }>,
      /** The full RFC 5322 source of a message, to save as .eml (email:blob-read, at most 25 MB). */
      getRaw: (emailId: string, accountId?: string) =>
        callApi('email.getRaw', [emailId, accountId], NETWORK_API_TIMEOUT_MS) as Promise<ArrayBuffer>,
      /**
       * Header fields of a message without its body (email:read), e.g.
       * getHeaders(id, ['List-Unsubscribe']) for a rule on new mail. Up to 20
       * names; the answer maps each name asked to its values, as text, and
       * leaves out fields the message lacks.
       */
      getHeaders: (emailId: string, names: string[], accountId?: string) =>
        callApi('email.getHeaders', accountId === undefined ? [emailId, names] : [emailId, names, accountId]) as Promise<Record<string, string[]>>,
      setKeyword: (emailId: string, keyword: string, accountId?: string) =>
        callApi('email.setKeyword', [emailId, keyword, accountId]) as Promise<void>,
      removeKeyword: (emailId: string, keyword: string, accountId?: string) =>
        callApi('email.removeKeyword', [emailId, keyword, accountId]) as Promise<void>,
      /**
       * Set (true) and clear (false) up to 20 keywords of a message in one
       * change, e.g. `{ '$assigned:b': true, '$assigned:c': false }`. A
       * message in the open list shows the change at once. Resolves to false
       * when another plugin's onBeforeEmailKeywordChange stopped it.
       */
      updateKeywords: (emailId: string, changes: Record<string, boolean>, accountId?: string) =>
        callApi('email.updateKeywords', [emailId, changes, accountId]) as Promise<boolean>,
      /**
       * Forward a message with its attachments to 1-10 addresses, without
       * the composer (email:forward). The first forward to an address asks
       * the user; resolves to { sent: false, reason: 'declined' } when they
       * say no and 'stopped' when a send check stopped it. 10 a minute.
       * Waits as long as the user takes to answer.
       */
      forward: (emailId: string, input: EmailForwardInput) =>
        callApi('email.forward', [emailId, input], 0) as Promise<EmailForwardResult>,
    },
    // A small JSON value (at most 4 KB) the plugin keeps in a mail account's
    // Inbox, shared with everyone who can open that account (Stalwart 1.0
    // metadata; it counts against the mailbox's metadata room). get needs
    // email:read, set email:write; 30 reads and 20 changes a minute.
    accountData: {
      /** `supported` is false on servers without metadata; `value` is then null. */
      get: (accountId?: string) =>
        callApi('accountData.get', [accountId], NETWORK_API_TIMEOUT_MS) as Promise<{ supported: boolean; value: unknown }>,
      /** Replace the value; null removes it. Throws where `get` says unsupported. */
      set: (accountId: string | undefined, value: unknown) =>
        callApi('accountData.set', [accountId, value], NETWORK_API_TIMEOUT_MS) as Promise<void>,
    },
    // The composer (permission: compose:open). Opens it filled in; the user
    // reviews the message and decides whether to send it.
    compose: {
      /**
       * Open the composer with these fields. On the mail page it opens in
       * place; anywhere else the app first goes to the mail page (the
       * plugin is reloaded with it). Resolves to 'opened' or 'navigating'.
       * At most 5 times a minute.
       */
      open: (message: ComposeInput) => callApi('compose.open', [message]) as Promise<'opened' | 'navigating'>,
      /**
       * Reply to the message open in the reader (`all` for reply to all),
       * starting the reply with `text`. Only the open message; resolves to
       * true when the composer opened. Shares compose.open's 5 a minute.
       */
      reply: (emailId: string, reply?: { text?: string; all?: boolean }) =>
        callApi('compose.reply', [emailId, reply]) as Promise<boolean>,
    },
    // Drafts (permission: email:write).
    drafts: {
      /**
       * Save a draft in the Drafts folder, from the user's default sender
       * address, without opening the composer. Attachments are blobs the
       * plugin uploaded with api.jmap.uploadBlob. Resolves to the draft's
       * email id. At most 10 a minute.
       */
      create: (draft: DraftInput) => callApi('drafts.create', [draft]) as Promise<string>,
    },
    // Folders (permission: email:read).
    mailboxes: {
      /** Every folder with its role, parent and message counts. */
      list: () => callApi('mailboxes.list', []) as Promise<MailboxView[]>,
    },
    // Native sidebar tag definitions. Definition reads/writes use the existing
    // settings permissions; server discovery and message counts use email:read.
    // add() never overwrites a tag that is there. update() and remove() reach
    // only the tags this plugin added, never the user's own or another
    // plugin's. reorder() requires a complete permutation of existing ids.
    keywords: {
      list: () => callApi('keywords.list', []) as Promise<PluginKeywordDefinition[]>,
      add: (definitions: PluginKeywordDefinitionInput[]) =>
        callApi('keywords.add', [definitions]) as Promise<{
          added: PluginKeywordDefinition[];
          skipped: string[];
        }>,
      /** Change the label, color or visibility of tags this plugin added; the id stays. */
      update: (definitions: PluginKeywordPatch[]) =>
        callApi('keywords.update', [definitions]) as Promise<{
          updated: PluginKeywordDefinition[];
          skipped: string[];
        }>,
      /** Delete tags this plugin added. Messages keep their keywords. */
      remove: (ids: string[]) =>
        callApi('keywords.remove', [ids]) as Promise<{
          removed: string[];
          skipped: string[];
        }>,
      reorder: (ids: string[], options?: { caseSensitive?: boolean }) =>
        callApi('keywords.reorder', [ids, options]) as Promise<PluginKeywordDefinition[]>,
      discover: (options?: { limit?: number }) =>
        callApi('keywords.discover', [options]) as Promise<{
          keywords: Record<string, number>;
          scanned: number;
          total: number;
          complete: boolean;
        }>,
      getCounts: (ids?: string[]) =>
        callApi('keywords.getCounts', [ids]) as Promise<Record<string, PluginKeywordCounts>>,
      refreshCounts: () =>
        callApi('keywords.refreshCounts', []) as Promise<Record<string, PluginKeywordCounts>>,
    },
    // Message-list category tabs (permission: ui:message-list-tabs; categorize
    // additionally needs email:write). The host renders the strip natively and
    // ANDs the active tab's JMAP search filter (`query`) or keyword into the
    // mailbox Email/query - see MessageListTabsConfig in plugin-types. Tabs
    // are cleared automatically when the plugin unloads.
    tabs: {
      /** Register (or replace) this plugin's tab set. */
      set: (config: unknown) => callApi('tabs.set', [config]) as Promise<void>,
      /** Remove this plugin's tabs from the strip. */
      clear: () => callApi('tabs.clear', []) as Promise<void>,
      /** Current merged tabs, active tab id and unread counts. */
      getState: () => callApi('tabs.getState', []) as Promise<{
        tabs: unknown[]; activeTabId: string | null; tabCounts: Record<string, number>;
      }>,
      /** Re-query per-tab unread counts for the current mailbox. */
      refreshCounts: () => callApi('tabs.refreshCounts', []) as Promise<Record<string, number>>,
      /**
       * Move messages to a tab (patches the category keywords via Email/set).
       * Fires onBeforeEmailCategorize (cancellable) and onEmailCategorize.
       * Resolves false when cancelled.
       */
      categorize: (emailIds: string[], tabId: string) =>
        callApi('tabs.categorize', [emailIds, tabId]) as Promise<boolean>,
    },
    // Message-list search (permission: email:read). Runs a JMAP Email
    // FilterCondition/FilterOperator the way a user's search runs: in the
    // scope picked in the search panel, shown as a chip, cleared with the
    // search. Same contract as a tab's `query`. The plugin gets no results
    // back; the list shows them.
    search: {
      run: (query: unknown, options?: { label?: string }) =>
        callApi('search.run', [query, options]) as Promise<void>,
      /**
       * End this plugin's own search; the folder's list shows again.
       * Resolves false, changing nothing, when the running search is not
       * this plugin's (none, one the user typed, another plugin's).
       */
      clear: () => callApi('search.clear', []) as Promise<boolean>,
      /**
       * Show messages the plugin found itself as the message list, under a
       * chip with the label, in place of any search: ids of the user's own
       * account, or { id, accountId } for a shared or team account's. At
       * most 200, in the order given; ones the server doesn't have are left
       * out. The user's own search, a filter or another folder replaces it,
       * and clear() ends it.
       */
      showMessages: (emails: Array<string | { id: string; accountId?: string }>, options?: { label?: string }) =>
        callApi('search.showMessages', [emails, options]) as Promise<void>,
    },
    // Calendar events (permissions: calendar:read / calendar:write). Writes
    // go through the calendar the way the user's own edits do, so other
    // plugins' hooks run and may stop them. Nothing here sends invitations,
    // updates or cancellations to participants.
    calendar: {
      /** The user's calendars. */
      listCalendars: () => callApi('calendar.listCalendars', []) as Promise<CalendarView[]>,
      /**
       * Events from `from` to `to` (at most 366 days; `2026-05-01`,
       * `2026-05-01T09:00` or `...Z`), recurring events expanded into their
       * occurrences, earliest first, at most 1000.
       */
      getEvents: (range: { from: string; to: string; calendarIds?: string[] }) =>
        callApi('calendar.getEvents', [range]) as Promise<CalendarEventView[]>,
      /** One event, or null when there is none with that id. */
      getEvent: (id: string) => callApi('calendar.getEvent', [id]) as Promise<CalendarEventView | null>,
      /** Resolves to the new event, or null when it was not created (a plugin stopped it or the server refused). */
      createEvent: (event: CalendarEventInput) =>
        callApi('calendar.createEvent', [event]) as Promise<CalendarEventView | null>,
      /** Change the given fields; times are worked out against the event's current ones. */
      updateEvent: (id: string, patch: Partial<CalendarEventInput>) =>
        callApi('calendar.updateEvent', [id, patch]) as Promise<void>,
      /** Delete an event, or one occurrence when given an occurrence's id. */
      deleteEvent: (id: string) => callApi('calendar.deleteEvent', [id]) as Promise<void>,
    },
    // Tasks (permissions: tasks:read / tasks:write), through the task list
    // the way the user's own edits go.
    tasks: {
      /** Open tasks, or every task with includeCompleted. At most 1000. */
      list: (options?: { includeCompleted?: boolean; calendarIds?: string[] }) => callApi('tasks.list', [options]) as Promise<TaskView[]>,
      /** One task, or null. */
      get: (id: string) => callApi('tasks.get', [id]) as Promise<TaskView | null>,
      /** Resolves to the new task, or null when another plugin stopped it. */
      create: (task: TaskInput) => callApi('tasks.create', [task]) as Promise<TaskView | null>,
      /**
       * Change the given fields. `alerts`, `links`, `relatedTo` and
       * `keywords` merge by id: an entry given is set, one given null is removed, the rest
       * stay as they are (each written by its own JMAP patch path); null
       * for the whole map clears it.
       */
      update: (id: string, patch: Partial<TaskInput>) => callApi('tasks.update', [id, patch]) as Promise<void>,
      /** Mark a task done or not done. */
      setComplete: (id: string, complete: boolean) => callApi('tasks.setComplete', [id, complete]) as Promise<void>,
      /**
       * Dismiss one of a task's alerts at `when` (UTC, `2026-05-01T07:30:00Z`;
       * now when left out), or undo that with null. Bulwark shows no reminder
       * for a dismissed alert. Refused while the task uses its calendar's
       * default alerts (TaskView.useDefaultAlerts).
       */
      acknowledgeAlert: (id: string, alertId: string, when?: string | null) =>
        callApi('tasks.acknowledgeAlert', when === undefined ? [id, alertId] : [id, alertId, when]) as Promise<void>,
      delete: (id: string) => callApi('tasks.delete', [id]) as Promise<void>,
    },
    // Message templates (permissions: templates:read / templates:write).
    // They live with the user's settings and sync across devices.
    templates: {
      list: () => callApi('templates.list', []) as Promise<TemplateView[]>,
      /** One template, or null. */
      get: (id: string) => callApi('templates.get', [id]) as Promise<TemplateView | null>,
      /** At most 500 templates in all. An HTML body is sanitised. */
      create: (template: TemplateInput) => callApi('templates.create', [template]) as Promise<TemplateView>,
      update: (id: string, patch: Partial<TemplateInput>) =>
        callApi('templates.update', [id, patch]) as Promise<TemplateView>,
      delete: (id: string) => callApi('templates.delete', [id]) as Promise<void>,
    },
    // Sender identities. Read them with api.user.getIdentities()
    // (identity:read); change one with identity:write.
    identities: {
      /**
       * Reload the identities from the mail server, after the plugin added
       * an address to the account, so the composer offers it right away.
       * Resolves to the same list as api.user.getIdentities(). Needs
       * identity:read; at most 10 calls a minute.
       */
      refresh: () => callApi('identities.refresh', [], NETWORK_API_TIMEOUT_MS),
      /**
       * Change the name, reply-to addresses or signatures of one identity.
       * The address can't be changed. An HTML signature is sanitised like
       * one typed into Settings. Resolves to the identity as changed, or null
       * when an onBeforeIdentityChange handler stopped it.
       */
      update: (id: string, patch: IdentityPatch) =>
        callApi('identities.update', [id, patch]) as Promise<IdentityView | null>,
    },
    // Out-of-office reply (permissions: vacation:read / vacation:write).
    vacation: {
      get: () => callApi('vacation.get', []) as Promise<VacationView>,
      /** Resolves to the reply as saved, or null when another plugin stopped the change. */
      set: (vacation: VacationInput) => callApi('vacation.set', [vacation]) as Promise<VacationView | null>,
    },
    // OAuth with a third party (permission: http:fetch). Put createState()'s
    // value in the authorize URL; the code comes back through the
    // onOAuthCallback hook, to this plugin only.
    oauth: {
      createState: () => callApi('oauth.createState', []) as Promise<string>,
      getRedirectUri: () => callApi('oauth.getRedirectUri', []) as Promise<string>,
    },
    // Sieve integration for delivery-time classification (permissions:
    // filters:read / filters:write). Plugins never write scripts directly -
    // they register an onSieveScriptGenerate transform hook and call
    // regenerate(), so user filter rules and plugin sections coexist in the
    // single active script.
    sieve: {
      isSupported: () => callApi('sieve.isSupported', []) as Promise<boolean>,
      getActiveScript: () => callApi('sieve.getActiveScript', []) as Promise<{ id: string; name: string; content: string } | null>,
      validateScript: (content: string) =>
        callApi('sieve.validateScript', [content]) as Promise<{ isValid: boolean; errors?: string[] }>,
      /** Rebuild + re-upload the active script, running onSieveScriptGenerate. */
      regenerate: () => callApi('sieve.regenerate', []) as Promise<void>,
    },
    /**
     * The admin's settings for this plugin (configSchema) that aren't secrets,
     * e.g. a server address. No permission needed; `type: "secret"` fields
     * are never included. Use credentials for secrets.
     */
    config: {
      get: () => callApi('plugin.getConfig', []) as Promise<Record<string, unknown>>,
      /**
       * Called with those settings (what get() returns) when the
       * administrator changes them: when the app next refreshes the
       * organisation policy (the user coming back to the tab, at most once a
       * minute, and every 15 minutes), at once when the plugin changed them
       * itself with admin.setConfig. Returns an unsubscribe function.
       */
      onChange: onConfigChange,
    },
    admin: {
      getConfig: (key: string) => callApi('admin.getConfig', [key]),
      getAllConfig: () => callApi('admin.getAllConfig', []),
      setConfig: (key: string, v: unknown) => callApi('admin.setConfig', [key, v]),
      deleteConfig: (key: string) => callApi('admin.deleteConfig', [key]),
      /** The same as api.config.onChange: the settings without secrets. */
      onConfigChange,
    },
    log: {
      debug: (...a: unknown[]) => console.debug(`[plugin:${manifest.id}]`, ...a),
      info:  (...a: unknown[]) => console.info(`[plugin:${manifest.id}]`, ...a),
      warn:  (...a: unknown[]) => console.warn(`[plugin:${manifest.id}]`, ...a),
      error: (...a: unknown[]) => console.error(`[plugin:${manifest.id}]`, ...a),
    },
    // Localization for plugins. The host pushes the active locale (init +
    // 'locale-change'); `t` resolves a key against the plugin's declared
    // `locales` map (manifest.locales) plus anything added at runtime,
    // trying `de-CH`, then `de`, then English, then the key itself, with
    // optional {placeholder} interpolation.
    i18n: {
      get locale(): string {
        return currentLocale();
      },
      getLocale: () => currentLocale(),
      get dateLocale(): string {
        return currentRegional.dateLocale;
      },
      get timeFormat(): '12h' | '24h' {
        return currentRegional.hour12 ? '12h' : '24h';
      },
      get hour12(): boolean {
        return currentRegional.hour12;
      },
      get timeZone(): string {
        return currentRegional.timeZone;
      },
      get firstDayOfWeek(): 0 | 1 | 6 {
        return currentRegional.firstDayOfWeek;
      },
      formatTime,
      formatDate,
      t(key: string, vars?: Record<string, string | number>): string {
        return interpolate(lookup(localeTables, currentLocale(), key) ?? key, vars);
      },
      /** Whether any table has `key`, for `has(k) ? t(k) : fallback`. */
      has: (key: string) => lookup(localeTables, currentLocale(), key) !== undefined,
      /** Add or override strings for one locale. */
      addTranslations(locale: string, strings: Record<string, string>): void {
        localeTables[locale] = { ...(localeTables[locale] ?? {}), ...strings };
      },
      /** Called with the new locale when the user switches language. Returns an unsubscribe function. */
      onLocaleChange: (listener: (locale: string) => void) => {
        localeListeners.add(listener);
        return () => { localeListeners.delete(listener); };
      },
    },
  };
}

// ─── Bundle evaluation ───────────────────────────────────────

/**
 * Resolve a bundler-emitted `require(name)` call inside the sandbox. Plugin
 * bundlers should be configured to externalise React; the runtime provides
 * those modules here. Anything else is refused - the sandbox has no Node-
 * compatible module resolution and we don't want plugins probing globals.
 *
 * The host injects the per-plugin API as `@plugin-host`, so plugin code can
 * `const api = require('@plugin-host')` in both background and slot modes.
 */
export function makePluginRequire(api: ReturnType<typeof buildPluginApi> | null, renderer: Renderer | null = null): (name: string) => unknown {
  const reactDom = renderer?.ReactDOM ?? backgroundReactDom;
  const known: Record<string, unknown> = {
    'react': React,
    'react-dom': reactDom,
    'react-dom/client': reactDom,
    'react/jsx-runtime': ReactJSXRuntime,
    'react/jsx-dev-runtime': ReactJSXRuntime,
  };
  if (api) known['@plugin-host'] = api;
  // The app's controls (lib/plugin-sandbox/ui-kit), so plugins draw the same
  // buttons, fields and lists as the app without bundling their own. In a
  // background frame, stand-ins with the same names.
  known['@plugin-host/ui'] = renderer?.kit ?? backgroundUiKit;
  return (name: string) => {
    if (Object.prototype.hasOwnProperty.call(known, name)) return known[name];
    throw new Error(`Plugin sandbox: module "${name}" is not available. Externalise it in your bundler or ship it bundled.`);
  };
}

// ─── Renderer (slot frames only) ─────────────────────────────

/**
 * React DOM and the UI kit. Only slot frames draw, so only they load these
 * (a separate chunk, ~350 kB to parse); a background frame gets React and
 * stand-ins. The host marks slot frames in their URL (?frame=slot) so the
 * load starts with the document, not after init.
 */
export interface Renderer {
  ReactDOM: typeof import('react-dom/client');
  kit: unknown;
  SlotPropsContext: React.Context<Record<string, unknown>>;
}

let rendererPromise: Promise<Renderer> | null = null;

export function loadRenderer(): Promise<Renderer> {
  rendererPromise ??= import('./slot-renderer')
    .then((m) => ({ ReactDOM: m.ReactDOM, kit: m.pluginUiKit, SlotPropsContext: m.SlotPropsContext }));
  return rendererPromise;
}

function evaluateBundle(code: string, api: ReturnType<typeof buildPluginApi> | null, renderer: Renderer | null = null): PluginExports {
  const mod: { exports: PluginExports } = { exports: {} };
  const requireShim = makePluginRequire(api, renderer);
  let fn: (...args: unknown[]) => void;
  try {
    fn = new Function(
      'module', 'exports', 'require', 'React', 'ReactDOM', 'JsxRuntime', 'console',
      code,
    ) as (...args: unknown[]) => void;
  } catch (err) {
    throw new Error(`Bundle parse error: ${(err as Error).message}`, { cause: err });
  }
  try {
    fn(mod, mod.exports, requireShim, React, renderer?.ReactDOM ?? backgroundReactDom, ReactJSXRuntime, console);
  } catch (err) {
    throw new Error(`Bundle evaluation threw: ${(err as Error).message}`, { cause: err });
  }
  const exports = (mod.exports?.default ?? mod.exports) as PluginExports;
  if (!exports || typeof exports !== 'object') {
    throw new Error('Bundle did not produce module.exports object');
  }
  return exports;
}

// ─── Init flow ───────────────────────────────────────────────

async function bootBackground(payload: BackgroundInit): Promise<void> {
  const api = buildPluginApi(payload.manifest);
  if (payload.tier !== 'privileged') closeFrameNetwork(payload.manifest.frameOrigins);
  const exports = evaluateBundle(payload.code, api);
  pluginExports = exports;

  // Register hooks (each value must be a function).
  const hookNames: string[] = [];
  const hooks = exports.hooks ?? {};
  for (const [name, handler] of Object.entries(hooks)) {
    if (typeof handler === 'function') {
      hookHandlers[name] = handler;
      hookNames.push(name);
    }
  }

  // Enumerate slot offers.
  const slotInfo: Array<{ name: SlotName; hasShouldShow: boolean; order: number; fill?: boolean; startFolded?: boolean; placeholderHeight?: number }> = [];
  const slots = exports.slots ?? {};
  for (const [name, def] of Object.entries(slots)) {
    if (def && typeof def.component === 'function') {
      slotInfo.push({
        name: name as SlotName,
        hasShouldShow: typeof def.shouldShow === 'function',
        order: typeof def.order === 'number' ? def.order : 100,
        // A panel that fills its panel instead of growing with its content.
        ...(def.fill === true && isFillableSlot(name) ? { fill: true } : {}),
        // A panel the user opens when they want it (a chat), not on every message.
        ...(def.startFolded === true && isFillableSlot(name) ? { startFolded: true } : {}),
        // The height the host keeps for the frame the first time it is drawn (the host clamps it).
        ...(typeof def.placeholderHeight === 'number' && Number.isFinite(def.placeholderHeight) && def.placeholderHeight > 0 ? { placeholderHeight: def.placeholderHeight } : {}),
      });
    }
  }

  // Shortcuts: register each handler as a 'shortcut:<id>' hook so the host's
  // global keydown dispatcher can invoke it.
  const shortcutInfo: Array<{ id: string; keys: string; label: string; category?: string }> = [];
  const shortcuts = exports.shortcuts ?? {};
  for (const [id, def] of Object.entries(shortcuts)) {
    if (!def || typeof def.handler !== 'function' || typeof def.keys !== 'string') continue;
    hookHandlers[`shortcut:${id}`] = def.handler as (...args: unknown[]) => unknown;
    hookNames.push(`shortcut:${id}`);
    shortcutInfo.push({
      id,
      keys: def.keys,
      label: typeof def.label === 'string' ? def.label : id,
      category: typeof def.category === 'string' ? def.category : undefined,
    });
  }

  // The handlers can be called from here on: the host registers them now,
  // so an event while activate() still runs (it may wait for the network)
  // isn't missed.
  sendToHost({ type: 'hooks-declared', hooks: hookNames });

  // Side effects.
  if (typeof exports.activate === 'function') {
    await Promise.resolve(exports.activate(api));
  }

  sendToHost({ type: 'init-done', hooks: hookNames, slots: slotInfo, shortcuts: shortcutInfo });
}

async function bootSlot(payload: SlotInit): Promise<void> {
  // Replay the host theme before first paint so the slot never flashes the UA
  // default serif font or a light-on-light/dark mismatch.
  applyHostTheme(payload.theme);

  const renderer = await loadRenderer();
  const { SlotPropsContext } = renderer;
  const api = buildPluginApi(payload.manifest);
  if (payload.tier !== 'privileged') closeFrameNetwork(payload.manifest.frameOrigins);
  const exports = evaluateBundle(payload.code, api, renderer);
  pluginExports = exports;

  const slotDef = exports.slots?.[payload.slot];
  if (!slotDef || typeof slotDef.component !== 'function') {
    throw new Error(`Plugin "${payload.pluginId}" does not export slots["${payload.slot}"].component`);
  }

  const rootEl = document.getElementById('plugin-sandbox-root');
  if (!rootEl) throw new Error('Sandbox root element missing');

  // Props the host pushed while the renderer was loading replace the init ones.
  let currentProps = decodeCallbacks(propsBeforeBoot ?? payload.extraProps) as Record<string, unknown>;
  propsBeforeBoot = null;
  const Component = slotDef.component;
  const inline = isInlineSlot(payload.slot);
  // Filling its panel: the document is as tall as the frame and the slot's
  // root takes all of it; the height is the panel's, so nothing is measured.
  const fill = payload.fill === true && isFillableSlot(payload.slot);
  // A page or a filled panel has room: the kit's empty and error states take 18rem there.
  document.documentElement.dataset.kitRoom = fill || payload.slot === 'app-page' ? 'page' : 'part';
  if (fill) {
    document.documentElement.style.height = '100%';
    document.body.style.height = '100%';
    document.body.style.overflow = 'hidden';
    rootEl.style.height = '100%';
  }
  // An inline slot's frame is sized to its content. With fractional display
  // scaling (Windows at 125 %) that size can fall a fraction of a pixel
  // short; the frame then shows classic scrollbars, which take room of
  // their own and cut the row off. Nothing in it needs to scroll.
  if (inline) {
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
  }

  // A trivial pub/sub so host-pushed `props-update` messages re-render the
  // slot tree without tearing down the iframe. A frame the host keeps for
  // later (frame-keeper.ts) is parked: the component unmounts and its props
  // go. Taken back, it mounts afresh (`remount`), so nothing of the place it
  // was in before, its props or the component's own state, carries over.
  // The view is kept here, so a message that lands between the first render
  // and the effect that listens is not lost.
  interface SlotView { props: Record<string, unknown>; mounted: boolean; seq: number }
  // A frame started ahead of need waits unmounted until it is taken.
  let shellView: SlotView = payload.parked === true ? { props: {}, mounted: false, seq: 0 } : { props: currentProps, mounted: true, seq: 0 };
  const viewListeners = new Set<(view: SlotView) => void>();
  const setShellView = (next: SlotView) => {
    shellView = next;
    for (const l of viewListeners) {
      try { l(next); } catch { /* ignore */ }
    }
  };
  slotPropsUpdater = (next, remount) => {
    currentProps = decodeCallbacks(next) as Record<string, unknown>;
    setShellView(remount === undefined ? { ...shellView, props: currentProps } : { props: currentProps, mounted: true, seq: remount });
  };
  slotParker = () => {
    currentProps = {};
    setShellView({ ...shellView, props: currentProps, mounted: false });
  };

  const SlotShell = () => {
    const wrapRef = React.useRef<HTMLDivElement>(null);
    const [view, setView] = React.useState<SlotView>(shellView);
    const props = view.props;
    const [, setSettingsVersion] = React.useState(0);
    React.useEffect(() => {
      viewListeners.add(setView);
      // An update can land between the first render and this effect; the
      // props it replaced carry callbacks the host has already dropped.
      setView(shellView);
      return () => { viewListeners.delete(setView); };
    }, []);
    // Re-render the slot when its settings change, so a component that reads
    // api.plugin.settings while rendering shows the new values.
    React.useEffect(() => {
      const bump = () => setSettingsVersion((v) => v + 1);
      settingsListeners.add(bump);
      localeListeners.add(bump);
      hostFeatureListeners.add(bump);
      return () => {
        settingsListeners.delete(bump);
        localeListeners.delete(bump);
        hostFeatureListeners.delete(bump);
      };
    }, []);
    // The size the host gets: sent on the first commit, then on every change.
    const report = (el: HTMLElement, always = false) => {
      const rect = el.getBoundingClientRect();
      const h = Math.ceil(rect.height);
      const w = inline ? Math.ceil(rect.width) : undefined;
      if (!always && h === lastHeight && (w === undefined || w === lastWidth)) return;
      lastHeight = h;
      if (w !== undefined) lastWidth = w;
      // The frame is as tall as the slot: what pokes out of it (a touch
      // target's larger hit area under the last row) would give the frame a
      // scrollbar of its own next to the page's. Only content past the
      // slot's limit scrolls inside.
      if (!inline) document.documentElement.style.overflowY = h > maxSlotHeight(payload.slot) ? 'auto' : 'hidden';
      sendToHost({ type: 'slot-resize', height: h, ...(w !== undefined ? { width: w } : {}) });
    };
    // The host shows the frame on init-done. It goes out once the first
    // render is on the page, with its size just before it, so the first
    // thing the user sees of the frame is the slot as drawn, at its height.
    React.useLayoutEffect(() => {
      if (started) return;
      started = true;
      if (wrapRef.current && !fill) report(wrapRef.current);
      sendToHost({ type: 'init-done', hooks: [], slots: [], shortcuts: [] });
    }, []);
    // Taken back from the host's lot: the size of the new drawing, then word
    // that it is on the page, so the host shows the frame with it.
    React.useLayoutEffect(() => {
      if (view.seq === 0 || !view.mounted) return;
      if (wrapRef.current && !fill) report(wrapRef.current, true);
      sendToHost({ type: 'props-drawn', seq: view.seq });
    }, [view.seq, view.mounted]);
    React.useEffect(() => {
      if (!wrapRef.current || fill) return;
      const el = wrapRef.current;
      const ro = new ResizeObserver(() => report(el));
      ro.observe(el);
      return () => ro.disconnect();
      // A new one each time the frame is taken back: browsers skip parked
      // frames, so the old one would keep quiet about content as tall as before.
    }, [view.seq]);
    // An inline slot is measured at its natural width (max-content), not the
    // iframe's: in a toolbar row the iframe starts out narrow, and content
    // that wraps to fit it reports a narrow width back, so it never grew.
    const style = inline
      ? { display: 'inline-block', width: 'max-content', maxWidth: MAX_INLINE_SLOT_WIDTH }
      // flow-root: the margins of the slot's first and last parts count in its height.
      : fill ? { height: '100%' } : { display: 'flow-root' };
    return React.createElement('div', { ref: wrapRef, style },
      view.mounted
        ? React.createElement(SlotPropsContext.Provider, { value: props },
          React.createElement(SlotErrorBoundary, { key: view.seq }, React.createElement(Component, props)))
        : null);
  };

  // An error while the slot renders: the slot draws nothing, and the host
  // draws a line in its place saying the plugin could not be shown.
  const reportSlotError = (error: unknown) => {
    console.error(`[plugin] slot "${payload.slot}" failed to render:`, error);
    sendToHost({ type: 'slot-error', error: thrownText(error) });
  };
  class SlotErrorBoundary extends React.Component<{ children?: React.ReactNode }, { failed: boolean }> {
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    componentDidCatch(error: unknown) { reportSlotError(error); }
    render() { return this.state.failed ? null : this.props.children; }
  }

  let started = false;
  let lastHeight = -1;
  let lastWidth = -1;
  const reactRoot = renderer.ReactDOM.createRoot(rootEl, { onUncaughtError: reportSlotError });
  window.addEventListener('keydown', frameEscapeListener(() => sendToHost({ type: 'frame-escape' })));
  reactRoot.render(React.createElement(SlotShell));
}

// Populated by bootSlot - receives `props-update` messages.
let slotPropsUpdater: ((next: Record<string, unknown>, remount?: number) => void) | null = null;
/** Populated by bootSlot - receives `slot-park`. */
let slotParker: (() => void) | null = null;
/** The last props-update that arrived before bootSlot was ready for it. */
let propsBeforeBoot: Record<string, unknown> | null = null;

// "No downloads" in a slot frame: the host's word (SlotInit.noDownloads,
// 'device-policy'). App code in the frame, installed before the plugin's
// bundle runs, on the window in the capture phase. It stops the person
// using the frame from saving or dragging out a picture the plugin shows.
// It is no boundary against the plugin's own code, which runs in the same
// realm and which the admin trusts by installing it: that code can replace
// preventDefault, remove the style or fire a 'device-policy' message of its
// own, and a frame it builds inside this one has none of it.
let noDownloads = false;
let noSaveStyle: HTMLStyleElement | null = null;

function applyNoDownloads(on: boolean): void {
  if (!noSaveStyle) {
    blockMediaSaving(window, () => noDownloads);
    noSaveStyle = document.createElement('style');
    document.head.appendChild(noSaveStyle);
  }
  noDownloads = on;
  noSaveStyle.textContent = on ? NO_SAVE_MEDIA_IMPORTANT_CSS : '';
}

async function handleInit(payload: InitPayload): Promise<void> {
  if (bootDone) return;
  bootDone = true;
  mode = payload.mode;
  if (payload.mode === 'slot') applyNoDownloads(payload.noDownloads === true);
  // Make the active locale available to plugin code (api.i18n) right away -
  // not only after the first 'locale-change' push.
  applyLocale(payload.locale, payload.regional);
  // Before the bundle runs, so activate() and shouldShow already see it.
  applyHostFeatures(payload.hostFeatures);
  try {
    // On the plugin origin the page that frames us is the one thing this
    // origin is kept apart from, so its word is not enough for what runs here.
    if (hostOriginOfDocument() !== null) {
      // Loaded only in frames on the plugin origin, with the verifier behind it.
      const { assertBundleSigned } = await import('./frame-bundle-check');
      const key = document.querySelector(`meta[name="${BUNDLE_KEY_META}"]`)?.getAttribute('content');
      await assertBundleSigned(payload.code, payload.codeSignatures, key, {
        id: payload.pluginId, version: payload.manifest.version, signingKeysPinned: payload.signingKeysPinned,
      });
    }
    if (payload.mode === 'background') {
      await bootBackground(payload);
    } else {
      await bootSlot(payload);
    }
  } catch (err) {
    sendToHost({ type: 'init-error', error: thrownText(err) });
  }
}

// ─── Host message handler ────────────────────────────────────

function handleHostMessage(ev: MessageEvent): void {
  // Only the framing window, posting from our own origin, may talk to us.
  // Both were bound by `resolveHost` before this listener was installed; a
  // message never establishes them (GHSA-96cx-gx36-3g79).
  if (!parentWindow || !parentOrigin) return;
  // A real postMessage is trusted; a MessageEvent the plugin's code makes
  // and dispatches at this window is not, and is dropped here. This stops
  // only that: plugin code that redefines the event's source and origin
  // getters and posts to its own window still passes, as its own code can
  // undo anything this frame does to itself (see "No downloads" above).
  // Tests mark their hand-made messages instead (TEST_HOST_MESSAGE), read
  // only in a test run.
  if (!ev.isTrusted && !(process.env.NODE_ENV === 'test' && (ev as unknown as Record<symbol, unknown>)[TEST_HOST_MESSAGE] === true)) return;
  if (ev.source !== parentWindow) return;
  if (ev.origin !== parentOrigin) return;

  const msg = ev.data as HostToSandbox;
  if (!msg || typeof (msg as { type?: unknown }).type !== 'string') return;

  switch (msg.type) {
    case 'init':
      void handleInit(msg.payload);
      break;

    case 'api-response': {
      const pending = pendingApi.get(msg.id);
      if (!pending) return;
      pendingApi.delete(msg.id);
      if (msg.ok) pending.resolve(msg.result);
      else pending.reject(apiErrorFromHost(msg));
      break;
    }

    case 'callback-response': {
      const pending = pendingCallbacks.get(msg.id);
      if (!pending) return;
      pendingCallbacks.delete(msg.id);
      if (msg.ok) pending.resolve(msg.result);
      else pending.reject(new Error(msg.error ?? 'callback error'));
      break;
    }

    case 'hook-invoke': {
      const handler = hookHandlers[msg.hookName];
      if (!handler) {
        sendToHost({ type: 'hook-result', id: msg.id, ok: false, error: `no handler for ${msg.hookName}` });
        return;
      }
      try {
        const args = typeof msg.argsJson === 'string' ? parseSharedJson(msg.argsJson, plainDataCache) as unknown[] : (msg.args ?? []);
        const result = handler(...args);
        Promise.resolve(result).then(
          (v) => sendToHost({ type: 'hook-result', id: msg.id, ok: true, result: v }),
          (e) => sendToHost({ type: 'hook-result', id: msg.id, ok: false, error: thrownText(e) }),
        );
      } catch (err) {
        sendToHost({ type: 'hook-result', id: msg.id, ok: false, error: thrownText(err) });
      }
      break;
    }

    case 'slot-should-show': {
      // Resolved by the background instance for any slot it offers.
      const slotDef = pluginExports?.slots?.[msg.slot];
      let show = true;
      try {
        if (slotDef && typeof slotDef.shouldShow === 'function') {
          show = !!slotDef.shouldShow(typeof msg.contextJson === 'string' ? parseSharedJson(msg.contextJson, plainDataCache) : msg.context);
        }
      } catch {
        show = false;
      }
      sendToHost({ type: 'slot-should-show-result', id: msg.id, show });
      break;
    }

    case 'locale-change':
      mergeLocaleTables(msg.locales);
      applyLocale(msg.locale, msg.regional);
      break;

    case 'theme-change':
      applyHostTheme(msg.theme);
      // The host switches the iframe element's color-scheme on this, not
      // before: while the two differ the browser paints an opaque canvas.
      sendToHost({ type: 'theme-applied', dark: msg.theme.dark === true });
      break;

    case 'settings-change':
      applySettings(msg.settings ?? {});
      break;

    case 'config-change':
      if (msg.config && typeof msg.config === 'object') applyConfigChange(msg.config);
      break;

    case 'storage-change':
      if (typeof msg.key === 'string') applyStorageChange({ key: msg.key, value: msg.value ?? null, removed: msg.removed === true });
      break;

    case 'host-change':
      applyHostFeatures(msg.features);
      break;

    case 'device-policy':
      if (mode === 'slot') applyNoDownloads(msg.noDownloads === true);
      break;

    case 'props-update': {
      const props = typeof msg.propsJson === 'string' ? parseSharedJson(msg.propsJson, plainDataCache) as Record<string, unknown> : (msg.props ?? {});
      if (slotPropsUpdater) slotPropsUpdater(props, typeof msg.remount === 'number' ? msg.remount : undefined);
      else if (mode === 'slot') propsBeforeBoot = props;
      break;
    }

    case 'slot-park':
      slotParker?.();
      break;

    case 'stream-chunk': {
      const entry = proxyStreams.get(msg.streamId);
      try { entry?.controller?.enqueue(new Uint8Array(msg.chunk)); } catch { /* cancelled */ }
      break;
    }

    case 'stream-end': {
      const entry = proxyStreams.get(msg.streamId);
      proxyStreams.delete(msg.streamId);
      try {
        if (msg.error) entry?.controller?.error(new Error(msg.error));
        else entry?.controller?.close();
      } catch { /* already closed */ }
      break;
    }

    case 'event-stream': {
      const source = eventSources.get(msg.streamId);
      if (!source) break;
      const e = msg.event;
      if (e.kind === 'error' && e.closed) eventSources.delete(msg.streamId);
      try {
        if (e.kind === 'open') source.onOpen?.();
        else if (e.kind === 'event') source.onEvent({ type: e.type, data: e.data, lastEventId: e.lastEventId });
        else source.onError?.({ message: e.message, ...(e.status ? { status: e.status } : {}), closed: e.closed });
      } catch { /* plugin's own error */ }
      break;
    }

    case 'stream-progress':
      try { proxyStreams.get(msg.streamId)?.onProgress?.(msg.loaded, msg.total); } catch { /* plugin's own error */ }
      break;

    case 'floating-dropdown-select':
      dispatchFloatingDropdownEvent(msg.id, { type: 'select', option: msg.option });
      break;

    case 'floating-dropdown-highlight':
      dispatchFloatingDropdownEvent(msg.id, { type: 'highlight', index: msg.index });
      break;

    case 'floating-dropdown-dismiss':
      dispatchFloatingDropdownEvent(msg.id, { type: 'dismiss' });
      break;

    case 'floating-menu-select':
      if (typeof msg.itemId === 'string') dispatchFloatingMenuEvent(msg.id, { type: 'select', itemId: msg.itemId });
      break;

    case 'floating-menu-dismiss':
      dispatchFloatingMenuEvent(msg.id, { type: 'dismiss' });
      break;
  }
}

// ─── Entry ───────────────────────────────────────────────────

/**
 * Bind to the host and tell it the frame is ready. The sandbox document
 * (sandbox-document.ts) runs this from its script, next to an existing
 * #plugin-sandbox-root. Returns the teardown.
 */
export function startSandboxRuntime(): () => void {
  // Not framed by a same-origin host: stay inert. No listener, no ping -
  // nothing a window.open()-ing site could talk to.
  const host = resolveHost();
  if (!host) return () => {};
  if (new URLSearchParams(window.location.search).get('frame') === 'slot') void loadRenderer();
  parentWindow = host.window;
  parentOrigin = host.origin;
  initFloatingDropdownBridge(
    (msg) => sendToHost(msg),
    () => !!parentWindow,
  );
  // The kit's links open through the host, which checks them.
  initKitLinkOpener((url) => { void callApi('ui.openExternalUrl', [url]).catch(() => {}); });
  window.addEventListener('message', handleHostMessage);
  const stopReporting = reportUserInput();
  // Initial ping, targeted at the host origin so it can only land on the
  // page that framed us. Guard at module scope so React strict mode's
  // double-invoke doesn't re-post (and so a re-post can't race with the
  // parent's init reply).
  if (!readyPosted) {
    readyPosted = true;
    const activityPort = openActivityPort();
    sendToHost({ type: 'sandbox-ready' }, activityPort ? [activityPort] : undefined);
  }
  return () => {
    window.removeEventListener('message', handleHostMessage);
    stopReporting();
  };
}

/** The runtime as a React component, for tests that render it. */
export function SandboxRuntime(): React.JSX.Element {
  useEffect(() => startSandboxRuntime(), []);
  return <div id="plugin-sandbox-root" />;
}

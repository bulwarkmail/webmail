// Host-side wrapper around a single sandbox iframe (one per plugin/background,
// plus one per slot mount). Owns the iframe lifecycle and the postMessage RPC.
//
// Origin model: the iframe is `sandbox="allow-scripts"` with no
// `allow-same-origin`, so its origin is opaque ("null"). We can't pin on
// `event.origin`; instead, every inbound message is gated on
// `event.source === iframe.contentWindow`. The iframe's runtime pins the
// parent on the first inbound message.

import type { HostFeaturesView, InstalledPlugin, SlotName, PluginTier } from '../plugin-types';
import { dispatchApiCall } from './host-api';
import { closeEventStreamsOf } from './event-streams';
import { apiErrorFields } from './api-errors';
import { SANDBOX_PATH, SANDBOX_PRIVILEGED_PATH, type BundleSignature, type RegionalSnapshot } from './protocol';
import { privilegedFramePlace } from './frame-origin';
import { FRAME_ESCAPE_EVENT } from './frame-escape';
export type { RegionalSnapshot };
import { withBasePath } from '../browser-navigation';
import { MIRRORED_ROOT_ATTRIBUTES, snapshotHostTheme, type ThemeSnapshot } from './host-theme';
import { snapshotHostFeatures, watchHostFeatures } from './host-features';
import { watchPluginStorage } from './storage-events';
import { assistantFeatures } from './assistant';
import { keystoreFeature } from './host-api-keystore';
import { frameFeatureFlags, frameFeaturePolicy } from './frame-features';
import { effectiveSettings } from '../plugin-settings';
import { clampSlotHeight, clampSlotWidth, isInlineSlot, MAX_INLINE_SLOT_WIDTH } from './slot-layout';
import { resolveDateLocale } from '../date-format';
import { tablesFor } from './plugin-i18n';
import { localesOf } from './plugin-locales';
import { getEffectiveTimeZone } from '../timezone';
import { getEffectiveLocale } from '@/i18n/detect-locale';
import { reportFrameActivity } from '@/lib/session-policy/frame-activity';
import { noteUserAction } from './user-actions';
import { frameTookFocus, watchFrameFocus } from './focus-guard';
import { useSettingsStore } from '@/stores/settings-store';
import { usePolicyStore } from '@/stores/policy-store';
import { useAuthStore } from '@/stores/auth-store';
import { pluginDeviceType, useUIStore } from '@/stores/ui-store';
import { useAccountSubjects } from '@/lib/org/account-subjects';
import { getStrictestDevices } from '@/lib/device-policy';
import type { DateLocale } from '@/stores/settings-state';
import { thrownText } from '../error-message';
import { sanitizeFloatingMenuMsg, type FloatingMenuHostMsg } from './floating-menu-sanitize';
import type {
  SandboxToHost, HostToSandbox, InitMsg, InitPayload, StreamChunkMsg, StreamEndMsg, StreamProgressMsg, EventStreamMsg,
  FloatingDropdownOpenMsg, FloatingDropdownUpdateMsg, FloatingDropdownCloseMsg,
  FloatingDropdownSelectMsg, FloatingDropdownHighlightMsg, FloatingDropdownDismissMsg,
  FloatingDropdownOption, FloatingDropdownRect, FloatingMenuSelectMsg, FloatingMenuDismissMsg, PropsUpdateMsg,
} from './protocol';
import { isPlainData, sharedJson, type PlainDataChannel } from './plain-data';

export type FloatingDropdownHostMsg = FloatingDropdownOpenMsg | FloatingDropdownUpdateMsg | FloatingDropdownCloseMsg;
/** What a slot frame asks the host to draw for it: a Combobox list or a kit Menu. */
export type FloatingHostMsg = FloatingDropdownHostMsg | FloatingMenuHostMsg;

// ─── Floating dropdown messages ──────────────────────────────

const MAX_DROPDOWN_OPTIONS = 500;
const MAX_DROPDOWN_TEXT = 500;

function str(v: unknown, max = MAX_DROPDOWN_TEXT): string | undefined {
  return typeof v === 'string' ? v.slice(0, max) : undefined;
}

function clamp(v: unknown, min: number, max: number): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return Math.min(Math.max(v, min), Math.max(min, max));
}

function cleanRect(r: unknown, frameW: number, frameH: number): FloatingDropdownRect | null {
  if (!r || typeof r !== 'object') return null;
  const o = r as Record<string, unknown>;
  const left = clamp(o.left, 0, frameW);
  const top = clamp(o.top, 0, frameH);
  if (left === null || top === null) return null;
  const bottom = clamp(o.bottom, top, frameH);
  const width = clamp(o.width, 0, frameW - left);
  if (bottom === null || width === null) return null;
  return { left, top, bottom, width, height: bottom - top };
}

function cleanOptions(v: unknown): FloatingDropdownOption[] | null {
  if (!Array.isArray(v)) return null;
  const out: FloatingDropdownOption[] = [];
  for (const item of v.slice(0, MAX_DROPDOWN_OPTIONS)) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const value = str(o.value);
    const label = str(o.label);
    if (value === undefined || label === undefined) continue;
    out.push(o.disabled === true ? { value, label, disabled: true } : { value, label });
  }
  return out;
}

function cleanValues(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  return v.slice(0, MAX_DROPDOWN_OPTIONS).filter((x): x is string => typeof x === 'string');
}

/**
 * Check a floating-dropdown message from a plugin before the host renders
 * it in its own DOM: drop messages with a bad id or shape, cap sizes, keep
 * only string labels, and clamp the anchor rect (iframe coordinates) to the
 * frame so a plugin can't put a host-drawn popup anywhere on the page.
 */
export function sanitizeFloatingDropdownMsg(
  msg: FloatingDropdownHostMsg,
  frameW: number,
  frameH: number,
): FloatingDropdownHostMsg | null {
  const id = str(msg.id, 200);
  if (!id) return null;
  if (msg.type === 'floating-dropdown-close') return { type: msg.type, id };
  const highlighted = typeof msg.highlightedIndex === 'number' && Number.isInteger(msg.highlightedIndex)
    ? msg.highlightedIndex : undefined;
  if (msg.type === 'floating-dropdown-open') {
    const rect = cleanRect(msg.rect, frameW, frameH);
    const options = cleanOptions(msg.options);
    if (!rect || !options) return null;
    return {
      type: msg.type, id, rect, options,
      multiple: msg.multiple === true,
      selectedValues: cleanValues(msg.selectedValues) ?? [],
      singleValue: str(msg.singleValue),
      highlightedIndex: highlighted ?? -1,
      ariaLabel: str(msg.ariaLabel),
    };
  }
  const out: FloatingDropdownUpdateMsg = { type: 'floating-dropdown-update', id };
  if (msg.rect !== undefined) { const r = cleanRect(msg.rect, frameW, frameH); if (r) out.rect = r; }
  if (msg.options !== undefined) { const o = cleanOptions(msg.options); if (o) out.options = o; }
  if (msg.selectedValues !== undefined) { const v = cleanValues(msg.selectedValues); if (v) out.selectedValues = v; }
  if (typeof msg.multiple === 'boolean') out.multiple = msg.multiple;
  if (typeof msg.singleValue === 'string') out.singleValue = str(msg.singleValue);
  if (highlighted !== undefined) out.highlightedIndex = highlighted;
  return out;
}

// ─── Callback marshalling ────────────────────────────────────

/**
 * Walks an object graph and replaces any function values with
 * `{ __pluginCallback: id }` markers, registering each function in `table` so
 * the iframe can call back later via 'callback-invoke'. Non-plain values
 * (functions on prototype, DOM nodes, etc.) are dropped.
 */
function encodeCallbacks(
  value: unknown,
  table: Map<string, (...args: unknown[]) => unknown>,
  depth = 0,
): unknown {
  if (depth > 6) return null; // hard cap to avoid pathological graphs
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'function') {
    const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
    table.set(id, value as (...args: unknown[]) => unknown);
    return { __pluginCallback: id };
  }
  if (t !== 'object') return value;
  // Has no functions to encode; kept as it is so its shared JSON is used (plain-data.ts).
  if (isPlainData(value)) return value;
  if (Array.isArray(value)) {
    return value.map((v) => encodeCallbacks(v, table, depth + 1));
  }
  // Plain object - copy own enumerable keys.
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = encodeCallbacks(v, table, depth + 1);
  }
  return out;
}

// ─── Regional settings ───────────────────────────────────────

/**
 * Resolves the user's current regional formatting preferences (date locale,
 * time format, effective time zone, first day of week) so sandboxed plugin
 * runtimes can format dates and times consistently without needing
 * privileged `settings:read` permissions or duplicating formatting logic.
 */
export function snapshotRegionalSettings(localeOverride?: string): RegionalSnapshot {
  const appLocale = localeOverride ?? (typeof getEffectiveLocale === 'function' ? getEffectiveLocale() : 'en');
  const settings = typeof useSettingsStore?.getState === 'function' ? useSettingsStore.getState() : ({} as Record<string, unknown>);
  const dateLocale = resolveDateLocale(settings?.dateLocale as DateLocale | undefined, appLocale) ?? appLocale;
  const hour12 = settings?.timeFormat === '12h';
  const timeZone = typeof getEffectiveTimeZone === 'function'
    ? getEffectiveTimeZone()
    : (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' : 'UTC');
  const rawFirstDay = settings?.firstDayOfWeek;
  const firstDayOfWeek: 0 | 1 | 6 = (rawFirstDay === 0 || rawFirstDay === 6 || rawFirstDay === 1)
    ? rawFirstDay
    : 1;

  return {
    locale: appLocale,
    dateLocale,
    hour12,
    timeZone,
    firstDayOfWeek,
  };
}

// ─── Public option types ─────────────────────────────────────

export interface BackgroundOptions {
  plugin: InstalledPlugin;
  code: string;
  /** The server's signatures for a frame on the plugin origin (protocol.ts). */
  codeSignatures?: BundleSignature[];
  locale: string;
  /** Resolved presentation/regional preferences (time format, date locale, time zone). */
  regional?: RegionalSnapshot;
  /** Resolved execution tier (from `resolvePluginTier`). */
  tier: PluginTier;
  /** Where the hidden iframe should attach. Defaults to document.body. */
  hostContainer?: HTMLElement;
}

export interface SlotOptions {
  plugin: InstalledPlugin;
  slot: SlotName;
  code: string;
  /** The server's signatures for a frame on the plugin origin (protocol.ts). */
  codeSignatures?: BundleSignature[];
  locale: string;
  /** Resolved presentation/regional preferences (time format, date locale, time zone). */
  regional?: RegionalSnapshot;
  /** Resolved execution tier (from `resolvePluginTier`). */
  tier: PluginTier;
  extraProps: Record<string, unknown>;
  /** The frame fills its panel instead of growing with its content (SlotInit.fill). */
  fill?: boolean;
  /** Started ahead of need into the lot of kept frames, parked from the start (SlotInit.parked). */
  parked?: boolean;
  /** Container element the visible slot iframe is mounted into. */
  hostContainer: HTMLElement;
  /** Called whenever the sandbox reports a new content size (width only for inline slots). */
  onResize: (height: number, width?: number) => void;
  /** Called whenever the sandbox requests to open/update/close a floating dropdown. */
  onFloatingDropdown?: (msg: FloatingHostMsg) => void;
  /** The plugin's slot component threw while rendering; the frame shows nothing. */
  onSlotError?: (error: string) => void;
}

export interface InitDoneInfo {
  hooks: string[];
  slots: Array<{ name: SlotName; hasShouldShow: boolean; order: number; fill?: boolean; startFolded?: boolean; placeholderHeight?: number }>;
  shortcuts: Array<{ id: string; keys: string; label: string; category?: string }>;
}

// ─── Live instances ──────────────────────────────────────────

/**
 * Every iframe currently running, background and slot alike, so a change
 * that concerns a plugin (its settings, the app locale) reaches all of them.
 */
const liveInstances = new Set<SandboxInstance>();

export function forEachInstance(pluginId: string | null, fn: (instance: SandboxInstance) => void): void {
  for (const instance of liveInstances) {
    if (pluginId !== null && instance.pluginId !== pluginId) continue;
    try { fn(instance); } catch { /* one broken iframe must not stop the rest */ }
  }
}

// ─── Theme watcher ───────────────────────────────────────────

// Plugin frames follow the theme the page actually shows, whichever code
// path changed it: the theme store, settings synced from the server after
// load, a custom theme's injected stylesheet. Watching the page itself
// (the root's class and style, the stylesheets in <head>) catches all of
// them; changes are batched to one update per frame.
let themeWatcher: MutationObserver | null = null;
let lastThemeKey = '';

function pushThemeToFrames(): void {
  const theme = snapshotHostTheme();
  const key = JSON.stringify(theme);
  if (key === lastThemeKey) return;
  lastThemeKey = key;
  for (const instance of liveInstances) {
    if (instance.mode !== 'slot') continue;
    try { instance.setTheme(theme); } catch { /* one broken iframe must not stop the rest */ }
  }
}

// "No downloads" in the slot frames: their runtime refuses the context
// menu and dragging on pictures (SlotInit.noDownloads). Plugins span
// accounts, so the strictest signed-in account decides, as for Ctrl+P.
let devicePolicyWatched = false;
let lastNoDownloads: boolean | null = null;

function pushDevicePolicyToFrames(): void {
  const noDownloads = getStrictestDevices().noDownloads;
  if (noDownloads === lastNoDownloads) return;
  lastNoDownloads = noDownloads;
  for (const instance of liveInstances) {
    if (instance.mode !== 'slot') continue;
    try { instance.setNoDownloads(noDownloads); } catch { /* one broken iframe must not stop the rest */ }
  }
}

function ensureDevicePolicyWatcher(): void {
  if (devicePolicyWatched) return;
  devicePolicyWatched = true;
  lastNoDownloads = getStrictestDevices().noDownloads;
  for (const store of [usePolicyStore, useAuthStore, useAccountSubjects]) store.subscribe(pushDevicePolicyToFrames);
}

/** Every frame hears about a Bulwark feature that replaces plugins turning on or off. */
function pushHostFeaturesToFrames(features: HostFeaturesView): void {
  for (const instance of liveInstances) {
    // Some of the assistant's flags depend on the plugin's grants (host-features.ts).
    try { instance.setHostFeatures({ ...features, ...instance.ownHostFeatures() }); } catch { /* one broken iframe must not stop the rest */ }
  }
}

function ensureThemeWatcher(): void {
  if (themeWatcher || typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
  let scheduled = false;
  themeWatcher = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; pushThemeToFrames(); });
  });
  themeWatcher.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', ...MIRRORED_ROOT_ATTRIBUTES] });
  themeWatcher.observe(document.head, { childList: true, subtree: true, characterData: true });
  // Breakpoint-dependent tokens (the touch row height) change with the
  // page width, which no mutation reports.
  window.addEventListener('resize', () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; pushThemeToFrames(); });
  });
}

// ─── Sandbox instance ────────────────────────────────────────

export class SandboxInstance {
  readonly iframe: HTMLIFrameElement;
  readonly pluginId: string;
  readonly mode: 'background' | 'slot';
  /** True for the privileged tier (a frame with a real origin); gates the origin assertion. */
  readonly privileged: boolean;
  /**
   * The origin of a privileged frame that loads from the plugin origin
   * (PLUGIN_FRAME_SUBDOMAIN, frame-origin.ts); null for a frame on the
   * webmail's own origin and for the untrusted tier.
   */
  private readonly separateOrigin: string | null;
  /** An inline slot (toolbar row) sized to its content's width. */
  readonly inline: boolean;
  /** The slot a slot frame renders; its height limit applies (slot-layout.ts). */
  readonly slot: SlotName | null;

  readyPromise: Promise<void>;
  initPromise: Promise<InitDoneInfo>;

  private resolveReady!: () => void;
  private resolveInit!: (info: InitDoneInfo) => void;
  private rejectInit!: (err: Error) => void;
  private listener: (ev: MessageEvent) => void;
  private destroyed = false;
  /** The frame has said sandbox-ready. */
  private ready = false;
  /** The runtime's activity reports (see ReadyMsg). */
  private activityPort: MessagePort | null = null;
  /** Own notification cleanup for exactly this sandbox frame. */
  private readonly toastLifetime = new AbortController();
  /** The frame has answered init-done: its hooks and slots are in place. */
  private initialized = false;
  /** The frame has run the bundle (hooks-declared): its hooks can be called, activate() may still run. */
  private hooksCallable = false;
  /** The hooks the frame declared, once it has run the bundle. */
  readonly hooksDeclared: Promise<string[]>;
  private resolveHooks!: (hooks: string[]) => void;
  private rejectHooks!: (err: Error) => void;

  private pendingHookInvokes = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private pendingShouldShow = new Map<string, (show: boolean) => void>();
  /** Host-side function references the sandbox can call back via 'callback-invoke'. */
  private callbackTable = new Map<string, (...args: unknown[]) => unknown>();
  /** Ids in callbackTable that came from the current props. */
  private propCallbackIds = new Set<string>();
  /** The init payload until it has been sent; props updates before that go into it. */
  private pendingInit: InitPayload | null;
  /** In the host's lot of kept frames (frame-keeper.ts): see park(). */
  private parked = false;
  /** API calls the frame made while parked, answered once it is shown again. */
  private heldApiRequests: Array<{ id: string; method: string; args: unknown[] | undefined }> = [];
  /** The last remount sent (reuse()), and who waits for the frame to draw it. */
  private remountSeq = 0;
  private remountDrawn: { seq: number; resolve: () => void } | null = null;
  /** Marked plain objects already delivered to this frame, for reference encoding. */
  private readonly plainDataChannel: PlainDataChannel = new Map();

  constructor(
    private plugin: InstalledPlugin,
    initPayload: InitPayload,
    hostContainer: HTMLElement,
    private slotResizeCb: ((height: number, width?: number) => void) | null,
    private slotFloatingDropdownCb?: ((msg: FloatingHostMsg) => void) | null,
    private slotErrorCb?: ((error: string) => void) | null,
  ) {
    this.pluginId = plugin.id;
    this.mode = initPayload.mode;
    this.privileged = initPayload.tier === 'privileged';
    const place = this.privileged ? privilegedFramePlace() : null;
    this.separateOrigin = place?.kind === 'separate' ? place.origin : null;
    this.inline = initPayload.mode === 'slot' && isInlineSlot(initPayload.slot);
    this.slot = initPayload.mode === 'slot' ? initPayload.slot : null;

    // Slot iframes get `extraProps`; encode any function values now so the
    // structured-clone send doesn't drop them.
    if (initPayload.mode === 'slot') {
      const before = new Set(this.callbackTable.keys());
      initPayload.extraProps = encodeCallbacks(initPayload.extraProps, this.callbackTable) as Record<string, unknown>;
      this.propCallbackIds = new Set([...this.callbackTable.keys()].filter((k) => !before.has(k)));
    }
    this.pendingInit = initPayload;
    // Started ahead of need: parked from the start (see park()).
    if (initPayload.mode === 'slot' && initPayload.parked) {
      this.parked = true;
      this.slotResizeCb = null;
      this.slotFloatingDropdownCb = null;
      this.slotErrorCb = null;
    }

    this.readyPromise = new Promise<void>((res) => { this.resolveReady = res; });
    this.initPromise = new Promise<InitDoneInfo>((res, rej) => {
      this.resolveInit = res;
      this.rejectInit = rej;
    });
    // Nobody waits on a slot frame's init; its rejection is not an error.
    this.initPromise.catch(() => {});
    this.hooksDeclared = new Promise<string[]>((res, rej) => {
      this.resolveHooks = res;
      this.rejectHooks = rej;
    });
    this.hooksDeclared.catch(() => {});

    this.iframe = document.createElement('iframe');
    // Privileged tier: allow-same-origin in BOTH dev and prod, so the iframe
    // keeps the origin of the document it loads and gets real `crypto.subtle`
    // + IndexedDB for its own bundled crypto libs. That origin is the
    // webmail's, or the plugin origin when one is set (frame-origin.ts): the
    // browser then keeps the webmail's scripts out of the frame, and the
    // frame's out of the webmail. The postMessage RPC membrane still applies;
    // the trust gate is enforced host-side (signature + admin approval) BEFORE
    // this instance is created.
    // Untrusted tier: null-origin in prod; dev adds allow-same-origin only
    // because Next's HMR/dev runtime refuses requests from the opaque ("null")
    // origin a strict sandbox produces (the iframe would never hydrate and
    // `sandbox-ready` would never post).
    const sandboxFlags = this.privileged || process.env.NODE_ENV === 'development'
      ? 'allow-scripts allow-same-origin'
      // allow-forms: plugin UIs can use <form> and get its submit event. The
      // sandbox CSP sets form-action 'none', so a form can't post anywhere.
      : 'allow-scripts allow-forms';
    if (!this.privileged && process.env.NODE_ENV === 'development') warnDevSandboxOnce();
    this.iframe.setAttribute('sandbox', sandboxFlags);
    this.iframe.setAttribute('referrerpolicy', 'no-referrer');
    // "Copy" buttons in plugin UIs. Writing only; reading the clipboard
    // stays off. A privileged frame on the plugin origin is cross-origin to
    // the page, so WebAuthn (unlocking a key with a passkey) has to be passed
    // down by name; on the webmail's own origin the frame has it anyway.
    // The microphone, camera, screen and full screen go by this plugin's own
    // permissions (frame-features.ts).
    this.iframe.setAttribute('allow', [
      'clipboard-write',
      ...(this.separateOrigin ? ['publickey-credentials-get', 'publickey-credentials-create'] : []),
      ...frameFeaturePolicy(plugin),
    ].join('; '));
    this.iframe.title = `plugin-${plugin.id}-${initPayload.mode}`;
    // Which plugin and slot, for tests and tools: a slot frame's title is its
    // name for screen readers, set by the page in the user's language.
    this.iframe.dataset.pluginFrame = plugin.id;
    this.iframe.dataset.pluginFrameSlot = initPayload.mode === 'slot' ? initPayload.slot : 'background';
    this.iframe.style.border = 'none';
    // The frame's document declares the theme's color-scheme (themeSnapshotToCSS).
    // When the iframe element's own color-scheme differs, the browser paints
    // an opaque canvas behind the frame (white in a dark theme). Until init,
    // the document is about:blank and then the bare sandbox page, neither of
    // which declares one, so a dark-theme panel showed white for the ~0.5 s a
    // frame takes to boot. The frame stays hidden until init-done: by then it
    // has applied the theme, and it has nothing to show any earlier. Later
    // theme changes switch the element when the frame confirms them
    // (theme-applied).
    if (initPayload.mode === 'slot') {
      this.iframe.style.colorScheme = initPayload.theme.dark ? 'dark' : 'light';
      this.iframe.style.visibility = 'hidden';
    }
    this.iframe.style.display = 'block';
    if (initPayload.mode === 'background') {
      // In the corner, 1px, invisible: far off to one side it widened a
      // right-to-left page by as much, with blank space to scroll into.
      this.iframe.style.position = 'fixed';
      this.iframe.style.width = '1px';
      this.iframe.style.height = '1px';
      this.iframe.style.opacity = '0';
      this.iframe.style.pointerEvents = 'none';
      this.iframe.style.left = '0px';
      this.iframe.style.top = '0px';
      this.iframe.tabIndex = -1;
      this.iframe.setAttribute('aria-hidden', 'true');
    } else if (this.inline) {
      // Starts at the widest it may get; the first resize shrinks it.
      this.iframe.style.width = `${MAX_INLINE_SLOT_WIDTH}px`;
      this.iframe.style.height = '0px';
    } else if (initPayload.mode === 'slot' && initPayload.fill) {
      // As tall as its panel; the plugin scrolls inside.
      this.iframe.style.width = '100%';
      this.iframe.style.height = '100%';
    } else {
      this.iframe.style.width = '100%';
      this.iframe.style.height = '0px';
    }
    // Prefix with the mount path so the sandbox route resolves under a
    // subpath deployment (NEXT_PUBLIC_BASE_PATH=/webmail). A bare
    // "/plugin-sandbox" would hit the origin root and 404, breaking plugins.
    // Privileged plugins load the privileged route so the CSP/allow-same-origin
    // pairing is consistent: on the webmail's own origin, or on the plugin
    // origin when one is set.
    // ?frame=slot: the document then loads React DOM and the UI kit with the
    // runtime; a background frame never needs them (sandbox-document.ts).
    this.iframe.src = (this.separateOrigin ?? '')
      + withBasePath(this.privileged ? SANDBOX_PRIVILEGED_PATH : SANDBOX_PATH)
      + (initPayload.mode === 'slot' ? '?frame=slot' : '');

    this.listener = (ev) => this.onMessage(ev);
    window.addEventListener('message', this.listener);
    // A sandboxed frame may navigate itself. The first load is the sandbox
    // document; a later one is some other page, and the host posts hook
    // payloads with targetOrigin '*' (the frame is opaque-origin), so it
    // must stop talking to the frame rather than wait for timeouts.
    let loads = 0;
    this.iframe.addEventListener('load', () => {
      loads++;
      if (loads > 1 && !this.destroyed) {
        this.rejectInit(new Error('sandbox frame navigated away'));
        this.destroy();
      }
      // A frame on the plugin origin whose code never starts: while an update
      // rolls out, its document and its code can come from instances of
      // different versions, and the code isn't there. Say so instead of
      // waiting for ever.
      if (loads === 1 && this.separateOrigin) {
        setTimeout(() => {
          if (!this.ready && !this.destroyed) {
            this.rejectInit(new Error('The plugin frame did not start. If Bulwark is being updated, reload the page once the update is done.'));
          }
        }, FRAME_START_GRACE_MS);
      }
    });
    hostContainer.appendChild(this.iframe);
    liveInstances.add(this);
    watchFrameFocus();
    if (this.mode === 'slot') {
      ensureThemeWatcher();
      ensureDevicePolicyWatcher();
    }
    watchHostFeatures(pushHostFeaturesToFrames);
    // Other tabs' and browsers' changes of plugin storage (api.storage.onChange).
    watchPluginStorage();

    // Send init after the iframe runtime signals it's ready.
    this.readyPromise.then(() => {
      if (this.destroyed || !this.pendingInit) return;
      const msg: InitMsg = { type: 'init', payload: this.pendingInit };
      this.pendingInit = null;
      this.send(msg);
    });
  }

  // ─── Internal ───────────────────────────────────────────────

  private send(msg: HostToSandbox): void {
    this.iframe.contentWindow?.postMessage(msg, this.targetOrigin());
  }

  private encodeSharedJson(value: unknown): string | null {
    return sharedJson(value, this.ready && this.iframe.contentWindow ? this.plainDataChannel : undefined);
  }

  /**
   * targetOrigin '*' is required for an opaque-origin iframe. The payload
   * contains no host secrets - bundle code and manifest fields the plugin
   * already owns. A frame on the plugin origin has an origin to name, so
   * whatever else that frame may come to show receives nothing.
   */
  private targetOrigin(): string {
    return this.separateOrigin ?? '*';
  }

  private onMessage(ev: MessageEvent): void {
    if (this.destroyed) return;
    if (ev.source !== this.iframe.contentWindow) return;
    // Privileged iframes have a real origin, the webmail's or the plugin
    // origin, so we can additionally pin it (defence-in-depth on top of the
    // contentWindow check). Untrusted iframes are null-origin (event.origin
    // === "null") in prod and can't be pinned this way, so the contentWindow
    // check above is the sole gate for them.
    if (this.privileged && ev.origin !== (this.separateOrigin ?? window.location.origin)) return;
    // Untrusted iframes are opaque-origin, so their messages say "null". A
    // sandboxed frame can still navigate itself; the page it lands on runs
    // outside the sandbox CSP and must not inherit the RPC channel. Dev mode
    // adds allow-same-origin (see the sandbox flags), so it posts as us.
    if (!this.privileged) {
      const expected = process.env.NODE_ENV === 'development' ? window.location.origin : 'null';
      if (ev.origin !== expected) return;
    }
    const msg = ev.data as SandboxToHost;
    if (!msg || typeof (msg as { type?: unknown }).type !== 'string') return;

    switch (msg.type) {
      case 'sandbox-ready':
        // Only the first one is the runtime's, posted before any plugin code
        // ran; the plugin could post another, with a port of its own.
        if (this.ready) return;
        this.ready = true;
        this.listenForActivity(ev.ports?.[0]);
        this.resolveReady();
        return;

      case 'hooks-declared':
        if (this.mode !== 'background' || this.hooksCallable) return;
        this.hooksCallable = true;
        this.resolveHooks(Array.isArray(msg.hooks) ? msg.hooks.filter((h): h is string => typeof h === 'string') : []);
        return;

      case 'init-done':
        this.initialized = true;
        this.hooksCallable = true;
        this.resolveHooks(msg.hooks ?? []);
        if (this.mode === 'slot' && !this.parked) this.iframe.style.visibility = '';
        this.resolveInit({ hooks: msg.hooks, slots: msg.slots, shortcuts: msg.shortcuts ?? [] });
        return;

      case 'props-drawn':
        // A kept frame drew the props it was taken back with: it shows now.
        if (this.mode !== 'slot' || this.parked || !this.remountDrawn || msg.seq !== this.remountDrawn.seq) return;
        this.iframe.style.visibility = '';
        this.remountDrawn.resolve();
        this.remountDrawn = null;
        return;

      case 'slot-error':
        if (this.mode !== 'slot' || this.parked) return;
        console.error(`[plugin-sandbox] "${this.pluginId}" slot "${this.slot}" failed to render: ${typeof msg.error === 'string' ? msg.error.slice(0, 500) : ''}`);
        this.slotErrorCb?.(typeof msg.error === 'string' ? msg.error.slice(0, 500) : '');
        return;

      case 'theme-applied':
        if (this.mode === 'slot') this.iframe.style.colorScheme = msg.dark === true ? 'dark' : 'light';
        return;

      case 'init-error':
        // The loader reports a background frame's failure; nobody waits on a
        // slot frame's init, so say it here or it fails without a trace.
        if (this.mode === 'slot') console.error(`[plugin-sandbox] "${this.pluginId}" slot failed to start: ${msg.error}`);
        this.rejectInit(new Error(msg.error));
        this.rejectHooks(new Error(msg.error));
        return;

      case 'api-request': {
        const { id, method, args } = msg;
        // A kept frame in the lot gets nothing new until it is shown again.
        // At most MAX_HELD_API_REQUESTS wait; one more is refused at once
        // (nothing waiting is dropped, so what runs later keeps its order).
        if (this.parked) {
          if (this.heldApiRequests.length >= MAX_HELD_API_REQUESTS) {
            this.send({ type: 'api-response', id, ok: false, error: PARKED_QUEUE_FULL });
            return;
          }
          this.heldApiRequests.push({ id, method, args });
          return;
        }
        this.answerApiRequest(id, method, args);
        return;
      }

      case 'callback-invoke': {
        const { id, callbackId, args } = msg;
        const fn = this.callbackTable.get(callbackId);
        if (!fn) {
          this.send({ type: 'callback-response', id, ok: false, error: `unknown callback ${callbackId}` });
          return;
        }
        void (async () => {
          try {
            const result = await Promise.resolve(fn(...(args ?? [])));
            // Only send back primitives / plain objects; functions inside
            // results would round-trip but we don't support that yet.
            this.send({ type: 'callback-response', id, ok: true, result });
          } catch (err) {
            this.send({ type: 'callback-response', id, ok: false, error: thrownText(err) });
          }
        })();
        return;
      }

      case 'hook-result': {
        const entry = this.pendingHookInvokes.get(msg.id);
        if (!entry) return;
        this.pendingHookInvokes.delete(msg.id);
        if (msg.ok) entry.resolve(msg.result);
        else entry.reject(new Error(msg.error ?? 'hook error'));
        return;
      }

      case 'slot-should-show-result': {
        const cb = this.pendingShouldShow.get(msg.id);
        if (!cb) return;
        this.pendingShouldShow.delete(msg.id);
        cb(msg.show);
        return;
      }

      case 'frame-escape': {
        if (this.mode !== 'slot' || this.parked) return;
        // A dialog's own frame: the dialog closes as on Escape anywhere in it.
        // Elsewhere it is no key for the page (it would close the message
        // around the frame); a panel the frame is in closes on its own event.
        if (this.iframe.closest('[data-plugin-dialog], [data-plugin-dialog-popover]')) {
          this.iframe.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        } else {
          this.iframe.dispatchEvent(new CustomEvent(FRAME_ESCAPE_EVENT, { bubbles: true, cancelable: true }));
        }
        return;
      }

      case 'slot-resize': {
        // In the lot the frame has nothing to show; it reports its size again when it is taken back.
        if (this.parked) return;
        // The iframe has no intrinsic height - sync it to the content height
        // the sandbox reported, otherwise the wrapper reserves space but the
        // iframe stays at 0px and the slot appears blank. The plugin reports
        // the numbers, so they are clamped to the slot's limit: a slot whose
        // content is 100vh tall would otherwise grow with every resize, and
        // a top banner as tall as the window would push the app off screen.
        const height = clampSlotHeight(msg.height, this.slot);
        if (height === null) return;
        const width = this.inline ? clampSlotWidth(msg.width) : null;
        this.iframe.style.height = `${height}px`;
        // Content taller than the slot's limit scrolls inside the frame, with
        // its scrollbar shown, so every control in it stays in reach.
        if (!this.inline) this.iframe.setAttribute('scrolling', (msg.height as number) > height ? 'yes' : 'auto');
        if (width !== null) this.iframe.style.width = `${width}px`;
        this.slotResizeCb?.(height, width ?? undefined);
        return;
      }

      case 'floating-dropdown-open':
      case 'floating-dropdown-update':
      case 'floating-dropdown-close': {
        if (this.parked) return;
        // The host draws this dropdown in its own DOM, so a malformed message
        // must not crash the app, and the anchor must stay inside the frame.
        const frame = this.iframe.getBoundingClientRect();
        const clean = sanitizeFloatingDropdownMsg(msg, frame.width, frame.height);
        if (clean) this.slotFloatingDropdownCb?.(clean);
        return;
      }

      case 'floating-menu-open':
      case 'floating-menu-close': {
        if (this.parked) return;
        const frame = this.iframe.getBoundingClientRect();
        const clean = sanitizeFloatingMenuMsg(msg, frame.width, frame.height);
        if (clean) this.slotFloatingDropdownCb?.(clean);
        return;
      }
    }
  }

  private answerApiRequest(id: string, method: string, args: unknown[] | undefined): void {
    void (async () => {
      try {
        const result = await dispatchApiCall(this.plugin, method, args ?? [], { privileged: this.privileged, sink: this, eventSink: this, toastSignal: this.toastLifetime.signal, frame: this.mode, frameElement: this.iframe, hookTarget: this });
        this.send({ type: 'api-response', id, ok: true, result });
      } catch (err) {
        // The sandbox recreates an Error from this. Outcomes a plugin
        // handles itself keep their name and code (api-errors.ts).
        this.send({ type: 'api-response', id, ok: false, ...apiErrorFields(err) });
      }
    })();
  }

  /**
   * Input in the frame counts for the idle timeout like input in the host
   * window. The runtime throttles its reports; the session timeout guard
   * throttles again and decides what counts.
   */
  private listenForActivity(port: MessagePort | undefined): void {
    if (!port) return;
    this.activityPort = port;
    port.onmessage = (ev) => {
      if (this.destroyed) return;
      // The plugin's doing, not the user's.
      if (ev.data === 'script-focus') {
        frameTookFocus(this.iframe, this.pluginId);
        return;
      }
      reportFrameActivity();
      // A click or a key in the frame (user-actions.ts); none counts from a frame in the lot.
      if (ev.data === 'acted' && !this.parked) noteUserAction(this.pluginId);
    };
  }

  // ─── Public ─────────────────────────────────────────────────

  /** Whether the frame's hook handlers can be called now (it has run the bundle). */
  get hooksReady(): boolean {
    return this.hooksCallable && !this.destroyed;
  }

  /** Dispatch a hook handler inside the sandbox; resolves with its return value. */
  invokeHook(hookName: string, args: unknown[]): Promise<unknown> {
    if (this.destroyed) return Promise.reject(new Error('sandbox destroyed'));
    // A plugin offering remembered slots is in the registry before its frame
    // has booted; a click on one of its actions waits for it (a message
    // posted before the frame has run the bundle is lost). Its activate()
    // may still be running.
    if (!this.hooksCallable) return this.hooksDeclared.then(() => this.invokeHook(hookName, args));
    const id = uid();
    const p = new Promise<unknown>((resolve, reject) => {
      // The bus gives up on a slow handler, but the entry used to stay here
      // until the iframe answered, which a hung plugin never does.
      const timer = setTimeout(() => {
        if (this.pendingHookInvokes.delete(id)) reject(new Error(`hook ${hookName} got no answer`));
      }, HOOK_INVOKE_TTL_MS);
      this.pendingHookInvokes.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
    });
    try {
      // The open message's view and the like: one JSON copy for every plugin (plain-data.ts).
      const argsJson = this.encodeSharedJson(args);
      this.send(argsJson === null ? { type: 'hook-invoke', id, hookName, args } : { type: 'hook-invoke', id, hookName, args: [], argsJson });
    } catch (err) {
      // Arguments that can't be cloned: fail this call, don't leak it.
      this.pendingHookInvokes.get(id)?.reject(err as Error);
      this.pendingHookInvokes.delete(id);
    }
    return p;
  }

  /** Ask the background instance whether a slot should mount for this context. */
  evaluateShouldShow(slot: SlotName, context: unknown): Promise<boolean> {
    if (this.destroyed) return Promise.resolve(false);
    if (!this.initialized) {
      return this.initPromise.then(() => this.evaluateShouldShow(slot, context), () => false);
    }
    const id = uid();
    const p = new Promise<boolean>((resolve, reject) => {
      // A frame that never answers (busy, hung) would leave the slot waiting
      // and its entry here for ever.
      const timer = setTimeout(() => {
        if (this.pendingShouldShow.delete(id)) reject(new ShouldShowTimeoutError(`"${this.pluginId}" did not answer shouldShow for "${slot}"`));
      }, SHOULD_SHOW_ANSWER_MS);
      this.pendingShouldShow.set(id, (show) => { clearTimeout(timer); resolve(show); });
    });
    // shouldShow only decides; it gets the data, not the host callbacks.
    // Functions can't be posted at all - sending them threw and took the
    // composer or event form down with it. Every slot's context says which
    // device the app is laid out for (a slot's own deviceType prop wins).
    const data = withoutFunctions(context);
    const withDevice = data === null || data === undefined || (typeof data === 'object' && !Array.isArray(data))
      ? { deviceType: pluginDeviceType(useUIStore.getState()), ...(data as Record<string, unknown> | null | undefined) }
      : data;
    const contextJson = this.encodeSharedJson(withDevice);
    this.send(contextJson === null ? { type: 'slot-should-show', id, slot, context: withDevice } : { type: 'slot-should-show', id, slot, context: null, contextJson });
    return p;
  }

  /** Streamed proxy responses and upload progress (see proxy-client.ts). */
  sendStream(msg: StreamChunkMsg | StreamEndMsg | StreamProgressMsg): void {
    if (this.destroyed) return;
    if (msg.type === 'stream-chunk') {
      // Hand the buffer over instead of copying it.
      this.iframe.contentWindow?.postMessage(msg, this.targetOrigin(), [msg.chunk]);
      return;
    }
    this.send(msg);
  }

  /** News of an api.http.eventSource subscription (see event-streams.ts). */
  sendEventStream(msg: EventStreamMsg): void {
    if (this.destroyed) return;
    this.send(msg);
  }

  setLocale(locale: string, regional?: RegionalSnapshot): void {
    if (this.destroyed) return;
    const next = regional ?? snapshotRegionalSettings(locale);
    const locales = tablesFor(localesOf(this.plugin), locale);
    // Before init the frame is not listening yet and the message was lost:
    // a frame started during the change booted in the old language.
    if (this.pendingInit) {
      this.pendingInit.locale = locale;
      this.pendingInit.regional = next;
      this.pendingInit.manifest.locales = locales;
      return;
    }
    this.send({ type: 'locale-change', locale, regional: next, locales });
  }

  /** "No downloads" turned on or off: the frame's runtime refuses saving pictures, or stops. */
  setNoDownloads(noDownloads: boolean): void {
    if (this.destroyed) return;
    // Before init the frame is not listening yet: it boots with this value.
    if (this.pendingInit?.mode === 'slot') {
      this.pendingInit.noDownloads = noDownloads;
      return;
    }
    this.send({ type: 'device-policy', noDownloads });
  }

  /** Push a new resolved theme so the slot iframe re-injects its theme CSS. */
  setTheme(theme: ThemeSnapshot): void {
    if (this.destroyed) return;
    // Before init the frame is not listening yet and the message was lost,
    // so it booted with the theme of the moment it was created.
    if (this.pendingInit?.mode === 'slot') {
      this.pendingInit.theme = theme;
      this.iframe.style.colorScheme = theme.dark ? 'dark' : 'light';
      return;
    }
    // The element's color-scheme follows when the frame has applied the
    // theme (theme-applied). Switching it first left a light document in a
    // dark element for a frame or two: a white flash on every switch to dark.
    this.send({ type: 'theme-change', theme });
  }

  /** Push what api.host.features says now; before init it goes into the init payload. */
  /** The flags of api.host.features that depend on this plugin. */
  ownHostFeatures(): Partial<HostFeaturesView> {
    return { ...assistantFeatures(this.plugin), ...keystoreFeature(this.plugin), ...frameFeatureFlags(this.plugin) };
  }

  setHostFeatures(features: HostFeaturesView): void {
    if (this.destroyed) return;
    if (this.pendingInit) {
      this.pendingInit.hostFeatures = features;
      return;
    }
    this.send({ type: 'host-change', features });
  }

  /** Push the plugin's current settings (see effectiveSettings). */
  setSettings(settings: Record<string, unknown>): void {
    if (this.destroyed) return;
    // Before init: the frame boots with them (a message now would be lost).
    if (this.pendingInit) {
      this.pendingInit.manifest.settings = settings;
      return;
    }
    this.send({ type: 'settings-change', settings });
  }

  /** The admin changed the plugin's settings (config-events.ts). A frame not yet started reads them at boot. */
  sendConfigChange(config: Record<string, unknown>): void {
    if (this.destroyed || this.pendingInit) return;
    this.send({ type: 'config-change', config });
  }

  /** One of the plugin's storage keys changed (storage-events.ts). A frame not yet started reads it at boot. */
  sendStorageChange(key: string, value: unknown, removed: boolean): void {
    if (this.destroyed || this.pendingInit) return;
    this.send({ type: 'storage-change', key, value, removed });
  }

  updateProps(props: Record<string, unknown>): void {
    if (this.destroyed || this.parked) return;
    this.sendProps(props);
  }

  private sendProps(props: Record<string, unknown>, remount?: number): void {
    // Callbacks from the props being replaced are dropped, so the table
    // holds only what the slot can currently reach.
    const fresh = new Map<string, (...args: unknown[]) => unknown>();
    const encoded = encodeCallbacks(props, fresh) as Record<string, unknown>;
    for (const id of this.propCallbackIds) this.callbackTable.delete(id);
    this.propCallbackIds = new Set(fresh.keys());
    for (const [id, fn] of fresh) this.callbackTable.set(id, fn);
    // Before init has gone out the frame has no slot to update, and init
    // would boot it with the callbacks just dropped: send the new props
    // with init instead.
    if (this.pendingInit?.mode === 'slot') {
      this.pendingInit.extraProps = encoded;
      return;
    }
    const propsJson = this.encodeSharedJson(encoded);
    const msg: PropsUpdateMsg = propsJson === null ? { type: 'props-update', props: encoded } : { type: 'props-update', props: {}, propsJson };
    this.send(remount === undefined ? msg : { ...msg, remount });
  }

  /** True while the frame waits in the host's lot of kept frames. */
  get isParked(): boolean {
    return this.parked;
  }

  /**
   * The frame goes into the host's lot of kept frames (frame-keeper.ts): it
   * is hidden, its component is unmounted and its props are dropped. Until
   * reuse() it gets no callbacks of the place it was in, no event streams
   * and no answers to its API calls, and the host ignores its sizes, lists,
   * menus and keys.
   */
  park(): void {
    if (this.destroyed || this.mode !== 'slot' || this.parked) return;
    this.parked = true;
    for (const id of this.propCallbackIds) this.callbackTable.delete(id);
    this.propCallbackIds = new Set();
    this.slotResizeCb = null;
    this.slotFloatingDropdownCb = null;
    this.slotErrorCb = null;
    this.remountDrawn = null;
    closeEventStreamsOf(this);
    this.iframe.style.visibility = 'hidden';
    this.send({ type: 'slot-park' });
  }

  /**
   * A kept frame taken back for a new place: the component mounts afresh
   * with `props`. The frame stays hidden until it has drawn them (its size
   * comes through `onResize` first); the promise resolves then.
   */
  reuse(props: Record<string, unknown>, callbacks: SlotCallbacks): Promise<void> {
    if (this.destroyed) return Promise.reject(new Error('sandbox destroyed'));
    this.parked = false;
    this.slotResizeCb = callbacks.onResize;
    this.slotFloatingDropdownCb = callbacks.onFloatingDropdown ?? null;
    this.slotErrorCb = callbacks.onSlotError ?? null;
    this.iframe.style.visibility = 'hidden';
    const seq = ++this.remountSeq;
    const drawn = new Promise<void>((resolve) => { this.remountDrawn = { seq, resolve }; });
    this.sendProps(props, seq);
    const held = this.heldApiRequests;
    this.heldApiRequests = [];
    for (const r of held) this.answerApiRequest(r.id, r.method, r.args);
    return drawn;
  }

  sendFloatingDropdownEvent(msg: FloatingDropdownSelectMsg | FloatingDropdownHighlightMsg | FloatingDropdownDismissMsg | FloatingMenuSelectMsg | FloatingMenuDismissMsg): void {
    if (this.destroyed) return;
    this.send(msg);
  }

  /** True once destroy() ran. */
  get closed(): boolean {
    return this.destroyed;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.toastLifetime.abort();
    closeEventStreamsOf(this);
    // Whoever waits for init (the loader, calls held back below) stops waiting.
    this.rejectInit(new Error('sandbox destroyed'));
    this.rejectHooks(new Error('sandbox destroyed'));
    liveInstances.delete(this);
    window.removeEventListener('message', this.listener);
    this.activityPort?.close();
    this.activityPort = null;
    this.iframe.remove();
    for (const { reject } of this.pendingHookInvokes.values()) {
      reject(new Error('sandbox destroyed'));
    }
    this.pendingHookInvokes.clear();
    this.pendingShouldShow.clear();
    this.callbackTable.clear();
    this.heldApiRequests = [];
    this.remountDrawn = null;
    this.plainDataChannel.clear();
  }
}

/** What a slot frame tells the page that shows it (createSlotInstance, SandboxInstance.reuse). */
export interface SlotCallbacks {
  onResize: (height: number, width?: number) => void;
  onFloatingDropdown?: (msg: FloatingHostMsg) => void;
  onSlotError?: (error: string) => void;
}

/** Copy of a props object with every function left out. */
export function withoutFunctions(value: unknown, depth = 0): unknown {
  if (depth > 6 || typeof value === 'function') return undefined;
  if (value === null || typeof value !== 'object') return value;
  if (isPlainData(value)) return value;
  if (Array.isArray(value)) return value.map((v) => withoutFunctions(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'function') continue;
    out[k] = withoutFunctions(v, depth + 1);
  }
  return out;
}

let devSandboxWarned = false;
function warnDevSandboxOnce(): void {
  if (devSandboxWarned) return;
  devSandboxWarned = true;
  console.warn('[plugin-sandbox] next dev runs untrusted plugins same-origin (Next needs it for HMR). '
    + 'They can reach the whole app here; test isolation against a production build.');
}

/** API calls a kept (parked) frame may have waiting until it is shown again. */
export const MAX_HELD_API_REQUESTS = 32;
export const PARKED_QUEUE_FULL = `The plugin's frame is parked; at most ${MAX_HELD_API_REQUESTS} calls wait`;

/** How long the background frame has to answer whether a slot shows, once it has started. */
export const SHOULD_SHOW_ANSWER_MS = 5000;

export class ShouldShowTimeoutError extends Error { readonly code = 'should-show-timeout'; }

/** How long the host waits for a hook answer; longer than any bus budget. */
const HOOK_INVOKE_TTL_MS = 11 * 60_000;
/** How long a frame on the plugin origin has, after its document loaded, to say it is ready. */
const FRAME_START_GRACE_MS = 20_000;

function uid(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

// ─── Factory helpers ─────────────────────────────────────────

export function createBackgroundInstance(opts: BackgroundOptions): SandboxInstance {
  const payload: InitPayload = {
    mode: 'background',
    pluginId: opts.plugin.id,
    tier: opts.tier,
    manifest: {
      id: opts.plugin.id,
      version: opts.plugin.version,
      permissions: opts.plugin.permissions,
      settings: effectiveSettings(opts.plugin),
      locales: tablesFor(localesOf(opts.plugin), opts.locale),
      httpOrigins: opts.plugin.httpOrigins,
      frameOrigins: opts.plugin.frameOrigins,
    },
    code: opts.code,
    ...(opts.codeSignatures ? { codeSignatures: opts.codeSignatures } : {}),
    locale: opts.locale,
    regional: opts.regional ?? snapshotRegionalSettings(opts.locale),
    hostFeatures: snapshotHostFeatures(opts.plugin),
  };
  return new SandboxInstance(
    opts.plugin,
    payload,
    opts.hostContainer ?? document.body,
    null,
  );
}

export function createSlotInstance(opts: SlotOptions): SandboxInstance {
  const payload: InitPayload = {
    mode: 'slot',
    pluginId: opts.plugin.id,
    tier: opts.tier,
    slot: opts.slot,
    code: opts.code,
    ...(opts.codeSignatures ? { codeSignatures: opts.codeSignatures } : {}),
    manifest: {
      id: opts.plugin.id,
      version: opts.plugin.version,
      permissions: opts.plugin.permissions,
      settings: effectiveSettings(opts.plugin),
      locales: tablesFor(localesOf(opts.plugin), opts.locale),
      httpOrigins: opts.plugin.httpOrigins,
      frameOrigins: opts.plugin.frameOrigins,
    },
    extraProps: opts.extraProps,
    ...(opts.fill ? { fill: true } : {}),
    ...(opts.parked ? { parked: true } : {}),
    locale: opts.locale,
    regional: opts.regional ?? snapshotRegionalSettings(opts.locale),
    theme: snapshotHostTheme(),
    hostFeatures: snapshotHostFeatures(opts.plugin),
    noDownloads: getStrictestDevices().noDownloads,
  };
  return new SandboxInstance(opts.plugin, payload, opts.hostContainer, opts.onResize, opts.onFloatingDropdown, opts.onSlotError);
}

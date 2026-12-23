// Shared message-protocol types for host ↔ sandbox postMessage RPC.
//
// In production the sandbox iframe is null-origin (`sandbox="allow-scripts"`),
// so postMessage events arrive with `event.origin === "null"`. In development
// the iframe also gets `allow-same-origin` so Next's HMR/dev runtime works;
// `event.origin` is then the host's actual origin. The host pins messages by
// the iframe's `contentWindow` reference in either case. All values crossing
// the boundary must be structured-cloneable: no functions, no DOM nodes, no
// class instances.

import type { SlotName, PluginTier, HostFeaturesView } from '../plugin-types';
import type { ThemeSnapshot } from './host-theme';

/** Resolved presentation/regional settings mirrored into plugin runtimes. */
export interface RegionalSnapshot {
  /** The effective UI language, e.g. 'en', 'de', 'fr'. */
  locale: string;
  /** Resolved BCP-47 tag for date rendering (respects dateLocale override, e.g. 'en-CA' for iso). */
  dateLocale: string;
  /** True for 12-hour clock (AM/PM), false for 24-hour clock. */
  hour12: boolean;
  /** The user's effective time zone, e.g. 'Europe/Berlin'. */
  timeZone: string;
  /** First day of week (0 = Sunday, 1 = Monday, 6 = Saturday). */
  firstDayOfWeek: 0 | 1 | 6;
}

/**
 * A signature as it travels: the algorithm id (lib/pqc/ids.ts) and the signature, base64. A reader
 * takes only the ids it knows and never reads another one as Ed25519.
 */
export interface BundleSignature {
  alg: string;
  signature: string;
  /**
   * What a hybrid signature covers: a statement of the plugin, its version,
   * tier, permissions and bundle hash (bundle-statement.ts). Ed25519
   * signatures cover the code itself and have none.
   */
  statement?: string;
}

/**
 * In both init payloads: the server's signatures for a frame on the plugin origin, one per
 * algorithm the server signs with. The frame takes the one its key (BUNDLE_KEY_META) is for.
 */
export interface SignedCode {
  codeSignatures?: BundleSignature[];
}

/** Initialisation payload for a background-instance iframe (one per plugin). */

export interface BackgroundInit extends SignedCode {
  mode: 'background';
  pluginId: string;
  /**
   * Execution tier. 'privileged' iframes are same-origin (real WebCrypto +
   * IndexedDB); 'untrusted' iframes are null-origin. Decided host-side by
   * `resolvePluginTier`; the sandbox itself does not act on this field.
   */
  tier: PluginTier;
  /** Trimmed manifest visible to the plugin. No host secrets. */
  manifest: {
    id: string;
    version: string;
    permissions: string[];
    settings: Record<string, unknown>;
    locales?: Record<string, Record<string, string>>;
    httpOrigins?: string[];
    frameOrigins?: string[];
  };
  /** UTF-8 plugin bundle source (CommonJS). */
  code: string;
  /** Initial app locale; host pushes updates via 'locale-change'. */
  locale: string;
  /** Resolved presentation/regional preferences (time format, date locale, time zone). */
  regional?: RegionalSnapshot;
  /** Bulwark features that replace plugins (api.host.features); host pushes updates via 'host-change'. */
  hostFeatures?: HostFeaturesView;
}

/** Initialisation payload for a slot-instance iframe (one per slot mount). */
export interface SlotInit extends SignedCode {
  mode: 'slot';
  pluginId: string;
  /** Execution tier (mirrors `BackgroundInit.tier`). */
  tier: PluginTier;
  /** Slot name the iframe should render a component for. */
  slot: SlotName;
  /**
   * The frame fills its panel instead of growing with its content: the
   * plugin's root is as tall as the panel and scrolls inside, so it can pin
   * controls at the bottom (a chat input). Only for panel slots.
   */
  fill?: boolean;
  /**
   * Started ahead of need into the host's lot of kept frames
   * (frame-keeper.ts prewarmFrame): the bundle runs, the component doesn't
   * mount until a `props-update` with `remount`.
   */
  parked?: boolean;
  /** Same bundle code as the background instance. */
  code: string;
  /**
   * Trimmed manifest (mirrors `BackgroundInit.manifest`). Slot iframes get the
   * same fields so `api.plugin.settings` and `httpOrigins` work identically
   * to the background context.
   */
  manifest: {
    id: string;
    version: string;
    permissions: string[];
    settings: Record<string, unknown>;
    locales?: Record<string, Record<string, string>>;
    httpOrigins?: string[];
    frameOrigins?: string[];
  };
  /**
   * Initial props the host passes through from `PluginSlot` `extraProps`.
   * Function values are pre-encoded by the host as
   * `{ __pluginCallback: '<id>' }` markers and rehydrated to stub functions
   * by the runtime; the stubs round-trip to the host via 'callback-invoke'.
   */
  extraProps: Record<string, unknown>;
  locale: string;
  /** Resolved presentation/regional preferences (time format, date locale, time zone). */
  regional?: RegionalSnapshot;
  /**
   * Resolved host theme (colour tokens, font stack, dark flag). The sandbox
   * can't load globals.css/fonts cross-origin, so the runtime replays this as
   * injected CSS + a `.dark` class. Host pushes updates via 'theme-change'.
   */
  theme: ThemeSnapshot;
  /** Mirrors `BackgroundInit.hostFeatures`. */
  hostFeatures?: HostFeaturesView;
  /**
   * "No downloads" (the strictest signed-in account): the runtime refuses
   * the context menu and dragging on pictures in the frame. Host pushes
   * changes via 'device-policy'.
   */
  noDownloads?: boolean;
}

export type InitPayload = BackgroundInit | SlotInit;

// ─── Sandbox → Host messages ─────────────────────────────────

/**
 * The runtime is listening. Carries in `event.ports[0]` the port the runtime
 * reports user input in the frame through, for the host's idle timeout; a
 * message on it means "the user did something here just now".
 */
export interface ReadyMsg { type: 'sandbox-ready'; }

export interface InitDoneMsg {
  type: 'init-done';
  /** Hook names the plugin registered. The host installs proxy handlers. */
  hooks: string[];
  /** Slots the plugin claims. Used by the host to know when a slot is offered. `fill`: a panel slot that fills its panel (see slot-layout.ts). */
  slots: Array<{ name: SlotName; hasShouldShow: boolean; order: number; fill?: boolean; startFolded?: boolean; placeholderHeight?: number }>;
  /**
   * Keyboard shortcuts the plugin declares. The host installs a global
   * keydown listener that dispatches to the `shortcut:<id>` hook when the
   * combo matches. `keys` is a `+`-separated string like "Ctrl+Shift+L".
   */
  shortcuts: Array<{ id: string; keys: string; label: string; category?: string }>;
}

export interface InitErrorMsg { type: 'init-error'; error: string; }

export interface ApiRequestMsg {
  type: 'api-request';
  id: string;
  /** Dotted method path, e.g. "http.post", "storage.get", "admin.getConfig". */
  method: string;
  args: unknown[];
}

/** Sandbox → host: invoke a function the host passed in via `extraProps`. */
export interface CallbackInvokeMsg {
  type: 'callback-invoke';
  /** Round-trip id so the host can return a value if the caller awaits. */
  id: string;
  /** The callback marker id (matches `__pluginCallback`). */
  callbackId: string;
  args: unknown[];
}

/** Host → sandbox: response to a callback-invoke. */
export interface CallbackResponseMsg {
  type: 'callback-response';
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface HookResultMsg {
  type: 'hook-result';
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

/**
 * A slot frame has applied a theme-change. The host sets the iframe element's
 * color-scheme only now, so element and document never disagree (see
 * SandboxInstance.setTheme).
 */
export interface ThemeAppliedMsg { type: 'theme-applied'; dark: boolean; }

export interface SlotResizeMsg {
  type: 'slot-resize';
  height: number;
  /** Natural content width, sent by inline slots (see slot-layout.ts). */
  width?: number;
}

/**
 * Escape pressed inside a slot frame and left alone by the plugin. Keys in a
 * frame never reach the host, so a plugin dialog would not close on it.
 */
export interface FrameEscapeMsg { type: 'frame-escape'; }

/**
 * A background frame has run the bundle: its hook handlers (and shortcuts as
 * `shortcut:<id>`) can be called from now, while activate() may still run.
 */
export interface HooksDeclaredMsg { type: 'hooks-declared'; hooks: string[]; }

/** A kept frame has drawn the props of `props-update` number `seq` (its size went out just before). */
export interface PropsDrawnMsg { type: 'props-drawn'; seq: number; }

/** The plugin's slot component threw while rendering; the frame draws nothing. */
export interface SlotErrorMsg { type: 'slot-error'; error: string; }

export interface SlotShouldShowResultMsg {
  type: 'slot-should-show-result';
  id: string;
  show: boolean;
}

export interface FloatingDropdownRect {
  left: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export interface FloatingDropdownOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface FloatingDropdownOpenMsg {
  type: 'floating-dropdown-open';
  id: string;
  rect: FloatingDropdownRect;
  options: FloatingDropdownOption[];
  multiple?: boolean;
  selectedValues: string[];
  singleValue?: string;
  highlightedIndex: number;
  ariaLabel?: string;
}

export interface FloatingDropdownUpdateMsg {
  type: 'floating-dropdown-update';
  id: string;
  rect?: FloatingDropdownRect;
  options?: FloatingDropdownOption[];
  multiple?: boolean;
  selectedValues?: string[];
  singleValue?: string;
  highlightedIndex?: number;
}

export interface FloatingDropdownCloseMsg {
  type: 'floating-dropdown-close';
  id: string;
}

// ─── Kit Menu drawn by the host ──────────────────────────────
// The kit's Menu (ui-kit/menu.tsx) hands its items to the host, which draws
// them outside the frame (plugin-floating-menu.tsx) and answers with the id
// of the item picked. Only text, an app icon name and flags cross; the host
// checks them (floating-menu-sanitize.ts) and names the plugin in the menu.

export interface FloatingMenuItem {
  /** Answered back in floating-menu-select. */
  id: string;
  kind: 'item' | 'check' | 'radio' | 'separator' | 'header';
  label?: string;
  /** An app icon name, as api.ui.setActions takes. */
  icon?: string;
  /** A second line under the label. */
  hint?: string;
  /** A key combination shown at the row's end, e.g. "Ctrl+Shift+K". */
  shortcut?: string;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
}

export interface FloatingMenuOpenMsg {
  type: 'floating-menu-open';
  id: string;
  /** The trigger's box in the frame. */
  rect: FloatingDropdownRect;
  /** Line the menu up with the trigger's start (default) or end edge. */
  align?: 'start' | 'end';
  /** The menu's accessible name. */
  label?: string;
  items: FloatingMenuItem[];
}

export interface FloatingMenuCloseMsg {
  type: 'floating-menu-close';
  id: string;
}

export interface FloatingMenuSelectMsg {
  type: 'floating-menu-select';
  id: string;
  itemId: string;
}

export interface FloatingMenuDismissMsg {
  type: 'floating-menu-dismiss';
  id: string;
}

export type SandboxToHost =
  | ReadyMsg
  | InitDoneMsg
  | InitErrorMsg
  | ApiRequestMsg
  | CallbackInvokeMsg
  | HookResultMsg
  | SlotResizeMsg
  | FrameEscapeMsg
  | SlotErrorMsg
  | PropsDrawnMsg
  | HooksDeclaredMsg
  | ThemeAppliedMsg
  | SlotShouldShowResultMsg
  | FloatingDropdownOpenMsg
  | FloatingDropdownUpdateMsg
  | FloatingDropdownCloseMsg
  | FloatingMenuOpenMsg
  | FloatingMenuCloseMsg;

// ─── Host → Sandbox messages ─────────────────────────────────

export interface InitMsg { type: 'init'; payload: InitPayload; }

export interface ApiResponseMsg {
  type: 'api-response';
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
  /** For an error a plugin tells apart: its name and code (api-errors.ts). */
  errorName?: string;
  errorCode?: string;
}

export interface HookInvokeMsg {
  type: 'hook-invoke';
  id: string;
  hookName: string;
  args: unknown[];
  /** The arguments as JSON in place of `args`: one copy shared by every plugin (plain-data.ts). */
  argsJson?: string;
}

export interface LocaleChangeMsg {
  type: 'locale-change';
  locale: string;
  regional?: RegionalSnapshot;
  /** The plugin's tables for the new locale (init carries only the current ones). */
  locales?: Record<string, Record<string, string>>;
}

/** Host → sandbox: the resolved theme changed; re-inject the slot's theme CSS. */
export interface ThemeChangeMsg { type: 'theme-change'; theme: ThemeSnapshot; }

/** "No downloads" turned on or off while a slot frame runs (SlotInit.noDownloads). */
export interface DevicePolicyMsg { type: 'device-policy'; noDownloads: boolean; }

/** Host → sandbox: the user changed this plugin's settings. */
export interface SettingsChangeMsg { type: 'settings-change'; settings: Record<string, unknown>; }

/**
 * Host → sandbox: one of the plugin's storage keys changed (api.storage.onChange),
 * in this tab, another tab or another browser of the account. `value` is the
 * new value, null with `removed` when the key went.
 */
export interface StorageChangeMsg { type: 'storage-change'; key: string; value: unknown; removed: boolean; }

/**
 * Host → sandbox: the administrator changed the plugin's settings
 * (api.config.onChange). `config` is what plugin.getConfig returns now:
 * the settings any user may read, never secrets.
 */
export interface ConfigChangeMsg { type: 'config-change'; config: Record<string, unknown>; }

/** Host → sandbox: a Bulwark feature that replaces plugins was turned on or off. */
export interface HostChangeMsg { type: 'host-change'; features: HostFeaturesView; }

/**
 * New props for a slot frame. With `remount`, a kept frame taken back for a
 * new place (frame-keeper.ts): the component mounts afresh with these props,
 * and the frame answers `props-drawn` with the same number once it has.
 */
export interface PropsUpdateMsg {
  type: 'props-update';
  props: Record<string, unknown>;
  /** The props as JSON in place of `props`: one copy shared by every frame they go to (plain-data.ts). */
  propsJson?: string;
  remount?: number;
}

/**
 * A slot frame goes into the host's lot of kept frames: the runtime unmounts
 * the component and drops its props until a `props-update` with `remount`.
 */
export interface SlotParkMsg { type: 'slot-park'; }

export interface SlotShouldShowMsg {
  type: 'slot-should-show';
  id: string;
  slot: SlotName;
  context: unknown;
  /** The context as JSON in place of `context` (plain-data.ts). */
  contextJson?: string;
}

/** Host → sandbox: a piece of a streamed api.proxy.fetch response. */
export interface StreamChunkMsg { type: 'stream-chunk'; streamId: string; chunk: ArrayBuffer; }
/** Host → sandbox: a streamed response ended (error set when it broke off). */
export interface StreamEndMsg { type: 'stream-end'; streamId: string; error?: string; }
/** Host → sandbox: upload progress of an api.proxy.fetch request. */
export interface StreamProgressMsg { type: 'stream-progress'; streamId: string; loaded: number; total: number; }

/**
 * Host → sandbox: news of an api.http.eventSource subscription: the
 * connection stands, an event arrived, or the connection failed (`closed`:
 * for good; else the host is reconnecting).
 */
export interface EventStreamMsg {
  type: 'event-stream';
  streamId: string;
  event:
    | { kind: 'open' }
    | { kind: 'event'; type: string; data: string; lastEventId: string }
    | { kind: 'error'; message: string; status?: number; closed: boolean };
}

export interface FloatingDropdownSelectMsg {
  type: 'floating-dropdown-select';
  id: string;
  option: FloatingDropdownOption;
}

export interface FloatingDropdownHighlightMsg {
  type: 'floating-dropdown-highlight';
  id: string;
  index: number;
}

export interface FloatingDropdownDismissMsg {
  type: 'floating-dropdown-dismiss';
  id: string;
}

export type HostToSandbox =
  | InitMsg
  | StreamChunkMsg
  | StreamEndMsg
  | StreamProgressMsg
  | EventStreamMsg
  | ApiResponseMsg
  | CallbackResponseMsg
  | HookInvokeMsg
  | LocaleChangeMsg
  | ThemeChangeMsg
  | DevicePolicyMsg
  | SettingsChangeMsg
  | StorageChangeMsg
  | ConfigChangeMsg
  | HostChangeMsg
  | PropsUpdateMsg
  | SlotParkMsg
  | SlotShouldShowMsg
  | FloatingDropdownSelectMsg
  | FloatingDropdownHighlightMsg
  | FloatingDropdownDismissMsg
  | FloatingMenuSelectMsg
  | FloatingMenuDismissMsg;

// ─── Constants ───────────────────────────────────────────────

/** Path used for the untrusted (null-origin) sandbox iframe `src`. Matched in
 * `proxy.ts` for CSP. */
export const SANDBOX_PATH = '/plugin-sandbox';

/**
 * Marks a hand-made host message in tests (lib/__tests__/helpers/host-message.ts).
 * The runtime reads it only while NODE_ENV is "test"; the sandbox build
 * defines NODE_ENV as "production", so a shipped frame never does.
 */
export const TEST_HOST_MESSAGE = Symbol.for('bulwark.test.host-message');

/**
 * Path used for the privileged (same-origin) sandbox iframe `src`. A distinct
 * route so the iframe gets `allow-same-origin` (real WebCrypto + IndexedDB)
 * while keeping the same CSP relaxations as the untrusted sandbox. Matched in
 * `proxy.ts`. Serves the same document (sandbox-document.ts).
 */
export const SANDBOX_PRIVILEGED_PATH = '/plugin-sandbox-privileged';

/**
 * `<meta name>` of the sandbox document that names the webmail's origin when
 * the document is served on the plugin origin (frame-origin.ts). proxy.ts
 * hands it to the route in the request header of the same name.
 */
export const HOST_ORIGIN_META = 'bulwark-host-origin';
export const HOST_ORIGIN_HEADER = 'x-plugin-host-origin';

/**
 * A frame on the plugin origin does not take its code on trust from the page
 * that frames it: that page is what the separate origin is there to keep out,
 * and a script on it could otherwise hand a new frame a bundle of its own.
 * The frame runs a bundle only with the server's signature for a privileged
 * frame, which the server makes for privileged plugins alone, and it checks
 * that against the key the server wrote into its own document.
 *
 * `mldsa65-ed25519` signs the code under the context
 * SIGNATURE_CONTEXTS.privilegedFrameBundle (lib/pqc/ids.ts). `ed25519`, from
 * a server without the hybrid key, signs this prefix and the code.
 */
export const FRAME_BUNDLE_SIGNATURE_PREFIX = 'bulwark-privileged-frame-bundle-v1\n';
/**
 * `<meta name>` of the sandbox document with the key a privileged frame checks
 * against, as JSON `{ "alg", "publicKey" }` (raw key, base64): the hybrid key
 * when the server has one, else the Ed25519 key.
 */
export const BUNDLE_KEY_META = 'bulwark-bundle-key';
/** Response header of the bundle route with the Ed25519 frame signature (base64), for frames of older versions. */
export const FRAME_SIGNATURE_HEADER = 'X-Bundle-Frame-Signature';

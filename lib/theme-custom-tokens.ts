// Per-theme custom colour token overrides.
//
// Users can override colour tokens (such as primary accent, surfaces, text,
// borders or status colours) for any active theme — including Bulwark's
// default theme — separately for light and dark mode. Overrides compile into
// standard `:root` / `.dark` custom properties appended after the theme's own
// stylesheet so they win cascade order and stay cached for zero-flash boot.

import { getLuminance, parseColor } from './color-transform';

export type CustomTokenVariant = 'light' | 'dark';

export interface CustomThemeTokens {
  light?: Record<string, string>;
  dark?: Record<string, string>;
}

export type CustomTokensByTheme = Record<string, CustomThemeTokens>;

/** Storage key used when overriding tokens on Bulwark's default theme (activeThemeId === null). */
export const DEFAULT_THEME_TOKEN_KEY = 'default';

export const themeTokenKey = (themeId: string | null | undefined): string =>
  themeId || DEFAULT_THEME_TOKEN_KEY;

export interface CustomizableTokenSpec {
  /** Token name without the `--color-` prefix (e.g. `primary`, `background`). */
  token: string;
  /** Group key for the Settings UI. */
  group: 'accent' | 'surfaces' | 'text' | 'status';
  /** Translation key suffix under `settings.themes.custom_tokens.tokens`. */
  labelKey: string;
}

export const CUSTOMIZABLE_TOKENS: readonly CustomizableTokenSpec[] = [
  { token: 'primary', group: 'accent', labelKey: 'primary' },
  { token: 'selection', group: 'accent', labelKey: 'selection' },
  { token: 'unread', group: 'accent', labelKey: 'unread' },
  { token: 'background', group: 'surfaces', labelKey: 'background' },
  { token: 'sidebar', group: 'surfaces', labelKey: 'sidebar' },
  { token: 'card', group: 'surfaces', labelKey: 'card' },
  { token: 'foreground', group: 'text', labelKey: 'foreground' },
  { token: 'muted-foreground', group: 'text', labelKey: 'muted_foreground' },
  { token: 'border', group: 'status', labelKey: 'border' },
  { token: 'input', group: 'status', labelKey: 'input' },
  { token: 'destructive', group: 'status', labelKey: 'destructive' },
  { token: 'success', group: 'status', labelKey: 'success' },
  { token: 'warning', group: 'status', labelKey: 'warning' },
  { token: 'info', group: 'status', labelKey: 'info' },
];

const SAFE_TOKEN_RE = /^[a-z][a-z0-9-]{0,63}$/;
const HEX3_RE = /^#([0-9a-f]{3})$/i;
const HEX6_RE = /^#([0-9a-f]{6})$/i;

export function isValidCustomTokenKey(key: string): boolean {
  return SAFE_TOKEN_RE.test(key);
}

/** Normalise `#rgb` or `#rrggbb` to lowercase `#rrggbb`, or return null if invalid. */
export function normalizeHexColor(value: string): string | null {
  const s = value.trim();
  const m6 = HEX6_RE.exec(s);
  if (m6) return `#${m6[1].toLowerCase()}`;
  const m3 = HEX3_RE.exec(s);
  if (m3) {
    const [r, g, b] = m3[1].toLowerCase();
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return null;
}

/** Keep the usual dark slate for light fills, switching to black when needed for AA. */
export function pickContrastingForeground(bgHex: string): string {
  const rgb = parseColor(bgHex);
  if (!rgb) return '#ffffff';
  const bgLum = getLuminance(rgb.r, rgb.g, rgb.b);
  const darkLum = getLuminance(15, 23, 42);
  const contrastWhite = (1.0 + 0.05) / (bgLum + 0.05);
  const contrastDark = (Math.max(bgLum, darkLum) + 0.05) / (Math.min(bgLum, darkLum) + 0.05);
  if (contrastWhite >= 4.5) return '#ffffff';
  return contrastDark >= 4.5 ? '#0f172a' : '#000000';
}

const AUTO_PAIR_MAP: ReadonlyArray<readonly [base: string, fg: string]> = [
  ['primary', 'primary-foreground'],
  ['destructive', 'destructive-foreground'],
  ['success', 'success-foreground'],
  ['warning', 'warning-foreground'],
  ['info', 'info-foreground'],
  ['selection', 'selection-foreground'],
];

function expandVariantOverrides(raw: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (!isValidCustomTokenKey(key)) continue;
    const hex = normalizeHexColor(val);
    if (hex) clean[key] = hex;
  }

  const out: Record<string, string> = { ...clean };

  // Keep button and badge labels readable when the user changes a fill colour.
  for (const [base, fg] of AUTO_PAIR_MAP) {
    if (clean[base] && !clean[fg]) {
      out[fg] = pickContrastingForeground(clean[base]);
    }
  }

  // Keep focus rings and unread markers aligned with a custom accent unless overridden.
  if (clean.primary) {
    if (!clean.ring) out.ring = clean.primary;
    if (!clean.unread) out.unread = clean.primary;
  }

  // Keep card/popover/sidebar foreground aligned with a custom foreground unless overridden.
  if (clean.foreground) {
    for (const alias of ['card-foreground', 'popover-foreground', 'sidebar-foreground', 'secondary-foreground']) {
      if (!clean[alias]) out[alias] = clean.foreground;
    }
  }

  // Keep popover in step with card when the user overrides card.
  if (clean.card && !clean.popover) {
    out.popover = clean.card;
  }

  return out;
}

function emitBlock(selector: string, map: Record<string, string> | undefined): string {
  if (!map) return '';
  const expanded = expandVariantOverrides(map);
  const entries = Object.entries(expanded);
  if (entries.length === 0) return '';
  const lines = entries.map(([k, v]) => `  --color-${k}: ${v};`);
  return `${selector} {\n${lines.join('\n')}\n}`;
}

/** Light overrides follow the base dark rules, so they must exclude dark windows. */
export function compileCustomTokensCSS(overrides: CustomThemeTokens | undefined): string {
  if (!overrides) return '';
  const blocks = [
    emitBlock(':root:not(.dark)', overrides.light),
    emitBlock('.dark', overrides.dark),
  ].filter(Boolean);
  return blocks.join('\n\n');
}

/** Append compiled custom token overrides after a theme's base CSS. */
export function mergeThemeWithCustomTokens(baseCSS: string, overrides: CustomThemeTokens | undefined): string {
  const customCSS = compileCustomTokensCSS(overrides);
  if (!customCSS) return baseCSS;
  if (!baseCSS.trim()) return customCSS;
  return `${baseCSS}\n\n/* custom token overrides */\n${customCSS}`;
}

/** Count how many explicit overrides are set for a theme (optionally for one variant). */
export function countCustomTokens(overrides: CustomThemeTokens | undefined, variant?: CustomTokenVariant): number {
  if (!overrides) return 0;
  if (variant) return Object.keys(overrides[variant] ?? {}).length;
  return Object.keys(overrides.light ?? {}).length + Object.keys(overrides.dark ?? {}).length;
}

/** Sanitize a persisted `customTokens` map, dropping malformed keys or colours. */
export function sanitizeCustomTokensMap(raw: unknown): CustomTokensByTheme {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: CustomTokensByTheme = {};
  for (const [themeId, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!themeId || themeId.length > 200 || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const cleaned: CustomThemeTokens = {};
    for (const mode of ['light', 'dark'] as const) {
      const m = (entry as Record<string, unknown>)[mode];
      if (!m || typeof m !== 'object' || Array.isArray(m)) continue;
      const modeOut: Record<string, string> = {};
      for (const [k, v] of Object.entries(m as Record<string, unknown>)) {
        if (typeof v !== 'string' || !isValidCustomTokenKey(k)) continue;
        const hex = normalizeHexColor(v);
        if (hex) modeOut[k] = hex;
      }
      if (Object.keys(modeOut).length > 0) cleaned[mode] = modeOut;
    }
    if (cleaned.light || cleaned.dark) out[themeId] = cleaned;
  }
  return out;
}

/** Convert any computed CSS colour string (rgb/rgba/hex) into `#rrggbb` for the colour picker. */
export function cssColorToHex(value: string): string | null {
  // The CSS build can write rgba() as #rgba or #rrggbbaa. The picker
  // displays the RGB channels in all three cases.
  const color = value.trim();
  const hex = normalizeHexColor(
    /^#[0-9a-f]{4}$/i.test(color) ? color.slice(0, 4)
      : /^#[0-9a-f]{8}$/i.test(color) ? color.slice(0, 7)
        : color,
  );
  if (hex) return hex;
  const parsed = parseColor(value);
  if (!parsed) return null;
  const toHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${toHex(parsed.r)}${toHex(parsed.g)}${toHex(parsed.b)}`;
}

/**
 * Font files the admin lists for themes (#1277), as the admin set them
 * (Branding > Fonts, or THEME_FONTS). Theme CSS can't load a font: the theme
 * sanitizer drops every url(). So the server writes the @font-face rules for
 * these files into the page's <head>, and a theme only names the family.
 *
 * Only files on this site are listed: a path, no host. The page's font-src
 * allows them, and no theme or admin setting makes the browser fetch a font
 * from somewhere else.
 */

import { cssUrl } from '@/lib/login-backdrop';

export interface ThemeFontFace {
  /** The family name a theme uses, e.g. in --font-sans. */
  family: string;
  /** A path on this site, e.g. /brand/fonts/source-sans-3.woff2. */
  src: string;
  /** A weight or a range for a variable font: "400", "100 900", "bold". */
  weight?: string;
  style?: 'normal' | 'italic' | 'oblique';
  /** Code points the file covers, e.g. "U+0000-00FF, U+0131". */
  unicodeRange?: string;
}

/** More faces than any brand needs, and a bound on the CSS in every page. */
export const MAX_THEME_FONT_FACES = 50;

const MAX_FAMILY_LENGTH = 100;
const MAX_SRC_LENGTH = 500;
const MAX_UNICODE_RANGE_LENGTH = 500;

// Letters, digits, spaces and a few marks family names use. No quotes or
// backslashes, so the name can't end the CSS string it is written into.
const FAMILY_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._&+-]*$/u;

// A path on this site: one leading slash (two would be another host), then
// URL-safe characters only, and an optional query for a cache-busting version.
const SRC_RE = /^\/(?!\/)[A-Za-z0-9._~!$&'*+,;=:@%/-]+(\?[A-Za-z0-9._~!$&'*+,;=:@%/?-]*)?$/;

const FORMATS: Record<string, string> = {
  woff2: 'woff2',
  woff: 'woff',
  ttf: 'truetype',
  otf: 'opentype',
};

const WEIGHT_KEYWORDS = new Set(['normal', 'bold']);
const STYLES = new Set(['normal', 'italic', 'oblique']);
const UNICODE_RANGE_RE = /^U\+[0-9A-F?]{1,6}(-[0-9A-F]{1,6})?(\s*,\s*U\+[0-9A-F?]{1,6}(-[0-9A-F]{1,6})?)*$/i;

function isWeightNumber(raw: string): boolean {
  if (!/^\d{1,4}$/.test(raw)) return false;
  const n = Number(raw);
  return n >= 1 && n <= 1000;
}

function validWeight(raw: string): boolean {
  if (WEIGHT_KEYWORDS.has(raw)) return true;
  const parts = raw.split(/\s+/);
  if (parts.length > 2 || !parts.every(isWeightNumber)) return false;
  return parts.length === 1 || Number(parts[0]) <= Number(parts[1]);
}

/** The font format of a file, from its extension; null for anything else. */
export function themeFontFormat(src: string): string | null {
  const path = src.split('?')[0].toLowerCase();
  const ext = path.slice(path.lastIndexOf('.') + 1);
  return FORMATS[ext] ?? null;
}

/**
 * The face as it is stored, or the reason it can't be used. Text fields are
 * trimmed; empty optional fields are left out.
 */
export function checkThemeFontFace(raw: unknown): { face: ThemeFontFace } | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'Each font needs a family and a file.' };
  const entry = raw as Record<string, unknown>;
  const text = (key: string) => (typeof entry[key] === 'string' ? (entry[key] as string).trim() : '');

  const family = text('family');
  if (!family) return { error: 'A font has no family name.' };
  if (family.length > MAX_FAMILY_LENGTH || !FAMILY_RE.test(family)) {
    return { error: `"${family.slice(0, MAX_FAMILY_LENGTH)}" can't be used as a family name. Use letters, digits, spaces, dots and dashes.` };
  }

  const src = text('src');
  if (!src) return { error: `The font "${family}" has no file.` };
  if (src.length > MAX_SRC_LENGTH || !SRC_RE.test(src)) {
    return { error: `${src.slice(0, MAX_SRC_LENGTH)} is not a path on this site. Use a path like /fonts/brand.woff2, with no host.` };
  }
  if (!themeFontFormat(src)) {
    return { error: `${src} is not a font file. Use .woff2, .woff, .ttf or .otf.` };
  }

  const face: ThemeFontFace = { family, src };

  const weight = text('weight').toLowerCase().replace(/\s+/g, ' ');
  if (weight) {
    if (!validWeight(weight)) return { error: `"${weight}" is not a font weight. Use a number from 1 to 1000, a range like 100 900, normal or bold.` };
    face.weight = weight;
  }

  const style = text('style').toLowerCase();
  if (style) {
    if (!STYLES.has(style)) return { error: `"${style}" is not a font style. Use normal, italic or oblique.` };
    face.style = style as ThemeFontFace['style'];
  }

  const unicodeRange = text('unicodeRange').replace(/\s+/g, ' ');
  if (unicodeRange) {
    if (unicodeRange.length > MAX_UNICODE_RANGE_LENGTH || !UNICODE_RANGE_RE.test(unicodeRange)) {
      return { error: `"${unicodeRange.slice(0, 80)}" is not a Unicode range. Use a list like U+0000-00FF, U+0131.` };
    }
    face.unicodeRange = unicodeRange.toUpperCase();
  }

  return { face };
}

/**
 * The stored list, or the first reason it can't be stored. For a save from the
 * dashboard: a font that would be dropped silently is an error there.
 */
export function checkThemeFonts(raw: unknown): { faces: ThemeFontFace[] } | { error: string } {
  if (raw === null || raw === undefined || raw === '') return { faces: [] };
  if (!Array.isArray(raw)) return { error: 'themeFonts must be a list of fonts.' };
  if (raw.length > MAX_THEME_FONT_FACES) return { error: `List at most ${MAX_THEME_FONT_FACES} font files.` };
  const faces: ThemeFontFace[] = [];
  for (const entry of raw) {
    const checked = checkThemeFontFace(entry);
    if ('error' in checked) return checked;
    faces.push(checked.face);
  }
  return { faces };
}

/**
 * The usable faces of a stored or environment value. An entry that isn't
 * usable is left out, so one typo in THEME_FONTS costs that face, not all.
 */
export function parseThemeFonts(raw: unknown): ThemeFontFace[] {
  if (!Array.isArray(raw)) return [];
  const faces: ThemeFontFace[] = [];
  for (const entry of raw.slice(0, MAX_THEME_FONT_FACES)) {
    const checked = checkThemeFontFace(entry);
    if ('face' in checked) faces.push(checked.face);
  }
  return faces;
}

/**
 * The @font-face rules for the faces, one per file. `withBase` adds the base
 * path of a sub-path install. font-display: swap shows the text in the
 * fallback font until the file has loaded, rather than none at all.
 */
export function themeFontsCss(faces: ThemeFontFace[], withBase: (path: string) => string = (p) => p): string {
  return faces.map((face) => {
    const format = themeFontFormat(face.src);
    const declarations = [
      `font-family:"${face.family}"`,
      `src:${cssUrl(withBase(face.src))}${format ? ` format("${format}")` : ''}`,
      `font-weight:${face.weight ?? 'normal'}`,
      `font-style:${face.style ?? 'normal'}`,
      'font-display:swap',
    ];
    if (face.unicodeRange) declarations.push(`unicode-range:${face.unicodeRange}`);
    return `@font-face{${declarations.join(';')}}`;
  }).join('\n');
}

/** A face as the dashboard edits it: every field as typed. */
export interface ThemeFontRow {
  family: string;
  src: string;
  weight: string;
  style: string;
  unicodeRange: string;
}

export const EMPTY_THEME_FONT_ROW: ThemeFontRow = { family: '', src: '', weight: '', style: '', unicodeRange: '' };

/** The rows for a stored value, unusable entries included, so the admin sees and fixes them. */
export function themeFontRows(raw: unknown): ThemeFontRow[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => {
    const e = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
    const text = (key: keyof ThemeFontRow) => (typeof e[key] === 'string' ? (e[key] as string) : '');
    return { family: text('family'), src: text('src'), weight: text('weight'), style: text('style'), unicodeRange: text('unicodeRange') };
  });
}

/** The value to save for the rows: a row left entirely empty is no font. */
export function themeFontsFromRows(rows: ThemeFontRow[]): Record<string, string>[] {
  return rows
    .filter((row) => Object.values(row).some((v) => v.trim()))
    .map((row) => {
      const out: Record<string, string> = { family: row.family.trim(), src: row.src.trim() };
      for (const key of ['weight', 'style', 'unicodeRange'] as const) {
        if (row[key].trim()) out[key] = row[key].trim();
      }
      return out;
    });
}

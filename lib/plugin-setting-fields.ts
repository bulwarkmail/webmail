// The fields a plugin declares for its settings form, the user's
// (`settingsSchema`) and the admin's (`configSchema`): reading them, deciding
// which show, and checking values. Shared by both forms and by the manifest
// check, so the form, the store and the install check agree.

import type { SettingFieldSchema, SettingOption, SettingValueMatch } from './plugin-types';
import { looksLikeEmailAddress } from './validation';
import { MAX_PATTERN_LENGTH, compilePluginPattern, type PluginPattern } from './plugin-pattern';

/** A field of either form; the admin's may leave out `default`. */
export type PluginField = Omit<SettingFieldSchema, 'default'> & { default?: unknown };

export const FIELD_TYPES = ['boolean', 'string', 'number', 'select', 'secret', 'list'] as const;
export const LIST_ITEM_KINDS = ['text', 'email', 'domain'] as const;

/** Most entries a list keeps, and the longest entry. */
export const MAX_LIST_ENTRIES = 500;
export const MAX_LIST_ENTRY_LENGTH = 500;

/** The options of a select field as value and label (the label is the value when none is given). */
export function selectOptions(field: Pick<PluginField, 'options'>): { value: string; label: string }[] {
  if (!Array.isArray(field.options)) return [];
  return field.options.flatMap((option: SettingOption) => {
    if (typeof option === 'string') return [{ value: option, label: option }];
    if (option && typeof option === 'object' && typeof option.value === 'string') {
      return [{ value: option.value, label: typeof option.label === 'string' && option.label ? option.label : option.value }];
    }
    return [];
  });
}

/** The values a select field accepts. */
export function selectValues(field: Pick<PluginField, 'options'>): string[] {
  return selectOptions(field).map((option) => option.value);
}

/** The field's help as text and link, or null. */
export function fieldHelp(field: Pick<PluginField, 'help'>): { text?: string; url?: string } | null {
  const help = field.help;
  if (typeof help === 'string') return help.trim() ? { text: help } : null;
  if (!help || typeof help !== 'object') return null;
  const text = typeof help.text === 'string' && help.text.trim() ? help.text : undefined;
  const url = typeof help.url === 'string' && isHelpUrl(help.url) ? help.url : undefined;
  return text || url ? { text, url } : null;
}

/** Help links open in a new tab, so only https (or http on a local name) is taken. */
export function isHelpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || (parsed.protocol === 'http:' && parsed.hostname === 'localhost');
  } catch {
    return false;
  }
}

function matches(value: unknown, want: SettingValueMatch): boolean {
  const wanted = Array.isArray(want) ? want : [want];
  if (Array.isArray(value)) return value.some((v) => wanted.includes(v as never));
  return wanted.includes(value as never);
}

/**
 * Whether a field shows with these values: each field its `visibleWhen`
 * names holds the given value, and is shown itself (a field under a hidden
 * one hides with it).
 */
export function isFieldShown(key: string, schema: Record<string, PluginField>, values: Record<string, unknown>, seen: Set<string> = new Set()): boolean {
  const field = schema[key];
  if (!field?.visibleWhen) return true;
  if (seen.has(key)) return true;
  seen.add(key);
  for (const [other, want] of Object.entries(field.visibleWhen)) {
    if (!schema[other]) continue;
    if (!matches(values[other], want)) return false;
    if (!isFieldShown(other, schema, values, seen)) return false;
  }
  return true;
}

/** The fields in groups, in the order the manifest declares them; ungrouped fields form a group without a heading. */
export function groupFields(schema: Record<string, PluginField>): { group: string | null; keys: string[] }[] {
  const groups: { group: string | null; keys: string[] }[] = [];
  for (const [key, field] of Object.entries(schema)) {
    const name = typeof field.group === 'string' && field.group.trim() ? field.group : null;
    const existing = groups.find((g) => g.group === name);
    if (existing) existing.keys.push(key);
    else groups.push({ group: name, keys: [key] });
  }
  return groups;
}

// ─── Values ───────────────────────────────────────────────────

// Labels in their own script, combining marks included (भारत), or as xn--.
const DOMAIN_RE = /^(?=.{1,253}$)(?:\*\.)?(?:[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}-]{0,61}[\p{L}\p{M}\p{N}])?\.)+(?:xn--[a-z0-9-]{0,58}[a-z0-9]|\p{L}[\p{L}\p{M}]{1,62})$/iu;

/** One list entry as it is stored: trimmed, and lower case for addresses and domains (a leading @ dropped from a domain). */
export function tidyListEntry(field: Pick<PluginField, 'items'>, entry: string): string {
  const text = entry.trim();
  if (field.items === 'email') return text.toLowerCase();
  if (field.items === 'domain') return text.replace(/^@/, '').replace(/\.$/, '').toLowerCase();
  return text;
}

/** A stored list value: a list of strings, or text with one entry per comma, semicolon or line (a field that was a text field before). */
export function listValue(field: Pick<PluginField, 'items'>, value: unknown): string[] | null {
  let raw: unknown[];
  if (Array.isArray(value)) raw = value;
  else if (typeof value === 'string') raw = value.split(/[,;\n]+/);
  else return null;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const entry = tidyListEntry(field, item);
    if (!entry || entry.length > MAX_LIST_ENTRY_LENGTH || out.includes(entry)) continue;
    out.push(entry);
    if (out.length >= MAX_LIST_ENTRIES) break;
  }
  return out;
}

/**
 * The field's pattern as a whole-text test, or null when it has none or it
 * can't be used. The pattern comes from the plugin: it runs in linear time
 * (lib/plugin-pattern.ts), never on the native backtracking engine.
 */
export function fieldPattern(field: Pick<PluginField, 'pattern'>): PluginPattern | null {
  return compilePluginPattern(field.pattern);
}

/** Why a value can't be saved. The form words it (plugin_fields.error_*). */
export type FieldProblem =
  | { code: 'required' }
  | { code: 'required_list' }
  | { code: 'number'; min?: number; max?: number }
  | { code: 'step'; step: number }
  | { code: 'pattern'; entry?: string }
  | { code: 'email'; entry: string }
  | { code: 'domain'; entry: string };

/** What is wrong with one list entry, or null. */
export function listEntryProblem(field: PluginField, entry: string): FieldProblem | null {
  if (field.items === 'email' && !looksLikeEmailAddress(entry)) return { code: 'email', entry };
  if (field.items === 'domain' && !DOMAIN_RE.test(entry)) return { code: 'domain', entry };
  const pattern = fieldPattern(field);
  if (pattern && !pattern.test(entry)) return { code: 'pattern', entry };
  return null;
}

/**
 * What is wrong with a value, or null when it can be saved. A number field
 * gets the typed text (or a number); empty text in an optional string field
 * is fine.
 */
export function fieldProblem(field: PluginField, value: unknown): FieldProblem | null {
  switch (field.type) {
    case 'string':
    case 'secret': {
      const text = typeof value === 'string' ? value : '';
      if (!text.trim()) return field.required ? { code: 'required' } : null;
      const pattern = field.type === 'string' ? fieldPattern(field) : null;
      if (pattern && !pattern.test(text.trim())) return { code: 'pattern' };
      return null;
    }
    case 'number': {
      const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
      const bounds = { ...(field.min !== undefined ? { min: field.min } : {}), ...(field.max !== undefined ? { max: field.max } : {}) };
      if (!text) return field.required ? { code: 'number', ...bounds } : null;
      const n = Number(text.replace(',', '.'));
      if (!Number.isFinite(n)) return { code: 'number', ...bounds };
      if ((field.min !== undefined && n < field.min) || (field.max !== undefined && n > field.max)) return { code: 'number', ...bounds };
      if (field.step !== undefined && field.step > 0) {
        const base = field.min ?? 0;
        const steps = (n - base) / field.step;
        if (Math.abs(steps - Math.round(steps)) > 1e-9) return { code: 'step', step: field.step };
      }
      return null;
    }
    case 'list': {
      const list = Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
      if (list.length === 0) return field.required ? { code: 'required_list' } : null;
      for (const entry of list) {
        const problem = listEntryProblem(field, entry);
        if (problem) return problem;
      }
      return null;
    }
    default:
      return null;
  }
}

/**
 * `settings` without the values of the schema's `secret` fields: what may
 * leave this browser through Settings Sync. A user's secret (an API key, a
 * password for a service the plugin talks to) stays in the browser it was
 * typed in.
 */
export function settingsWithoutSecrets(
  schema: Record<string, Pick<PluginField, 'type'>> | undefined,
  settings: Record<string, unknown>,
): Record<string, unknown> {
  if (!schema) return settings;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(settings)) {
    if (schema[key]?.type !== 'secret') out[key] = value;
  }
  return out;
}

/** A number field's typed text as a number (a decimal comma is taken), or null. */
export function parseNumber(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const n = Number(trimmed.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

// ─── Manifest check ───────────────────────────────────────────

function isMatchValue(v: unknown): boolean {
  return typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));
}

/**
 * Checks the optional properties of one field, the same for `settingsSchema`
 * and `configSchema`. Problems go into `errors` as "<where>.<prop> ...";
 * what is valid is copied into `out`. `keys` are all keys of the schema, for
 * `visibleWhen`.
 */
export function checkFieldExtras(f: Record<string, unknown>, where: string, keys: string[], errors: string[], out: Partial<PluginField>): void {
  const type = f.type as PluginField['type'];
  const text = (prop: 'placeholder' | 'unit' | 'group' | 'error', max: number) => {
    if (f[prop] === undefined) return;
    if (typeof f[prop] !== 'string' || (f[prop] as string).length > max) errors.push(`${where}.${prop} must be text of at most ${max} characters`);
    else out[prop] = f[prop] as string;
  };
  text('placeholder', 200);
  text('unit', 40);
  text('group', 120);
  text('error', 300);
  if (f.multiline !== undefined) {
    if (typeof f.multiline !== 'boolean') errors.push(`${where}.multiline must be true or false`);
    else if (type !== 'string') errors.push(`${where}.multiline is for string fields`);
    else out.multiline = f.multiline;
  }
  if (f.required !== undefined) {
    if (typeof f.required !== 'boolean') errors.push(`${where}.required must be true or false`);
    else out.required = f.required;
  }
  if (f.step !== undefined) {
    if (type !== 'number') errors.push(`${where}.step is for number fields`);
    else if (typeof f.step !== 'number' || !Number.isFinite(f.step) || f.step <= 0) errors.push(`${where}.step must be a number above 0`);
    else out.step = f.step;
  }
  if (f.items !== undefined) {
    if (type !== 'list') errors.push(`${where}.items is for list fields`);
    else if (!(LIST_ITEM_KINDS as readonly unknown[]).includes(f.items)) errors.push(`${where}.items must be text, email or domain`);
    else out.items = f.items as PluginField['items'];
  }
  if (f.pattern !== undefined) {
    if (type !== 'string' && type !== 'list') errors.push(`${where}.pattern is for string and list fields`);
    else if (typeof f.pattern !== 'string' || !f.pattern || f.pattern.length > MAX_PATTERN_LENGTH) errors.push(`${where}.pattern must be a regular expression of at most ${MAX_PATTERN_LENGTH} characters`);
    else if (!fieldPattern({ pattern: f.pattern })) errors.push(`${where}.pattern is not a valid regular expression, or uses a backreference, lookaround or a repeat over 1000, which field patterns don't support`);
    else out.pattern = f.pattern;
  }
  if (f.help !== undefined) {
    const help = f.help;
    if (typeof help === 'string') out.help = help;
    else if (help && typeof help === 'object' && !Array.isArray(help)) {
      const h = help as Record<string, unknown>;
      if ((h.text !== undefined && typeof h.text !== 'string') || (h.url !== undefined && (typeof h.url !== 'string' || !isHelpUrl(h.url)))) {
        errors.push(`${where}.help needs a text and an https url`);
      } else {
        out.help = { ...(typeof h.text === 'string' ? { text: h.text } : {}), ...(typeof h.url === 'string' ? { url: h.url } : {}) };
      }
    } else errors.push(`${where}.help must be text or { text, url }`);
  }
  if (f.visibleWhen !== undefined) {
    const vw = f.visibleWhen;
    if (!vw || typeof vw !== 'object' || Array.isArray(vw)) {
      errors.push(`${where}.visibleWhen must be an object of field names and values`);
    } else {
      const entries = Object.entries(vw as Record<string, unknown>);
      const bad = entries.find(([key, value]) => !keys.includes(key)
        || !(isMatchValue(value) || (Array.isArray(value) && value.length > 0 && value.every(isMatchValue))));
      if (entries.length === 0 || bad) {
        errors.push(bad && !keys.includes(bad[0])
          ? `${where}.visibleWhen names "${bad[0]}", which is not a field of this schema`
          : `${where}.visibleWhen must give each field a value or a list of values`);
      } else {
        out.visibleWhen = vw as Record<string, SettingValueMatch>;
      }
    }
  }
}

/** Checks a select field's options: plain strings or `{ value, label }`. */
export function checkOptions(raw: unknown, where: string, errors: string[]): SettingOption[] | null {
  if (!Array.isArray(raw) || raw.length === 0) {
    errors.push(`${where}.options must be a non-empty list of values or { value, label }`);
    return null;
  }
  const out: SettingOption[] = [];
  for (const option of raw) {
    if (typeof option === 'string') out.push(option);
    else if (option && typeof option === 'object' && typeof (option as { value?: unknown }).value === 'string'
      && ((option as { label?: unknown }).label === undefined || typeof (option as { label?: unknown }).label === 'string')) {
      const { value, label } = option as { value: string; label?: string };
      out.push({ value, label: label ?? value });
    } else {
      errors.push(`${where}.options must be a non-empty list of values or { value, label }`);
      return null;
    }
  }
  return out;
}

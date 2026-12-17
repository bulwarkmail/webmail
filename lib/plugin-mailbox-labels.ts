import type { InstalledPlugin } from '@/lib/plugin-types';

export type MailboxLabels = Array<[locale: string, name: string, label: string]>;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function safeText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 &&
    value.trim() === value && !/[/\\\p{Cc}\p{Cf}]/u.test(value);
}

/** Invalid configuration must not interfere with ordinary mail navigation. */
export function parseMailboxLabels(input: unknown): MailboxLabels | undefined {
  if (typeof input !== 'string' || input.length > 16384) return;
  let table: unknown;
  try { table = JSON.parse(input); } catch { return; }
  if (!record(table)) return;
  const labels: MailboxLabels = [];
  for (const [locale, entries] of Object.entries(table)) {
    if (!/^[a-z]{2,3}(-[a-z0-9]{2,8}){0,3}$/i.test(locale) || !record(entries)) return;
    for (const [name, label] of Object.entries(entries)) {
      if (!safeText(name) || !safeText(label) || labels.length >= 256) return;
      labels.push([locale.toLowerCase(), name, label]);
    }
  }
  return labels.length ? labels : undefined;
}

type Source = Pick<InstalledPlugin, 'managed' | 'enabled' | 'status' | 'mailboxLabels' | 'permissions'>;

export function labelsForLocale(plugins: Source[], locale: string) {
  const result = new Map<string, string>();
  const tag = locale.toLowerCase();
  const active = plugins.filter(p => p.managed && p.enabled && p.status === 'running' &&
    p.permissions.includes('admin:config') && p.mailboxLabels);
  // Regional matches precede language fallbacks. First provider wins ties.
  for (const lang of new Set([tag, tag.split('-')[0]])) {
    for (const p of active) {
      for (const [key, name, label] of p.mailboxLabels ?? []) {
        if (key === lang && !result.has(name)) result.set(name, label);
      }
    }
  }
  return result;
}

type Folder = { name: string; role?: string | null; id: string };

/** Resolve each sibling group separately, before filtering or pagination.
 * Reserve existing names too, so reverting one alias cannot break another. */
export function siblingLabels<T extends Folder>(
  nodes: T[], labels: ReadonlyMap<string, string>, display: (node: T) => string,
): Map<T, string> | undefined {
  if (!labels.size) return;
  const used = new Set<string>();
  const proposed = new Map<T, string>();
  const normalize = (s: string) => s.normalize('NFKC').toLowerCase();
  for (const node of nodes) {
    used.add(normalize(node.name));
    used.add(normalize(display(node)));
    if (node.role || node.id.startsWith('shared-')) continue;
    const label = labels.get(node.name);
    if (label) proposed.set(node, label);
  }
  const seen = new Set<string>();
  for (const label of proposed.values()) {
    const key = normalize(label);
    if (seen.has(key)) used.add(key);
    seen.add(key);
  }
  for (const [node, label] of proposed) {
    if (used.has(normalize(label))) proposed.delete(node);
  }
  return proposed;
}

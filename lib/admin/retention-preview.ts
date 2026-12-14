import { domainPatternMatches } from './policy-scopes';

export const scopes = ['organization', 'server', 'domain', 'group', 'user', 'mailbox', 'folder', 'classification'] as const;
export const actions = ['retain', 'indefinite', 'exclude', 'review', 'archive', 'delete'] as const;

export interface RetentionRule {
  name: string;
  scope: typeof scopes[number];
  target: string;
  action: typeof actions[number];
  days: number;
}

export interface RetentionSample {
  user: string;
  server: string;
  groups: string[];
  mailbox: string;
  folder: string;
  classification: string;
  ageDays: number;
  hold: 'active' | 'clear' | 'unknown';
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const short = (v: unknown): v is string => typeof v === 'string' && v.length <= 256 && !/[\r\n]/.test(v);
const age = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 365000;

export function parseRetentionRules(input: unknown): RetentionRule[] | null {
  if (!Array.isArray(input) || input.length > 100) return null;
  const names = new Set<string>();
  const rules: RetentionRule[] = [];
  for (const item of input) {
    if (!record(item) || !short(item.name) || !item.name.trim() || names.has(item.name.trim().toLowerCase()) ||
        !short(item.target) || !scopes.some(scope => scope === item.scope) ||
        !actions.some(action => action === item.action) || !age(item.days)) return null;
    const target = item.target.trim();
    if (item.scope === 'organization' ? target : !target) return null;
    if (item.action === 'exclude' || item.action === 'indefinite' ? item.days !== 0 : item.days < 1) return null;
    names.add(item.name.trim().toLowerCase());
    rules.push({ name: item.name.trim(), target, days: item.days,
      scope: item.scope as RetentionRule['scope'], action: item.action as RetentionRule['action'] });
  }
  return rules;
}

export function validSample(item: unknown): item is RetentionSample {
  return record(item) && short(item.user) && /^[^@\s]+@[^@\s]+$/.test(item.user) &&
    short(item.server) && short(item.mailbox) && short(item.folder) && short(item.classification) &&
    Array.isArray(item.groups) && item.groups.length <= 100 && item.groups.every(short) && age(item.ageDays) &&
    ['active', 'unknown', 'clear'].some(value => value === item.hold);
}

/** Evaluates supplied metadata only. This module has no mailbox write capability. */
export function previewRetention(rules: RetentionRule[], item: RetentionSample) {
  const groups = new Set(item.groups.map(group => group.trim().toLowerCase()));
  const domain = item.user.split('@')[1].toLowerCase();
  const matches = rules.filter(rule => {
    const target = rule.target.toLowerCase();
    switch (rule.scope) {
      case 'organization': return true;
      case 'domain': return domainPatternMatches(target, domain);
      case 'group': return groups.has(target);
      case 'classification': return rule.target === item.classification;
      default: return item[rule.scope].trim().toLowerCase() === target;
    }
  });
  const applicable = matches.filter(rule => rule.action === 'retain' ? item.ageDays < rule.days : item.ageDays >= rule.days);
  const names = applicable.map(r => r.name);
  const conflict = new Set(applicable.map(r => r.action)).size > 1;
  const protection = applicable.find(r => r.action === 'indefinite') ??
    applicable.find(r => r.action === 'exclude') ??
    applicable.filter(r => r.action === 'retain').sort((a, b) => b.days - a.days)[0];
  const winner = protection ?? applicable.find(r => r.action === 'review') ??
    applicable.find(r => r.action === 'archive') ?? applicable[0];
  const outcome: RetentionRule['action'] | 'held' | 'unverified' | 'none' = item.hold === 'active' ? 'held' :
    item.hold === 'unknown' && (winner?.action === 'delete' || winner?.action === 'archive')
      ? 'unverified' : winner?.action ?? 'none';
  return { outcome, rule: outcome === 'held' ? null : winner?.name ?? null, applicable: names, conflict } as const;
}

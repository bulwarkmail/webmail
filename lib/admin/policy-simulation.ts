/**
 * The policy simulator on the Features and settings page: what one user,
 * the users of a domain or the members of some groups get from the saved
 * policy and from the policy with the admin's unsaved changes, and why.
 *
 * Effective values and their sources come from resolvePolicy, the code the
 * webmail runs for every signed-in account. Whether a default or a lock
 * reaches the user's settings comes from adminPolicyPatch, the code that
 * applies them in the browser. This file only adds the explanation around
 * them: which levels set a value, what a scope replaced, where two scopes
 * disagree, and which entries production ignores.
 */

import { DEFAULT_FEATURE_GATES, type SettingRestriction, type SettingsPolicy } from './types';
import { DEFAULT_ORGANISATION_POLICY, sanitizeOrganisationPolicy } from './organisation-policy';
import {
  GLOBAL_ONLY_FEATURES,
  matchingScopes,
  resolvePolicy,
  sanitizeScopes,
  type PolicyScope,
  type PolicySource,
  type PolicySubject,
  type ResolvedPolicy,
} from './policy-scopes';
import { presettableSetting } from './policy-settings';
import { summarizePolicyChange } from './policy-diff';
import { UNLOCKABLE_SETTING_KEYS } from '@/lib/accessibility-settings';
import { adminPolicyPatch } from '@/stores/settings-policy';

const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const ADDRESS_RE = /^[^\s@]+@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

export type SimulationTargetKind = 'everyone' | 'user' | 'domain' | 'groups';

/** Who the simulation is for, from what the admin typed. */
export interface SimulationTarget {
  kind: SimulationTargetKind;
  /** What resolvePolicy gets; null resolves Everyone's policy only. */
  subject: PolicySubject | null;
  /** Entries that are neither an address nor a domain, left out. */
  invalid: string[];
}

/**
 * `who` is a user's address, a domain (any user of it) or empty; `groups`
 * lists group addresses separated by commas, spaces or semicolons.
 *
 * A domain alone stands for a user whose address the policy knows nothing
 * of but the domain: resolvePolicy only reads the part after the @, so the
 * subject's address is `@domain`.
 */
export function simulationTarget(who: string, groups: string): SimulationTarget {
  const invalid: string[] = [];
  const value = who.trim().toLowerCase().replace(/\.+$/, '');
  let email = '';
  let kind: SimulationTargetKind = 'everyone';
  if (value) {
    if (value.includes('@') && ADDRESS_RE.test(value)) {
      email = value;
      kind = 'user';
    } else if (!value.includes('@') && DOMAIN_RE.test(value)) {
      email = `@${value}`;
      kind = 'domain';
    } else {
      invalid.push(who.trim());
    }
  }
  const groupList: string[] = [];
  for (const raw of groups.split(/[\s,;]+/)) {
    const group = raw.trim().toLowerCase().replace(/\.+$/, '');
    if (!group) continue;
    if (ADDRESS_RE.test(group)) {
      if (!groupList.includes(group)) groupList.push(group);
    } else {
      invalid.push(raw.trim());
    }
  }
  if (kind === 'everyone' && groupList.length > 0) kind = 'groups';
  const subject = kind === 'everyone' ? null : { email, groups: groupList };
  return { kind, subject, invalid };
}

/** One level that sets a value: Everyone (`global`) or a scope id. */
export interface Contribution {
  source: PolicySource;
  value: unknown;
}

export type SimulationNote =
  /** A scope replaced the value of an earlier level (or Bulwark's default). */
  | { kind: 'overrides'; source: PolicySource; value: unknown }
  /** Two or more matching scopes set different values; the last one wins. */
  | { kind: 'conflict'; winner: PolicySource; others: PolicySource[] }
  /** A lock: users can't change the setting. */
  | { kind: 'locked' }
  /** A lock with its own value: users get that value, not the default. */
  | { kind: 'lock-replaces-default'; value: unknown }
  /** The browser refuses the default (not a value the setting can take). */
  | { kind: 'default-ignored' }
  /** Text size and the other reading aids can't be locked: the lock works as a default. */
  | { kind: 'unlockable' }
  /** Scopes set a feature the server checks for everyone; production drops it there. */
  | { kind: 'global-only'; sources: PolicySource[] };

/** One setting under one policy (saved, or with the unsaved changes). */
export interface SimulationSide {
  /** The effective value from resolvePolicy; undefined when nothing sets it. */
  value: unknown;
  /** What set it: `default` (nothing did), `global` (Everyone) or a scope id. */
  source: PolicySource;
  /** Every level that sets it, in the order they are applied. */
  chain: Contribution[];
  /** Users can't change it: a locked restriction applies to the setting. */
  locked: boolean;
  notes: SimulationNote[];
}

export type SimulationArea = 'features' | 'restrictions' | 'defaults' | 'organisation' | 'defaultSidebarApps';

export interface SimulationRow {
  /** Dotted key as in ResolvedPolicy.sources, e.g. `features.calendarEnabled`. */
  path: string;
  area: SimulationArea;
  /** The key inside the area (`calendarEnabled`, `session.idleMinutes`). */
  key: string;
  current: SimulationSide;
  proposed: SimulationSide;
  /** The user would get a different value or lock. */
  changed: boolean;
  /** Only what sets it would change. */
  sourceChanged: boolean;
}

export interface ScopeChange {
  id: string;
  /** The scope as it would be after saving (as it was, for a removed one). */
  scope: PolicyScope;
  change: 'added' | 'removed' | 'changed' | 'moved';
}

/** Who the unsaved changes reach, whatever the simulated user. */
export interface PolicyReach {
  /** Keys changed at Everyone, by area; `other` holds top-level policy keys. */
  everyone: { features: string[]; restrictions: string[]; defaults: string[]; organisation: string[]; other: string[] };
  scopes: ScopeChange[];
}

export interface SimulationResult {
  target: SimulationTarget;
  current: ResolvedPolicy;
  proposed: ResolvedPolicy;
  /** The unsaved policy differs from the saved one. */
  dirty: boolean;
  rows: SimulationRow[];
  /** Rows whose value or lock would change for this user. */
  changedCount: number;
  reach: PolicyReach;
  /** Scope labels by id, from both policies (the unsaved one wins). */
  labels: Record<string, string>;
}

const AREA_ORDER: SimulationArea[] = ['features', 'restrictions', 'defaults', 'organisation', 'defaultSidebarApps'];

function hasOwn(record: unknown, key: string): boolean {
  return !!record && typeof record === 'object' && Object.prototype.hasOwnProperty.call(record, key);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function splitPath(path: string): { area: SimulationArea; key: string } {
  const dot = path.indexOf('.');
  if (dot < 0) return { area: path as SimulationArea, key: '' };
  return { area: path.slice(0, dot) as SimulationArea, key: path.slice(dot + 1) };
}

/** A value of an effective policy by its dotted path. */
export function valueAtPath(policy: SettingsPolicy, path: string): unknown {
  const { area, key } = splitPath(path);
  const root = (policy as unknown as Record<string, unknown>)[area];
  if (!key) return root;
  if (area === 'organisation') {
    const [section, leaf] = key.split('.');
    return (root as Record<string, Record<string, unknown>> | undefined)?.[section]?.[leaf];
  }
  return (root as Record<string, unknown> | undefined)?.[key];
}

/** Bulwark's own value before any policy: the feature gates and organisation defaults. */
function builtIn(area: SimulationArea, key: string): unknown {
  if (area === 'features') return (DEFAULT_FEATURE_GATES as unknown as Record<string, unknown>)[key];
  if (area === 'organisation') {
    const [section, leaf] = key.split('.');
    return (DEFAULT_ORGANISATION_POLICY as unknown as Record<string, Record<string, unknown>>)[section]?.[leaf];
  }
  return undefined;
}

function organisationLeaf(organisation: unknown, key: string): { set: boolean; value: unknown } {
  const [section, leaf] = key.split('.');
  const values = isRecord(organisation) ? organisation[section] : undefined;
  return hasOwn(values, leaf) ? { set: true, value: (values as Record<string, unknown>)[leaf] } : { set: false, value: undefined };
}

/** What Everyone sets for a path, as resolvePolicy counts it. */
function globalAt(raw: SettingsPolicy, organisation: unknown, area: SimulationArea, key: string): { set: boolean; value: unknown } {
  switch (area) {
    case 'features': {
      const value = raw.features?.[key as keyof typeof raw.features];
      return hasOwn(raw.features, key) && value !== builtIn(area, key)
        ? { set: true, value } : { set: false, value: undefined };
    }
    case 'restrictions':
    case 'defaults':
      return hasOwn(raw[area], key) ? { set: true, value: (raw[area] as Record<string, unknown>)[key] } : { set: false, value: undefined };
    case 'organisation': {
      const leaf = organisationLeaf(organisation, key);
      // Everyone's organisation settings always hold every leaf; only the ones
      // that differ from Bulwark's default count as set (as in resolvePolicy).
      return leaf.set && !sameJson(leaf.value, builtIn(area, key)) ? leaf : { set: false, value: undefined };
    }
    case 'defaultSidebarApps':
      return raw.defaultSidebarApps?.length ? { set: true, value: raw.defaultSidebarApps } : { set: false, value: undefined };
  }
}

function scopeAt(scope: PolicyScope, area: SimulationArea, key: string): { set: boolean; value: unknown } {
  const o = scope.policy;
  switch (area) {
    case 'features':
    case 'restrictions':
    case 'defaults':
      return hasOwn(o[area], key) ? { set: true, value: (o[area] as Record<string, unknown>)[key] } : { set: false, value: undefined };
    case 'organisation':
      return organisationLeaf(o.organisation, key);
    case 'defaultSidebarApps':
      return o.defaultSidebarApps ? { set: true, value: o.defaultSidebarApps } : { set: false, value: undefined };
  }
}

/** Everything one policy needs to explain its rows for one subject. */
interface SideContext {
  raw: SettingsPolicy;
  organisation: unknown;
  resolved: ResolvedPolicy;
  matched: PolicyScope[];
  /** Features a matching scope sets that only Everyone can, by feature key. */
  globalOnly: Map<string, PolicySource[]>;
  /** adminPolicyPatch for a user who never changed a setting. */
  fresh: Record<string, unknown>;
}

function sideContext(raw: SettingsPolicy, subject: PolicySubject | null): SideContext {
  const resolved = resolvePolicy(raw, subject);
  const scopes = sanitizeScopes(raw.scopes);
  const matched = subject ? matchingScopes(scopes, subject) : [];
  const globalOnly = new Map<string, PolicySource[]>();
  for (const scope of matched) {
    const original = (raw.scopes ?? []).find((s) => typeof s?.id === 'string' && s.id.trim().toLowerCase() === scope.id);
    const policy: unknown = original?.policy;
    const features = isRecord(policy) ? policy.features : undefined;
    if (!isRecord(features)) continue;
    for (const key of Object.keys(features)) {
      if (!GLOBAL_ONLY_FEATURES.has(key)) continue;
      globalOnly.set(key, [...(globalOnly.get(key) ?? []), scope.id]);
    }
  }
  const fresh = adminPolicyPatch({ explicitSettings: [] }, resolved.policy);
  return { raw, organisation: sanitizeOrganisationPolicy(raw.organisation), resolved, matched, globalOnly, fresh };
}

function lockFor(ctx: SideContext, key: string): SettingRestriction | undefined {
  const restriction = ctx.resolved.policy.restrictions?.[key];
  return restriction?.locked === true ? restriction : undefined;
}

function side(ctx: SideContext, path: string): SimulationSide {
  const { area, key } = splitPath(path);
  const chain: Contribution[] = [];
  const everyone = globalAt(ctx.raw, ctx.organisation, area, key);
  if (everyone.set) chain.push({ source: 'global', value: everyone.value });
  for (const scope of ctx.matched) {
    const own = scopeAt(scope, area, key);
    if (own.set) chain.push({ source: scope.id, value: own.value });
  }

  const value = valueAtPath(ctx.resolved.policy, path);
  const source = ctx.resolved.sources[path] ?? 'default';
  const notes: SimulationNote[] = [];

  const fromScopes = chain.filter((c) => c.source !== 'global');
  const winner = chain[chain.length - 1];
  const others = winner ? fromScopes.filter((c) => c !== winner && !sameJson(c.value, winner.value)) : [];
  if (winner && winner.source !== 'global' && others.length > 0) {
    notes.push({ kind: 'conflict', winner: winner.source, others: [...new Set(others.map((c) => c.source))] });
  } else if (winner && winner.source !== 'global') {
    const before = chain.length > 1 ? chain[chain.length - 2] : { source: 'default' as PolicySource, value: builtIn(area, key) };
    if (!sameJson(before.value, winner.value)) notes.push({ kind: 'overrides', source: before.source, value: before.value });
  }

  const globalOnly = area === 'features' ? ctx.globalOnly.get(key) : undefined;
  if (globalOnly) notes.push({ kind: 'global-only', sources: globalOnly });

  let locked = false;
  if (area === 'restrictions' || area === 'defaults') {
    const lock = lockFor(ctx, key);
    locked = !!lock;
    if (lock && UNLOCKABLE_SETTING_KEYS.has(key)) {
      // stores/settings-policy.ts: a lock on a reading aid yields to the user's own choice.
      locked = false;
      if (area === 'restrictions') notes.push({ kind: 'unlockable' });
    } else if (lock && area === 'defaults' && hasOwn(lock, 'value') && !sameJson(lock.value, value)) {
      notes.push({ kind: 'lock-replaces-default', value: lock.value });
    } else if (lock) {
      notes.push({ kind: 'locked' });
    }
    // Only for settings the editor knows: other defaults (proofreading,
    // out-of-office) are read by their own code, not adminPolicyPatch.
    if (area === 'defaults' && value !== undefined && !lock && presettableSetting(key) && !hasOwn(ctx.fresh, key)) {
      notes.push({ kind: 'default-ignored' });
    }
  }

  return { value, source, chain, locked, notes };
}

function sortRows(a: SimulationRow, b: SimulationRow): number {
  const area = AREA_ORDER.indexOf(a.area) - AREA_ORDER.indexOf(b.area);
  return area !== 0 ? area : a.key.localeCompare(b.key);
}

function scopeChanges(current: SettingsPolicy, proposed: SettingsPolicy): ScopeChange[] {
  const before = sanitizeScopes(current.scopes);
  const after = sanitizeScopes(proposed.scopes);
  const beforeIds = before.map((s) => s.id);
  const afterIds = after.map((s) => s.id);
  const commonBefore = beforeIds.filter((id) => afterIds.includes(id));
  const commonAfter = afterIds.filter((id) => beforeIds.includes(id));
  const out: ScopeChange[] = [];
  for (const scope of after) {
    const old = before.find((s) => s.id === scope.id);
    if (!old) out.push({ id: scope.id, scope, change: 'added' });
    else if (!sameJson(old, scope)) out.push({ id: scope.id, scope, change: 'changed' });
    else if (commonBefore.indexOf(scope.id) !== commonAfter.indexOf(scope.id)) out.push({ id: scope.id, scope, change: 'moved' });
  }
  for (const scope of before) {
    if (!afterIds.includes(scope.id)) out.push({ id: scope.id, scope, change: 'removed' });
  }
  return out;
}

/** Who the difference between two policies reaches. */
export function policyReach(current: SettingsPolicy, proposed: SettingsPolicy): PolicyReach {
  const summary = summarizePolicyChange({ ...current, scopes: [] }, { ...proposed, scopes: [] });
  const keys = (c: { added: string[]; changed: string[]; removed: string[] }) => [...c.added, ...c.changed, ...c.removed].sort();
  return {
    everyone: {
      features: keys(summary.features),
      restrictions: keys(summary.restrictions),
      defaults: keys(summary.defaults),
      organisation: keys(summary.organisation),
      other: summary.other.filter((key) => key !== 'scopes').sort(),
    },
    scopes: scopeChanges(current, proposed),
  };
}

/**
 * Simulates `target` against the saved policy and the policy with the
 * unsaved changes. Rows cover every value either policy sets for the
 * target (anything left at Bulwark's defaults on both sides is left out).
 */
export function simulatePolicy(current: SettingsPolicy, proposed: SettingsPolicy, target: SimulationTarget): SimulationResult {
  const now = sideContext(current, target.subject);
  const next = sideContext(proposed, target.subject);
  const paths = new Set([...Object.keys(now.resolved.sources), ...Object.keys(next.resolved.sources)]);
  for (const key of [...now.globalOnly.keys(), ...next.globalOnly.keys()]) paths.add(`features.${key}`);

  const rows: SimulationRow[] = [];
  for (const path of paths) {
    const { area, key } = splitPath(path);
    if (!AREA_ORDER.includes(area)) continue;
    const a = side(now, path);
    const b = side(next, path);
    const changed = !sameJson(a.value, b.value) || a.locked !== b.locked;
    rows.push({ path, area, key, current: a, proposed: b, changed, sourceChanged: !changed && a.source !== b.source });
  }
  rows.sort(sortRows);

  const labels: Record<string, string> = {};
  for (const scope of [...sanitizeScopes(current.scopes), ...sanitizeScopes(proposed.scopes)]) labels[scope.id] = scope.label;

  return {
    target,
    current: now.resolved,
    proposed: next.resolved,
    dirty: !sameJson(current, proposed),
    rows,
    changedCount: rows.filter((row) => row.changed).length,
    reach: policyReach(current, proposed),
    labels,
  };
}

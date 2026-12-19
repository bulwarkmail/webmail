'use client';

import { useMemo, useState } from 'react';
import { PolicyImpact } from './policy-impact';
import { inputClass } from '@/components/admin/config-items';
import { scopeMatchSummary } from '@/components/admin/org/org-page';
import type { AdminSidebarApp, SettingRestriction, SettingsPolicy } from '@/lib/admin/types';
import type { PolicySource } from '@/lib/admin/policy-scopes';
import { RESTRICTION_KEYS } from '@/lib/admin/restriction-keys';
import { describeSettingValue, presettableSetting } from '@/lib/admin/policy-settings';
import {
  simulatePolicy,
  simulationTarget,
  type PolicyReach,
  type SimulationArea,
  type SimulationNote,
  type SimulationResult,
  type SimulationRow,
  type SimulationTarget,
} from '@/lib/admin/policy-simulation';
import { cn } from '@/lib/cn';

const fieldLabelClass = 'mb-1 block text-[0.6875rem] font-medium text-muted-foreground';
const noteClass = 'text-xs text-muted-foreground';

const AREA_TITLES: Record<SimulationArea, string> = {
  features: 'Features',
  restrictions: 'Locks and limits',
  defaults: 'Effective defaults',
  organisation: 'Organisation settings',
  defaultSidebarApps: 'Default sidebar apps',
};

/** Top-level policy keys that only Everyone has, in the words of the page. */
const OTHER_KEY_NAMES: Record<string, string> = {
  pushRelays: 'push relays',
  pushRelayUrl: 'push relays',
  pushRelayUrlLocked: 'push relays',
  directorySameDomainOnly: 'recipient directory',
  directoryHiddenLocalparts: 'recipient directory',
  defaultSidebarApps: 'default sidebar apps',
  themePolicy: 'themes',
  forceEnabledThemes: 'themes',
  forceEnabledPlugins: 'plugins',
};

const RESTRICTION_LABELS = new Map(RESTRICTION_KEYS.map((def) => [def.key, def.label]));

function clip(text: string, max = 60): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function describeRestriction(key: string, r: SettingRestriction): string {
  const parts: string[] = [];
  if (r.locked) parts.push(Object.prototype.hasOwnProperty.call(r, 'value') ? `Locked to ${describeSettingValue(key, r.value)}` : 'Locked');
  if (r.hidden) parts.push('Hidden');
  if (Array.isArray(r.allowedValues)) parts.push(`Only ${r.allowedValues.map((v) => describeSettingValue(key, v)).join(', ')}`);
  if (typeof r.min === 'number') parts.push(`At least ${r.min}`);
  if (typeof r.max === 'number') parts.push(`At most ${r.max}`);
  return parts.length > 0 ? parts.join(', ') : 'No limit';
}

/** A value as the admin reads it: On, Locked to Compact, 3 apps... */
export function formatSimulationValue(area: SimulationArea, key: string, value: unknown): string {
  if (value === undefined) return 'not set';
  switch (area) {
    case 'features':
      return value === true ? 'On' : value === false ? 'Off' : String(value);
    case 'restrictions':
      return value && typeof value === 'object' ? describeRestriction(key, value as SettingRestriction) : String(value);
    case 'defaults':
      if (Array.isArray(value)) {
        if (value.length === 0) return 'none';
        return clip(value.map((v) => (v && typeof v === 'object' && 'label' in v ? String((v as { label: unknown }).label) : String(v))).join(', '));
      }
      return clip(describeSettingValue(key, value));
    case 'defaultSidebarApps': {
      const apps = Array.isArray(value) ? (value as AdminSidebarApp[]) : [];
      return apps.length === 0 ? 'No apps' : clip(apps.map((app) => app.name || app.url).join(', '));
    }
    default:
      if (typeof value === 'boolean') return value ? 'On' : 'Off';
      if (typeof value === 'string') return value ? clip(value) : '(empty)';
      return clip(JSON.stringify(value) ?? String(value), 80);
  }
}

function settingLabel(area: SimulationArea, key: string, featureLabels: Record<string, string>): string | null {
  if (area === 'features') return featureLabels[key] ?? null;
  if (area === 'restrictions') return RESTRICTION_LABELS.get(key) ?? presettableSetting(key)?.label ?? null;
  if (area === 'defaults') return presettableSetting(key)?.label ?? RESTRICTION_LABELS.get(key) ?? null;
  return null;
}

function sourceName(source: PolicySource, labels: Record<string, string>): string {
  if (source === 'default') return 'Bulwark\'s default';
  if (source === 'global') return 'Everyone';
  return labels[source] ?? source;
}

function listNames(sources: PolicySource[], labels: Record<string, string>): string {
  return sources.map((s) => sourceName(s, labels)).join(', ');
}

function noteText(note: SimulationNote, row: SimulationRow, labels: Record<string, string>): string {
  switch (note.kind) {
    case 'overrides':
      return `Replaces ${formatSimulationValue(row.area, row.key, note.value)} from ${sourceName(note.source, labels)}`;
    case 'conflict':
      return `${listNames(note.others, labels)} ${note.others.length === 1 ? 'sets' : 'set'} another value; ${sourceName(note.winner, labels)} wins because it applies later`;
    case 'locked':
      return 'Locked: users can\'t change it';
    case 'lock-replaces-default':
      return `Locked to ${formatSimulationValue('defaults', row.key, note.value)}: users get that instead`;
    case 'default-ignored':
      return 'Not applied: the setting can\'t take this value';
    case 'unlockable':
      return 'Can\'t be locked: works as a default users can change';
    case 'global-only':
      return `${listNames(note.sources, labels)} ${note.sources.length === 1 ? 'sets' : 'set'} this too, but it applies to everyone and is ignored there`;
  }
}

function targetText(target: SimulationTarget): string {
  const groups = target.subject?.groups ?? [];
  const member = groups.length > 0 ? `, member of ${groups.join(', ')}` : '';
  switch (target.kind) {
    case 'user':
      return `${target.subject!.email}${member}`;
    case 'domain':
      return `a user of ${target.subject!.email.slice(1)}${member}`;
    case 'groups':
      return `a member of ${groups.join(', ')}, without domain settings`;
    default:
      return 'everyone, before any domain or group';
  }
}

function orderText(matched: string[], labels: Record<string, string>): string {
  return ['Bulwark\'s defaults', 'Everyone', ...matched.map((id) => sourceName(id, labels))].join(', ');
}

function namesWithMore(names: string[], max = 3): string {
  if (names.length <= max) return names.join(', ');
  return `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
}

function ReachList({ reach, featureLabels }: { reach: PolicyReach; featureLabels: Record<string, string> }) {
  const everyone: string[] = [];
  const e = reach.everyone;
  if (e.features.length) everyone.push(`features (${namesWithMore(e.features.map((k) => featureLabels[k] ?? k))})`);
  if (e.restrictions.length) everyone.push(`locks and limits (${namesWithMore(e.restrictions.map((k) => RESTRICTION_LABELS.get(k) ?? k))})`);
  if (e.defaults.length) everyone.push(`defaults (${namesWithMore(e.defaults.map((k) => presettableSetting(k)?.label ?? k))})`);
  if (e.organisation.length) everyone.push(`organisation settings (${namesWithMore(e.organisation)})`);
  for (const name of [...new Set(e.other.map((k) => OTHER_KEY_NAMES[k] ?? k))]) everyone.push(name);
  const scopeWords = { added: 'added', removed: 'removed', changed: 'changed', moved: 'moved in the order' } as const;
  if (everyone.length === 0 && reach.scopes.length === 0) return null;
  return (
    <div data-testid="policy-simulation-reach">
      <p className="text-sm text-foreground">Your changes reach</p>
      <ul className="mt-1 list-disc space-y-0.5 ps-5 text-xs text-muted-foreground">
        {everyone.length > 0 && <li>Every user: {everyone.join(', ')}</li>}
        {reach.scopes.map((change) => (
          <li key={change.id}>
            {change.scope.label} ({scopeMatchSummary(change.scope)}): {scopeWords[change.change]}
          </li>
        ))}
      </ul>
    </div>
  );
}

const LIMITS = [
  'Mail server, device, platform, sign-in method and network don\'t change the result: the policy doesn\'t depend on them.',
  'A group counts only when its account is in the user\'s session. Groups without a mailbox and departments aren\'t visible to Bulwark.',
  'Plugins, account list backup and remote pictures through this server are checked by the server and apply to everyone; a domain or group can\'t change them.',
  'The webmail applies the policy when it loads, at the latest 15 minutes after saving. Other clients that read it, such as the mobile app, apply what they support.',
  'Saving can still drop entries the server won\'t store, such as apps without a valid URL.',
];

/**
 * What one user, domain or group gets from the saved policy and from the
 * policy with the unsaved changes on this page (a dry run: nothing is saved).
 */
export function PolicySimulator({ current, proposed, featureLabels = {} }: {
  current: SettingsPolicy;
  proposed: SettingsPolicy;
  featureLabels?: Record<string, string>;
}) {
  const [who, setWho] = useState('');
  const [groups, setGroups] = useState('');
  const [onlyChanges, setOnlyChanges] = useState(true);
  const target = useMemo(() => simulationTarget(who, groups), [who, groups]);
  const result: SimulationResult = useMemo(() => simulatePolicy(current, proposed, target), [current, proposed, target]);
  const { dirty, labels } = result;
  const filtering = dirty && onlyChanges;
  const rows = filtering ? result.rows.filter((row) => row.changed || row.sourceChanged) : result.rows;
  const orderNow = orderText(result.current.matched, labels);
  const orderNext = orderText(result.proposed.matched, labels);

  return (
    <div className="space-y-4" data-testid="policy-simulation">
      <div className="flex flex-col gap-3 sm:flex-row">
        <label className="block min-w-0 flex-1">
          <span className={fieldLabelClass}>Address or domain</span>
          <input type="text" value={who} onChange={(e) => setWho(e.target.value)} placeholder="anna@example.com or example.com"
            className={cn(inputClass, 'w-full')} spellCheck={false} autoComplete="off" />
        </label>
        <label className="block min-w-0 flex-1">
          <span className={fieldLabelClass}>Groups</span>
          <input type="text" value={groups} onChange={(e) => setGroups(e.target.value)} placeholder="sales@example.com"
            className={cn(inputClass, 'w-full')} spellCheck={false} autoComplete="off" />
        </label>
      </div>
      {target.invalid.length > 0 && (
        <p className="text-xs text-destructive" role="alert">Not an address or domain, left out: {target.invalid.join(', ')}</p>
      )}

      <div className="space-y-1" aria-live="polite">
        <p className="text-sm text-foreground" data-testid="policy-simulation-target">For {targetText(target)}.</p>
        <p className={noteClass} data-testid="policy-simulation-order">
          {dirty && orderNow !== orderNext ? `Applies now: ${orderNow}. After saving: ${orderNext}.` : `Applies in this order: ${orderNow}.`}
          {' '}A later entry wins where two set the same thing.
        </p>
        <p className={noteClass} data-testid="policy-simulation-summary">
          {!dirty
            ? 'No unsaved changes. Change something on this page to see what it would do before saving.'
            : result.changedCount === 0
              ? 'Your unsaved changes change nothing for this user.'
              : `Your unsaved changes change ${result.changedCount} ${result.changedCount === 1 ? 'setting' : 'settings'} for this user.`}
        </p>
      </div>

      {dirty && <ReachList reach={result.reach} featureLabels={featureLabels} />}
      {dirty && <PolicyImpact current={current} proposed={proposed} />}

      {dirty && (
        <label className="flex w-fit cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
          <input type="checkbox" checked={onlyChanges} onChange={(e) => setOnlyChanges(e.target.checked)} className="rounded border-input" />
          Only what changes
        </label>
      )}

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {filtering ? 'Nothing changes for this user.' : 'Everything is at Bulwark\'s defaults.'}
        </p>
      ) : (
        // relative: the caption and the "(changes)" marks are sr-only, so absolute, and only a positioned box inside the page's scroller holds them. Left free, they stretch the window at the foot of this long page, and the whole admin layout scrolls away (#2192).
        <div className="relative overflow-x-auto rounded-md border border-border">
          <table className="w-full text-sm" data-testid="policy-simulation-table">
            <caption className="sr-only">Effective settings for {targetText(target)}</caption>
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 text-start font-medium">Setting</th>
                <th scope="col" className="px-3 py-2 text-start font-medium">{dirty ? 'Saved' : 'Value'}</th>
                {dirty && <th scope="col" className="px-3 py-2 text-start font-medium">After saving</th>}
                <th scope="col" className="px-3 py-2 text-start font-medium">Set by</th>
                <th scope="col" className="px-3 py-2 text-start font-medium">Notes</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => {
                const label = settingLabel(row.area, row.key, featureLabels);
                const shown = dirty ? row.proposed : row.current;
                const newArea = index === 0 || rows[index - 1].area !== row.area;
                const sourceNow = sourceName(row.current.source, labels);
                const sourceNext = sourceName(row.proposed.source, labels);
                return [
                  newArea && (
                    <tr key={`${row.area}-heading`} className="border-t border-border bg-muted/20">
                      <th scope="rowgroup" colSpan={dirty ? 5 : 4} className="px-3 py-1.5 text-start text-xs font-semibold text-muted-foreground">
                        {AREA_TITLES[row.area]}
                      </th>
                    </tr>
                  ),
                  <tr key={row.path} className="border-t border-border align-top" data-path={row.path} data-changed={row.changed || undefined}>
                    <th scope="row" className="px-3 py-1.5 text-start font-normal">
                      {label && <span className="block text-sm text-foreground">{label}</span>}
                      <span className={cn('block break-all font-mono text-xs', label ? 'text-muted-foreground' : 'text-foreground')}>{row.path}</span>
                    </th>
                    <td className={cn('px-3 py-1.5 text-xs break-words', dirty && 'text-muted-foreground')}>
                      {formatSimulationValue(row.area, row.key, row.current.value)}
                    </td>
                    {dirty && (
                      <td className={cn('px-3 py-1.5 text-xs break-words', row.changed ? 'font-semibold text-foreground' : 'text-muted-foreground')}>
                        {formatSimulationValue(row.area, row.key, row.proposed.value)}
                        {row.changed && <span className="sr-only"> (changes)</span>}
                      </td>
                    )}
                    <td className="px-3 py-1.5 text-xs">
                      {dirty && sourceNow !== sourceNext ? `${sourceNow} → ${sourceNext}` : sourceNext}
                    </td>
                    <td className="px-3 py-1.5 text-xs text-muted-foreground">
                      {shown.notes.length > 0 && (
                        <ul className="space-y-0.5">
                          {shown.notes.map((note) => <li key={note.kind}>{noteText(note, row, labels)}</li>)}
                        </ul>
                      )}
                    </td>
                  </tr>,
                ];
              })}
            </tbody>
          </table>
        </div>
      )}

      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer select-none">What the simulation can&apos;t tell</summary>
        <ul className="mt-2 list-disc space-y-1 ps-5">
          {LIMITS.map((text) => <li key={text}>{text}</li>)}
        </ul>
      </details>
    </div>
  );
}

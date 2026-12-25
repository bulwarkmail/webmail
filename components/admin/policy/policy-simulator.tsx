'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { PolicyImpact } from './policy-impact';
import { useSettingText, type SettingText } from './setting-text';
import { inputClass } from '@/components/admin/config-items';
import { scopeMatchSummary } from '@/components/admin/org/org-page';
import type { AdminSidebarApp, SettingRestriction, SettingsPolicy } from '@/lib/admin/types';
import type { PolicySource } from '@/lib/admin/policy-scopes';
import { RESTRICTION_KEYS } from '@/lib/admin/restriction-keys';
import { presettableSetting } from '@/lib/admin/policy-settings';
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
import { cutText } from '@/lib/cut-text';

const fieldLabelClass = 'mb-1 block text-2xs font-medium text-muted-foreground';
const noteClass = 'text-xs text-muted-foreground';

/** The message (admin.simulator.*) each area's heading is shown with. */
const AREA_TITLES: Record<SimulationArea, string> = {
  features: 'area_features',
  restrictions: 'area_restrictions',
  defaults: 'area_defaults',
  organisation: 'area_organisation',
  defaultSidebarApps: 'area_sidebar_apps',
};

/** Top-level policy keys that only Everyone has, in the words of the page (admin.simulator.*). */
const OTHER_KEY_NAMES: Record<string, string> = {
  pushRelays: 'other_push_relays',
  pushRelayUrl: 'other_push_relays',
  pushRelayUrlLocked: 'other_push_relays',
  directorySameDomainOnly: 'other_directory',
  directoryHiddenLocalparts: 'other_directory',
  defaultSidebarApps: 'other_sidebar_apps',
  themePolicy: 'other_themes',
  forceEnabledThemes: 'other_themes',
  forceEnabledPlugins: 'other_plugins',
};

const RESTRICTION_DEFS = new Map(RESTRICTION_KEYS.map((def) => [def.key, def]));

type Translate = (key: string, values?: Record<string, string | number>) => string;

/** What the helpers below need to put the simulation in the admin's language. */
export interface SimulatorWords {
  /** admin.simulator */
  t: Translate;
  /** admin.common */
  tAdminCommon: Translate;
  /** admin.org */
  tOrg: Translate;
  text: SettingText;
  /** Translated parts as one list, "a, b, c" in English. */
  list: (parts: string[]) => string;
}

/** The longest text shown for one value. */
const MAX_VALUE = 61;

function describeRestriction(w: SimulatorWords, key: string, r: SettingRestriction): string {
  const parts: string[] = [];
  if (r.locked) {
    parts.push(Object.prototype.hasOwnProperty.call(r, 'value') ? w.t('limit_locked_to', { value: w.text.value(key, r.value) }) : w.t('limit_locked'));
  }
  if (r.hidden) parts.push(w.t('limit_hidden'));
  if (Array.isArray(r.allowedValues)) parts.push(w.t('limit_only', { values: w.list(r.allowedValues.map((v) => w.text.value(key, v))) }));
  if (typeof r.min === 'number') parts.push(w.t('limit_at_least', { value: r.min }));
  if (typeof r.max === 'number') parts.push(w.t('limit_at_most', { value: r.max }));
  return parts.length > 0 ? w.list(parts) : w.t('limit_none');
}

/** A value as the admin reads it: On, Locked to Compact, 3 apps... */
export function formatSimulationValue(w: SimulatorWords, area: SimulationArea, key: string, value: unknown): string {
  if (value === undefined) return w.t('not_set');
  switch (area) {
    case 'features':
      return typeof value === 'boolean' ? w.tAdminCommon(value ? 'on' : 'off') : String(value);
    case 'restrictions':
      return value && typeof value === 'object' ? describeRestriction(w, key, value as SettingRestriction) : String(value);
    case 'defaults':
      if (Array.isArray(value)) {
        if (value.length === 0) return w.t('value_none');
        return cutText(value.map((v) => (v && typeof v === 'object' && 'label' in v ? String((v as { label: unknown }).label) : String(v))).join(', '), MAX_VALUE);
      }
      return cutText(w.text.value(key, value), MAX_VALUE);
    case 'defaultSidebarApps': {
      const apps = Array.isArray(value) ? (value as AdminSidebarApp[]) : [];
      return apps.length === 0 ? w.t('value_no_apps') : cutText(apps.map((app) => app.name || app.url).join(', '), MAX_VALUE);
    }
    default:
      if (typeof value === 'boolean') return w.tAdminCommon(value ? 'on' : 'off');
      if (typeof value === 'string') return value ? cutText(value, MAX_VALUE) : w.t('value_empty');
      return cutText(JSON.stringify(value) ?? String(value), 81);
  }
}

function settingLabel(text: SettingText, area: SimulationArea, key: string, featureLabels: Record<string, string>): string | null {
  if (area === 'features') return featureLabels[key] ?? null;
  const def = RESTRICTION_DEFS.get(key);
  const setting = presettableSetting(key);
  if (area === 'restrictions') return def ? text.name(def) : setting ? text.name(setting) : null;
  if (area === 'defaults') return setting ? text.name(setting) : def ? text.name(def) : null;
  return null;
}

function sourceName(w: SimulatorWords, source: PolicySource, labels: Record<string, string>): string {
  if (source === 'default') return w.t('source_default');
  if (source === 'global') return w.tOrg('everyone');
  return labels[source] ?? source;
}

function listNames(w: SimulatorWords, sources: PolicySource[], labels: Record<string, string>): string {
  return w.list(sources.map((s) => sourceName(w, s, labels)));
}

function noteText(w: SimulatorWords, note: SimulationNote, row: SimulationRow, labels: Record<string, string>): string {
  switch (note.kind) {
    case 'overrides':
      return w.t('note_overrides', { value: formatSimulationValue(w, row.area, row.key, note.value), source: sourceName(w, note.source, labels) });
    case 'conflict':
      return w.t('note_conflict', { count: note.others.length, names: listNames(w, note.others, labels), winner: sourceName(w, note.winner, labels) });
    case 'locked':
      return w.t('note_locked');
    case 'lock-replaces-default':
      return w.t('note_lock_replaces', { value: formatSimulationValue(w, 'defaults', row.key, note.value) });
    case 'default-ignored':
      return w.t('note_default_ignored');
    case 'unlockable':
      return w.t('note_unlockable');
    case 'global-only':
      return w.t('note_global_only', { count: note.sources.length, names: listNames(w, note.sources, labels) });
  }
}

/** Who the simulation is for, as the `target` and `caption` messages pick their sentence. */
function targetValues(target: SimulationTarget): Record<string, string> {
  const groups = (target.subject?.groups ?? []).join(', ');
  const member = groups ? '_groups' : '';
  switch (target.kind) {
    case 'user':
      return { kind: `user${member}`, email: target.subject!.email, groups };
    case 'domain':
      return { kind: `domain${member}`, domain: target.subject!.email.slice(1), groups };
    case 'groups':
      return { kind: 'groups', groups };
    default:
      return { kind: 'everyone' };
  }
}

function orderText(w: SimulatorWords, matched: string[], labels: Record<string, string>): string {
  return w.list([w.t('order_defaults'), w.tOrg('everyone'), ...matched.map((id) => sourceName(w, id, labels))]);
}

function namesWithMore(w: SimulatorWords, names: string[], max = 3): string {
  if (names.length <= max) return w.list(names);
  return w.t('more', { names: w.list(names.slice(0, max)), count: names.length - max });
}

function ReachList({ reach, featureLabels, words: w }: { reach: PolicyReach; featureLabels: Record<string, string>; words: SimulatorWords }) {
  const restrictionName = (key: string) => {
    const def = RESTRICTION_DEFS.get(key);
    return def ? w.text.name(def) : key;
  };
  const settingName = (key: string) => {
    const setting = presettableSetting(key);
    return setting ? w.text.name(setting) : key;
  };
  const everyone: string[] = [];
  const e = reach.everyone;
  if (e.features.length) everyone.push(w.t('reach_features', { names: namesWithMore(w, e.features.map((k) => featureLabels[k] ?? k)) }));
  if (e.restrictions.length) everyone.push(w.t('reach_restrictions', { names: namesWithMore(w, e.restrictions.map(restrictionName)) }));
  if (e.defaults.length) everyone.push(w.t('reach_defaults', { names: namesWithMore(w, e.defaults.map(settingName)) }));
  if (e.organisation.length) everyone.push(w.t('reach_organisation', { names: namesWithMore(w, e.organisation) }));
  for (const name of [...new Set(e.other.map((k) => (OTHER_KEY_NAMES[k] ? w.t(OTHER_KEY_NAMES[k]) : k)))]) everyone.push(name);
  if (everyone.length === 0 && reach.scopes.length === 0) return null;
  return (
    <div data-testid="policy-simulation-reach">
      <p className="text-sm text-foreground">{w.t('reach_title')}</p>
      <ul className="mt-1 list-disc space-y-0.5 ps-5 text-xs text-muted-foreground">
        {everyone.length > 0 && <li>{w.t('reach_everyone', { areas: w.list(everyone) })}</li>}
        {reach.scopes.map((change) => (
          <li key={change.id}>
            {w.t('reach_scope', { label: change.scope.label, summary: scopeMatchSummary(change.scope, w.tOrg('matches_nobody')), change: change.change })}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What the simulation can't tell (admin.simulator.*). */
const LIMITS = ['limits_inputs', 'limits_groups', 'limits_global', 'limits_timing', 'limits_dropped'];

/**
 * What one user, domain or group gets from the saved policy and from the
 * policy with the unsaved changes on this page (a dry run: nothing is saved).
 */
export function PolicySimulator({ current, proposed, featureLabels = {} }: {
  current: SettingsPolicy;
  proposed: SettingsPolicy;
  featureLabels?: Record<string, string>;
}) {
  const t = useTranslations('admin.simulator');
  const tAdminCommon = useTranslations('admin.common');
  const tOrg = useTranslations('admin.org');
  const text = useSettingText();
  const locale = useLocale();
  const words: SimulatorWords = { t, tAdminCommon, tOrg, text, list: (parts) => new Intl.ListFormat(locale, { type: 'unit' }).format(parts) };
  const [who, setWho] = useState('');
  const [groups, setGroups] = useState('');
  const [onlyChanges, setOnlyChanges] = useState(true);
  const target = useMemo(() => simulationTarget(who, groups), [who, groups]);
  const result: SimulationResult = useMemo(() => simulatePolicy(current, proposed, target), [current, proposed, target]);
  const { dirty, labels } = result;
  const filtering = dirty && onlyChanges;
  const rows = filtering ? result.rows.filter((row) => row.changed || row.sourceChanged) : result.rows;
  const orderNow = orderText(words, result.current.matched, labels);
  const orderNext = orderText(words, result.proposed.matched, labels);
  const targetWords = targetValues(target);

  return (
    <div className="space-y-4" data-testid="policy-simulation">
      <div className="flex flex-col gap-3 sm:flex-row">
        <label className="block min-w-0 flex-1">
          <span className={fieldLabelClass}>{t('field_who')}</span>
          <input type="text" value={who} onChange={(e) => setWho(e.target.value)} placeholder={t('who_placeholder', { address: 'anna@example.com', domain: 'example.com' })}
            className={cn(inputClass, 'w-full')} spellCheck={false} autoComplete="off" />
        </label>
        <label className="block min-w-0 flex-1">
          <span className={fieldLabelClass}>{t('field_groups')}</span>
          <input type="text" value={groups} onChange={(e) => setGroups(e.target.value)} placeholder="sales@example.com"
            className={cn(inputClass, 'w-full')} spellCheck={false} autoComplete="off" />
        </label>
      </div>
      {target.invalid.length > 0 && (
        <p className="text-xs text-destructive" role="alert">{t('invalid', { entries: target.invalid.join(', ') })}</p>
      )}

      <div className="space-y-1" aria-live="polite">
        <p className="text-sm text-foreground" data-testid="policy-simulation-target">{t('target', targetWords)}</p>
        <p className={noteClass} data-testid="policy-simulation-order">
          {dirty && orderNow !== orderNext ? t('order_changes', { now: orderNow, next: orderNext }) : t('order', { order: orderNow })}
          {' '}{t('order_later_wins')}
        </p>
        <p className={noteClass} data-testid="policy-simulation-summary">
          {dirty ? t('summary_changes', { count: result.changedCount }) : t('summary_clean')}
        </p>
      </div>

      {dirty && <ReachList reach={result.reach} featureLabels={featureLabels} words={words} />}
      {dirty && <PolicyImpact current={current} proposed={proposed} />}

      {dirty && (
        <label className="flex w-fit cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
          <input type="checkbox" checked={onlyChanges} onChange={(e) => setOnlyChanges(e.target.checked)} className="rounded border-input" />
          {t('only_changes')}
        </label>
      )}

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {filtering ? t('empty_filtered') : t('empty')}
        </p>
      ) : (
        // relative: the caption and the "(changes)" marks are sr-only, so absolute, and only a positioned box inside the page's scroller holds them. Left free, they stretch the window at the foot of this long page, and the whole admin layout scrolls away (#2192).
        <div className="relative overflow-x-auto rounded-md border border-border">
          <table className="w-full text-sm" data-testid="policy-simulation-table">
            <caption className="sr-only">{t('caption', targetWords)}</caption>
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 text-start font-medium">{t('col_setting')}</th>
                <th scope="col" className="px-3 py-2 text-start font-medium">{dirty ? t('col_saved') : t('col_value')}</th>
                {dirty && <th scope="col" className="px-3 py-2 text-start font-medium">{t('col_after')}</th>}
                <th scope="col" className="px-3 py-2 text-start font-medium">{t('col_source')}</th>
                <th scope="col" className="px-3 py-2 text-start font-medium">{t('col_notes')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => {
                const label = settingLabel(text, row.area, row.key, featureLabels);
                const shown = dirty ? row.proposed : row.current;
                const newArea = index === 0 || rows[index - 1].area !== row.area;
                const sourceNow = sourceName(words, row.current.source, labels);
                const sourceNext = sourceName(words, row.proposed.source, labels);
                return [
                  newArea && (
                    <tr key={`${row.area}-heading`} className="border-t border-border bg-muted/20">
                      <th scope="rowgroup" colSpan={dirty ? 5 : 4} className="px-3 py-1.5 text-start text-xs font-semibold text-muted-foreground">
                        {t(AREA_TITLES[row.area])}
                      </th>
                    </tr>
                  ),
                  <tr key={row.path} className="border-t border-border align-top" data-path={row.path} data-changed={row.changed || undefined}>
                    <th scope="row" className="px-3 py-1.5 text-start font-normal">
                      {label && <span className="block text-sm text-foreground">{label}</span>}
                      <span className={cn('block break-all font-mono text-xs', label ? 'text-muted-foreground' : 'text-foreground')}>{row.path}</span>
                    </th>
                    <td className={cn('px-3 py-1.5 text-xs break-words', dirty && 'text-muted-foreground')}>
                      {formatSimulationValue(words, row.area, row.key, row.current.value)}
                    </td>
                    {dirty && (
                      <td className={cn('px-3 py-1.5 text-xs break-words', row.changed ? 'font-semibold text-foreground' : 'text-muted-foreground')}>
                        {formatSimulationValue(words, row.area, row.key, row.proposed.value)}
                        {row.changed && <span className="sr-only"> {t('changes_mark')}</span>}
                      </td>
                    )}
                    <td className="px-3 py-1.5 text-xs">
                      {dirty && sourceNow !== sourceNext ? `${sourceNow} → ${sourceNext}` : sourceNext}
                    </td>
                    <td className="px-3 py-1.5 text-xs text-muted-foreground">
                      {shown.notes.length > 0 && (
                        <ul className="space-y-0.5">
                          {shown.notes.map((note) => <li key={note.kind}>{noteText(words, note, row, labels)}</li>)}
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
        <summary className="cursor-pointer select-none">{t('limits_title')}</summary>
        <ul className="mt-2 list-disc space-y-1 ps-5">
          {LIMITS.map((key) => <li key={key}>{t(key)}</li>)}
        </ul>
      </details>
    </div>
  );
}

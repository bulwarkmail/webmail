'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Lock, Plus, RotateCcw } from '@/components/icons';
import { SettingsSection, SettingItem, ToggleSwitch, Select } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/admin/badge';
import { AdminLink } from '@/components/admin/admin-link';
import { inputClass, RevertButton } from '@/components/admin/config-items';
import { chipClass, scopeMatchSummary } from '@/components/admin/org/org-page';
import { EVERYONE, useOrgScopeStore } from '@/components/admin/org/use-org-policy-draft';
import { TagDefaults } from '@/components/admin/policy/tag-defaults';
import { useSettingText } from '@/components/admin/policy/setting-text';
import type { SettingRestriction, SettingsPolicy } from '@/lib/admin/types';
import { restrictionKeysForPage, type RestrictionKeyDef } from '@/lib/admin/restriction-keys';
import {
  PRESETTABLE_SETTINGS,
  TAGS_DEFAULT_KEY,
  defaultAt,
  effectiveDefault,
  isLockableSetting,
  otherDefaultKeys,
  parseFreeSettingValue,
  presettableSetting,
  restrictionAt,
  withDefaultAt,
  withRestrictionAt,
  type PolicySettingValue,
  type PresettableSetting,
} from '@/lib/admin/policy-settings';
import { toastDurationAtLeast } from '@/lib/accessibility-settings';
import { cn } from '@/lib/cn';
import { useAdminNavText } from '@/components/admin/admin-nav-text';

type PolicyChange = (change: (policy: SettingsPolicy) => SettingsPolicy) => void;

interface SectionProps {
  policy: SettingsPolicy;
  onChange: PolicyChange;
}

const subLabelClass = 'mt-2 text-xs font-semibold text-muted-foreground';
const groupLabelClass = 'mt-4 text-sm font-medium text-foreground';
const noteClass = 'text-xs text-muted-foreground';

// The lock list leaves out what the store would not lock anyway.
const LOCKABLE = restrictionKeysForPage('policy').filter((def) => isLockableSetting(def.key));

/** Minimums the toast duration lock offers; 5 seconds is already the default. */
const TOAST_MINIMUMS = [10, 20, 60];

/** The scope this page edits: the one picked on any Organisation page, if it still exists. */
export function useScopeId(policy: SettingsPolicy): [string, (id: string) => void] {
  const scopeId = useOrgScopeStore((s) => s.scopeId);
  const setScopeId = useOrgScopeStore((s) => s.setScopeId);
  const exists = scopeId === EVERYONE || (policy.scopes ?? []).some((s) => s.id === scopeId);
  return [exists ? scopeId : EVERYONE, setScopeId];
}

/** Everyone or one domain or group scope, for the locks and presets below it. */
export function ScopePicker({ policy, scopeId, onPick }: { policy: SettingsPolicy; scopeId: string; onPick: (id: string) => void }) {
  const t = useTranslations('admin.policy');
  const tOrg = useTranslations('admin.org');
  const scopes = policy.scopes ?? [];
  if (scopes.length === 0) return null;
  const scope = scopes.find((s) => s.id === scopeId);
  return (
    <div className="rounded-md border border-border bg-muted/30 p-3">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={tOrg('applies_to')}>
        <span className="me-1 text-xs font-medium text-muted-foreground">{tOrg('applies_to')}</span>
        <button type="button" aria-pressed={scopeId === EVERYONE} className={chipClass(scopeId === EVERYONE)} onClick={() => onPick(EVERYONE)}>
          {tOrg('everyone')}
        </button>
        {scopes.map((s) => (
          <button
            key={s.id}
            type="button"
            aria-pressed={scopeId === s.id}
            className={chipClass(scopeId === s.id)}
            title={scopeMatchSummary(s, tOrg('matches_nobody'))}
            onClick={() => onPick(s.id)}
          >
            {s.label}
          </button>
        ))}
        <AdminLink href="/admin/organisation" className="ms-auto text-xs text-muted-foreground underline-offset-2 hover:underline">
          {tOrg('manage_scopes')}
        </AdminLink>
      </div>
      {scope && (
        <p className="mt-2 text-xs text-muted-foreground">
          {t('scope_note', { scope: scopeMatchSummary(scope, tOrg('matches_nobody')) })}
        </p>
      )}
    </div>
  );
}

/** "From Everyone: On" under a row, with a way back to Everyone's value. */
export function InheritLine({ scoped, own, everyone, onReset }: { scoped: boolean; own: boolean; everyone: string; onReset: () => void }) {
  const t = useTranslations('admin.policy');
  const tOrg = useTranslations('admin.org');
  if (!scoped) return null;
  return (
    <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <span>{tOrg(own ? 'everyone_value' : 'inherited_value')} {everyone}</span>
      {own && (
        <button type="button" onClick={onReset} className="inline-flex items-center gap-1 underline-offset-2 hover:underline">
          <RotateCcw className="h-3 w-3" /> {t('use_everyone')}
        </button>
      )}
    </p>
  );
}

/**
 * The input for one setting's value: a switch, a list of its values, a
 * number or a text field. `ariaLabel` names it when the row holds more
 * than this one field.
 */
export function SettingValueInput({ setting, value, onChange, ariaLabel }: {
  setting: PresettableSetting;
  value: unknown;
  onChange: (value: PolicySettingValue) => void;
  ariaLabel?: string;
}) {
  const t = useTranslations('admin.policy');
  const text = useSettingText();
  if (setting.type === 'boolean') {
    return <ToggleSwitch checked={value === true} onChange={onChange} ariaLabel={ariaLabel} />;
  }
  if (setting.type === 'enum' && setting.options) {
    const options = setting.options.map((o) => ({ value: String(o.value), label: text.option(o) }));
    // A value from a hand-written policy.json that isn't one of the choices
    // stays visible instead of silently showing another one.
    if (value !== undefined && !setting.options.some((o) => o.value === value)) {
      options.unshift({ value: String(value), label: t('not_valid', { value: String(value) }) });
    }
    return (
      <Select
        value={String(value ?? '')}
        ariaLabel={ariaLabel}
        onChange={(raw) => {
          const option = setting.options!.find((o) => String(o.value) === raw);
          if (option) onChange(option.value);
        }}
        options={options}
      />
    );
  }
  if (setting.type === 'number') {
    return (
      <input
        type="number"
        aria-label={ariaLabel}
        value={typeof value === 'number' ? value : ''}
        onChange={(e) => { if (e.target.value !== '' && Number.isFinite(Number(e.target.value))) onChange(Number(e.target.value)); }}
        className={cn(inputClass, 'w-28')}
      />
    );
  }
  return (
    <input
      type="text"
      aria-label={ariaLabel}
      autoComplete="off"
      spellCheck={false}
      value={typeof value === 'string' ? value : ''}
      onChange={(e) => onChange(e.target.value)}
      className={cn(inputClass, 'w-full min-w-0 sm:w-64')}
    />
  );
}

function LockRow({ def, policy, scopeId, onChange }: { def: RestrictionKeyDef; policy: SettingsPolicy; scopeId: string; onChange: PolicyChange }) {
  const t = useTranslations('admin.policy');
  const tOrg = useTranslations('admin.org');
  const text = useSettingText();
  const locale = useLocale();
  const { value, own, everyone } = restrictionAt(policy, scopeId, def.key);
  const current: SettingRestriction = value ?? {};
  const modes = def.modes ?? ['locked', 'hidden'];
  const setting = presettableSetting(def.key);
  const label = text.name(def);
  const set = (patch: SettingRestriction) =>
    onChange((p) => withRestrictionAt(p, scopeId, def.key, { ...current, ...patch }));
  const lockTo = () => effectiveDefault(policy, scopeId, def.key) as PolicySettingValue | undefined;

  /** Everyone's restriction, under a scope's row: "locked to Off, hidden" or "users choose". */
  const describe = (r: SettingRestriction | undefined): string => {
    if (!r) return tOrg('restriction_free');
    const parts: string[] = [];
    if (r.locked) parts.push(r.value === undefined ? t('restriction_locked_no_value') : t('restriction_locked_to', { value: text.value(def.key, r.value) }));
    if (typeof r.min === 'number') parts.push(t('restriction_min_seconds', { count: r.min }));
    if (r.hidden) parts.push(tOrg('restriction_hidden'));
    return parts.length ? new Intl.ListFormat(locale, { type: 'unit' }).format(parts) : tOrg('restriction_free');
  };

  return (
    <SettingItem label={label} description={text.description(def)}>
      <div className="flex flex-col items-start gap-2 sm:items-end">
        <div className="flex flex-wrap items-center gap-3">
          {modes.includes('locked') && (
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                className="rounded border-input"
                checked={!!current.locked}
                onChange={(e) => set(e.target.checked ? { locked: true, value: current.value ?? lockTo() } : { locked: false })}
              />
              <Lock className="h-3 w-3" /> {tOrg('lock')}
            </label>
          )}
          {modes.includes('locked') && current.locked && setting && current.value !== undefined && (
            <span className="flex items-center gap-1.5">
              <span className="text-xs text-muted-foreground" aria-hidden="true">{t('lock_users_get')}</span>
              <SettingValueInput
                setting={setting}
                value={current.value}
                ariaLabel={t('lock_value_for', { name: label })}
                onChange={(v) => set({ value: v })}
              />
            </span>
          )}
          {modes.includes('min') && (
            <Select
              value={typeof current.min === 'number' ? String(current.min) : ''}
              ariaLabel={t('lock_minimum_for', { name: label })}
              onChange={(raw) => set({ min: raw === '' ? undefined : Number(raw) })}
              options={[
                { value: '', label: t('lock_no_minimum') },
                ...TOAST_MINIMUMS.map((seconds) => ({ value: String(seconds), label: t('lock_at_least', { count: seconds }) })),
                ...(typeof current.min === 'number' && !TOAST_MINIMUMS.includes(current.min)
                  ? [{ value: String(current.min), label: t('lock_at_least', { count: current.min }) }]
                  : []),
              ]}
            />
          )}
          {modes.includes('hidden') && (
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
              <input type="checkbox" className="rounded border-input" checked={!!current.hidden} onChange={(e) => set({ hidden: e.target.checked })} />
              {tOrg('hide')}
            </label>
          )}
        </div>
        {current.locked && current.value === undefined && (
          // Locks from before the value picker, or from a hand-written
          // policy.json, freeze whatever each user had.
          <p className={cn(noteClass, 'flex flex-wrap items-center gap-1.5')}>
            <span>{t('lock_no_value')}</span>
            {lockTo() !== undefined && (
              <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => set({ value: lockTo() })}>
                {t('lock_to', { value: text.value(def.key, lockTo()) })}
              </button>
            )}
          </p>
        )}
        <InheritLine
          scoped={scopeId !== EVERYONE}
          own={own}
          everyone={describe(everyone)}
          onReset={() => onChange((p) => withRestrictionAt(p, scopeId, def.key, undefined))}
        />
      </div>
    </SettingItem>
  );
}

/**
 * Lock a setting to a value, set a minimum, or hide it from users' settings.
 * Edits Everyone or the domain or group scope picked at the top.
 */
export function LockedSettingsSection({ policy, onChange }: SectionProps) {
  const nav = useAdminNavText();
  const t = useTranslations('admin.policy');
  const text = useSettingText();
  const [scopeId, setScopeId] = useScopeId(policy);
  const categories = [...new Set(LOCKABLE.map((s) => s.category))];
  return (
    <SettingsSection
      id="restrictions"
      title={nav.section('policy', 'restrictions')}
      description={t('locks_description')}
    >
      <ScopePicker policy={policy} scopeId={scopeId} onPick={setScopeId} />
      {categories.map((category) => (
        <div key={category}>
          <p className={subLabelClass}>{text.category(category)}</p>
          {category === 'Accessibility' && <p className={cn(noteClass, 'mt-1')}>{t('locks_unlockable_note')}</p>}
          {LOCKABLE.filter((s) => s.category === category).map((def) => (
            <LockRow key={def.key} def={def} policy={policy} scopeId={scopeId} onChange={onChange} />
          ))}
        </div>
      ))}
    </SettingsSection>
  );
}

function DefaultRow({ setting, policy, scopeId, onChange }: { setting: PresettableSetting; policy: SettingsPolicy; scopeId: string; onChange: PolicyChange }) {
  const t = useTranslations('admin.policy');
  const text = useSettingText();
  const preset = defaultAt(policy, scopeId, setting.key);
  const shown = preset.value !== undefined ? preset.value : setting.defaultValue;
  const restriction = restrictionAt(policy, scopeId, setting.key).value;
  const scoped = scopeId !== EVERYONE;
  const set = (value: PolicySettingValue | undefined) => onChange((p) => withDefaultAt(p, scopeId, setting.key, value));

  let conflict: string | null = null;
  if (restriction?.locked && restriction.value !== undefined && isLockableSetting(setting.key)) {
    conflict = t('defaults_locked_above', { value: text.value(setting.key, restriction.value) });
  } else if (setting.key === 'toastDuration' && typeof restriction?.min === 'number' && typeof shown === 'number'
    && !toastDurationAtLeast(shown, restriction.min)) {
    conflict = t('defaults_below_minimum', { count: restriction.min });
  }

  return (
    <SettingItem
      label={text.name(setting)}
      description={preset.own ? t('defaults_built_in', { value: text.value(setting.key, setting.defaultValue) }) : undefined}
    >
      <div className="flex flex-col items-start gap-1 sm:items-end">
        <div className="flex w-full items-center gap-1.5 sm:w-auto">
          {preset.own && <Badge tone="accent">{t('badge_set')}</Badge>}
          <SettingValueInput setting={setting} value={shown} onChange={set} />
          {preset.own && <RevertButton onClick={() => set(undefined)} title={t(scoped ? 'use_everyone' : 'remove_default')} />}
        </div>
        {scoped && !preset.own && preset.everyone !== undefined && (
          <p className={noteClass}>{t('defaults_from_everyone')}</p>
        )}
        {conflict && <p className="text-xs text-amber-700 dark:text-amber-400">{conflict}</p>}
      </div>
    </SettingItem>
  );
}

const KEY_RE = /^[A-Za-z][A-Za-z0-9]*$/;

/** Presets for settings the editor has no row for, from policy.json or typed in. */
function OtherDefaults({ policy, scopeId, onChange }: { policy: SettingsPolicy; scopeId: string; onChange: PolicyChange }) {
  const t = useTranslations('admin.policy');
  const [key, setKey] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState<'other_error_key' | 'other_error_taken' | null>(null);
  const keys = otherDefaultKeys(policy, scopeId);
  const defaults = (scopeId === EVERYONE
    ? policy.defaults
    : (policy.scopes ?? []).find((s) => s.id === scopeId)?.policy.defaults) ?? {};

  const add = () => {
    const name = key.trim();
    if (!KEY_RE.test(name)) { setError('other_error_key'); return; }
    if (presettableSetting(name) || name === TAGS_DEFAULT_KEY) { setError('other_error_taken'); return; }
    setError(null);
    onChange((p) => withDefaultAt(p, scopeId, name, parseFreeSettingValue(text)));
    setKey('');
    setText('');
  };

  return (
    <div>
      <p className={subLabelClass}>{t('other_title')}</p>
      <p className={cn(noteClass, 'mt-1')}>
        {t('other_description', { true_value: 'true', false_value: 'false' })}
      </p>
      {keys.map((name) => {
        const value = defaults[name];
        const type = typeof value === 'boolean' ? 'boolean' : typeof value === 'number' ? 'number' : 'text';
        const setting: PresettableSetting = { key: name, label: name, category: 'Other', type, defaultValue: '' };
        return (
          <SettingItem key={name} label={name}>
            <div className="flex w-full items-center gap-1.5 sm:w-auto">
              <SettingValueInput setting={setting} value={value} onChange={(v) => onChange((p) => withDefaultAt(p, scopeId, name, v))} />
              <RevertButton onClick={() => onChange((p) => withDefaultAt(p, scopeId, name, undefined))} title={t('remove_default')} />
            </div>
          </SettingItem>
        );
      })}
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label className="block">
          <span className="mb-1 block text-[0.6875rem] font-medium text-muted-foreground">{t('other_key')}</span>
          <input type="text" value={key} onChange={(e) => setKey(e.target.value)} placeholder="dateFormat" autoComplete="off" spellCheck={false}
            className={cn(inputClass, 'w-48 font-mono')} />
        </label>
        <label className="block">
          <span className="mb-1 block text-[0.6875rem] font-medium text-muted-foreground">{t('other_value')}</span>
          <input type="text" value={text} onChange={(e) => setText(e.target.value)} placeholder="iso" autoComplete="off" spellCheck={false}
            className={cn(inputClass, 'w-40')} />
        </label>
        <Button type="button" variant="outline" size="sm" className="h-9 gap-1.5 text-xs" onClick={add}>
          <Plus className="h-3.5 w-3.5" /> {t('other_add')}
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {error === 'other_error_key' ? t('other_error_key', { example: 'dateFormat' }) : t('other_error_taken')}
        </p>
      )}
    </div>
  );
}

/**
 * Presets: the value each setting starts with for users who haven't
 * changed it themselves. Every option on Settings > Accessibility can be
 * preset here, including the ones that can't be locked.
 */
export function PolicyDefaultsSection({ policy, onChange }: SectionProps) {
  const t = useTranslations('admin.policy');
  const text = useSettingText();
  const [scopeId, setScopeId] = useScopeId(policy);
  const categories = [...new Set(PRESETTABLE_SETTINGS.map((s) => s.category))];
  return (
    <SettingsSection
      id="defaults"
      title={t('defaults_title')}
      description={t('defaults_description')}
    >
      <ScopePicker policy={policy} scopeId={scopeId} onPick={setScopeId} />
      {categories.map((category) => {
        const settings = PRESETTABLE_SETTINGS.filter((s) => s.category === category);
        const groups = [...new Set(settings.map((s) => s.group ?? ''))];
        return (
          <div key={category} data-testid={`defaults-${category}`}>
            <p className={subLabelClass}>{text.category(category)}</p>
            {category === 'Accessibility' && (
              <p className={cn(noteClass, 'mt-1')}>
                {t('defaults_accessibility_note')}
              </p>
            )}
            {groups.map((name) => (
              <div key={name || category}>
                {name && <p className={groupLabelClass}>{text.group({ group: name, groupKey: settings.find((s) => s.group === name)?.groupKey })}</p>}
                {settings.filter((s) => (s.group ?? '') === name).map((setting) => (
                  <DefaultRow key={setting.key} setting={setting} policy={policy} scopeId={scopeId} onChange={onChange} />
                ))}
              </div>
            ))}
          </div>
        );
      })}
      <TagDefaults policy={policy} scopeId={scopeId} onChange={onChange} />
      <OtherDefaults policy={policy} scopeId={scopeId} onChange={onChange} />
    </SettingsSection>
  );
}

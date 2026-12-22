'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, ChevronDown, ChevronRight, ChevronUp, Plus, RotateCcw, X } from '@/components/icons';
import { SettingItem, SettingsSection, ToggleSwitch } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import {
  DEFAULT_ORGANISATION_POLICY,
  LABEL_SENSITIVITIES,
  isLabelExtraHeaderName,
  type ClassificationLabel,
  type LabelSensitivity,
  type OrganisationPolicy,
} from '@/lib/admin/organisation-policy';
import { LABEL_PRESETS, type LabelPreset } from '@/lib/classification/presets';
import { cn } from '@/lib/cn';
import { generateUUID } from '@/lib/uuid';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { docsLinkClass } from '@/components/admin/docs-link';
import { warningNoteClass } from '@/components/admin/config-items';

type Labels = OrganisationPolicy['labels'];
const KEYS = ['list', 'defaultId', 'required', 'extraHeader'] as const;
const DOCS_URL = 'https://bulwarkmail.org/docs/guides/organisation/classification-labels';
/** Same cap as the sanitiser. */
const MAX_LABELS = 50;

const inputClass =
  'block w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground ' +
  'placeholder:text-muted-foreground hover:border-muted-foreground focus-visible:outline-hidden focus-visible:border-ring';
const labelClass = 'mb-1 block text-xs font-medium text-foreground';
/** Header names, as written into the mail. */
const MARKING_HEADER = 'SIO-Label';
const SENSITIVITY_HEADER = 'Sensitivity';
const EXTRA_HEADER_EXAMPLE = 'X-Classification';
const PURVIEW_HEADER = 'msip_labels';
const PRESET_KEYS: Record<LabelPreset['id'], string> = {
  generic: 'preset_generic',
  'german-public-sector': 'preset_german_public_sector',
};

/** The VS-NfD warning, here and in the docs. */
function VsNfdWarning() {
  const t = useTranslations('admin.org.labels');
  return (
    <div className={warningNoteClass} data-testid="org-labels-vsnfd-warning">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <p>{t('vsnfd_warning')}</p>
    </div>
  );
}

function LabelEditor({ label, index, count, extraHeader, onChange, onMove, onRemove }: {
  label: ClassificationLabel;
  index: number;
  count: number;
  extraHeader: string;
  onChange: (label: ClassificationLabel) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
}) {
  const t = useTranslations('admin.org.labels');
  const tCommon = useTranslations('common');
  const id = useId();
  const [open, setOpen] = useState(!label.name);
  const set = (patch: Partial<ClassificationLabel>) => onChange({ ...label, ...patch });
  const name = label.name || t('new_label');
  // The header values themselves; Outlook shows Company-Confidential as Confidential.
  const sensitivityName = (value: LabelSensitivity) =>
    value === '' ? t('none') : value === 'Company-Confidential' ? t('sensitivity_outlook', { value }) : value;
  return (
    <li className="rounded-md border border-border" data-testid="org-label-item">
      <div className="flex items-center gap-1 p-2">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-1 text-start text-sm hover:bg-muted"
        >
          {open ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
          <span className="h-3 w-3 shrink-0 rounded-full border border-black/10" style={{ backgroundColor: label.color }} aria-hidden="true" />
          <span className={cn('truncate font-medium', !label.name && 'text-muted-foreground')}>{name}</span>
          {label.subjectPrefix && <span className="hidden truncate text-xs text-muted-foreground sm:inline">{label.subjectPrefix}</span>}
        </button>
        <Button type="button" variant="ghost" size="sm" className="h-8 px-2" disabled={index === 0} onClick={() => onMove(-1)} aria-label={tCommon('move_item_up', { name })}>
          <ChevronUp className="h-4 w-4" />
        </Button>
        <Button type="button" variant="ghost" size="sm" className="h-8 px-2" disabled={index === count - 1} onClick={() => onMove(1)} aria-label={tCommon('move_item_down', { name })}>
          <ChevronDown className="h-4 w-4" />
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onRemove} className="h-8 px-2 hover:text-red-600" aria-label={t('remove_named', { name })}>
          <X className="h-4 w-4" />
        </Button>
      </div>
      {!label.name.trim() && <p className="px-3 pb-2 text-xs text-red-600 dark:text-red-400">{t('name_missing')}</p>}
      {open && (
        <div className="grid grid-cols-1 gap-3 border-t border-border p-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${id}-name`} className={labelClass}>{t('name')}</label>
            <input id={`${id}-name`} data-testid="org-label-name" className={inputClass} value={label.name} maxLength={100} onChange={(e) => set({ name: e.target.value })} />
          </div>
          <div>
            <label htmlFor={`${id}-color`} className={labelClass}>{t('color')}</label>
            <div className="flex items-center gap-2">
              <input id={`${id}-color`} type="color" className="h-9 w-12 shrink-0 cursor-pointer rounded border border-input bg-background" value={label.color} onChange={(e) => set({ color: e.target.value.toLowerCase() })} />
              <span className="font-mono text-xs text-muted-foreground">{label.color}</span>
            </div>
          </div>
          <div className="sm:col-span-2">
            <label htmlFor={`${id}-description`} className={labelClass}>{t('description_field')}</label>
            <input id={`${id}-description`} className={inputClass} value={label.description} maxLength={1000} placeholder={t('description_placeholder')} onChange={(e) => set({ description: e.target.value })} />
          </div>
          <div>
            <label htmlFor={`${id}-marking`} className={labelClass}>{t('marking', { header: MARKING_HEADER })}</label>
            <input id={`${id}-marking`} data-testid="org-label-marking" className={inputClass} value={label.marking} maxLength={200} placeholder={label.name.toUpperCase() || t('marking_placeholder')} onChange={(e) => set({ marking: e.target.value.replace(/["\\]/g, '') })} />
            <p className="mt-1 text-xs text-muted-foreground">{t('marking_hint')}</p>
          </div>
          <div>
            <label htmlFor={`${id}-sensitivity`} className={labelClass}>{t('sensitivity', { header: SENSITIVITY_HEADER })}</label>
            <select id={`${id}-sensitivity`} data-testid="org-label-sensitivity" className={inputClass} value={label.sensitivity} onChange={(e) => set({ sensitivity: e.target.value as LabelSensitivity })}>
              {LABEL_SENSITIVITIES.map((value) => <option key={value} value={value}>{sensitivityName(value)}</option>)}
            </select>
            <p className="mt-1 text-xs text-muted-foreground">{t('sensitivity_hint')}</p>
          </div>
          <div>
            <label htmlFor={`${id}-prefix`} className={labelClass}>{t('prefix')}</label>
            <input id={`${id}-prefix`} data-testid="org-label-prefix" className={inputClass} value={label.subjectPrefix} maxLength={60} placeholder={t('prefix_placeholder')} onChange={(e) => set({ subjectPrefix: e.target.value })} />
            <p className="mt-1 text-xs text-muted-foreground">{t('prefix_hint')}</p>
          </div>
          <SettingItem label={t('encryption')} description={t('encryption_hint')}>
            <ToggleSwitch checked={!!label.requireEncryption} onChange={(requireEncryption) => set({ requireEncryption })} testId="org-label-encryption" />
          </SettingItem>
          {extraHeader && (
            <div>
              <label htmlFor={`${id}-extra`} className={labelClass}>{t('extra_value', { header: extraHeader })}</label>
              <input id={`${id}-extra`} data-testid="org-label-extra" className={inputClass} value={label.extraHeaderValue} maxLength={500} onChange={(e) => set({ extraHeaderValue: e.target.value })} />
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * Organisation > Classification (enterprise pack item 3): the labels users
 * pick in the composer (policy.json `organisation.labels`), the default,
 * whether a label is required, and an extra header for gateways. A scope
 * that sets labels replaces Everyone's scheme as a whole, so the scope
 * either uses Everyone's labels or has all of its own.
 */
export function LabelsSection({ draft }: { draft: OrgPolicyDraft }) {
  const t = useTranslations('admin.org.labels');
  const nav = useAdminNavText();
  const id = useId();
  const inScope = !!draft.scope;
  const scopeOwn = inScope && KEYS.some((key) => draft.orgValue('labels', key).own);
  const editing = !inScope || scopeOwn;
  const value = <K extends keyof Labels>(key: K): Labels[K] => {
    const v = draft.orgValue('labels', key);
    if (!inScope) return v.value;
    if (!scopeOwn) return v.everyone;
    return v.own ? v.value : DEFAULT_ORGANISATION_POLICY.labels[key];
  };
  const everyone = {
    list: draft.orgValue('labels', 'list').everyone,
  };
  const list = value('list');
  const defaultId = value('defaultId');
  const required = value('required');
  const extraHeader = value('extraHeader');

  const set = <K extends keyof Labels>(key: K, next: Labels[K]) => draft.setOrgValue('labels', key, next);
  const setAll = (labels: Labels) => { for (const key of KEYS) draft.setOrgValue('labels', key, labels[key] as never); };
  const useOwn = () => setAll(JSON.parse(JSON.stringify({
    list: everyone.list,
    defaultId: draft.orgValue('labels', 'defaultId').everyone,
    required: draft.orgValue('labels', 'required').everyone,
    extraHeader: draft.orgValue('labels', 'extraHeader').everyone,
  })) as Labels);
  const useEveryone = () => { for (const key of KEYS) draft.clearOrgValue('labels', key); };

  const setList = (next: ClassificationLabel[]) => {
    set('list', next);
    if (defaultId && !next.some((l) => l.id === defaultId)) set('defaultId', '');
    if (next.length === 0 && required) set('required', false);
  };
  const add = () => setList([...list, { id: generateUUID().slice(0, 12), name: '', color: '#6b7280', description: '', marking: '', sensitivity: '', subjectPrefix: '', extraHeaderValue: '' }]);
  const change = (index: number, label: ClassificationLabel) => setList(list.map((l, i) => (i === index ? label : l)));
  const remove = (index: number) => setList(list.filter((_, i) => i !== index));
  const move = (index: number, delta: -1 | 1) => {
    const next = [...list];
    const [item] = next.splice(index, 1);
    next.splice(index + delta, 0, item);
    setList(next);
  };
  const applyPreset = (presetId: string) => {
    const preset = LABEL_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    set('list', JSON.parse(JSON.stringify(preset.list)));
    set('defaultId', preset.defaultId);
  };

  // The extra header name is typed freely and stored once it is a valid name.
  // A new stored value (a load, a scope switch) replaces the text during
  // render: an effect would run after mount and could wipe what was typed.
  const [headerText, setHeaderText] = useState(extraHeader);
  const [headerFrom, setHeaderFrom] = useState(extraHeader);
  if (headerFrom !== extraHeader) {
    setHeaderFrom(extraHeader);
    setHeaderText(extraHeader);
  }
  const headerInvalid = headerText.trim() !== '' && !isLabelExtraHeaderName(headerText);
  const onHeader = (text: string) => {
    setHeaderText(text);
    const next = text.trim();
    if (next === '' || isLabelExtraHeaderName(next)) set('extraHeader', next);
  };

  return (
    <SettingsSection
      id="labels"
      title={nav.section('org-labels', 'labels')}
      description={t('description')}
    >
      <div className="space-y-4">
        <VsNfdWarning />

        {inScope && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-sm" data-testid="org-labels-scope">
            <span>{scopeOwn ? t('scope_own') : t('scope_inherits')}</span>
            {scopeOwn ? (
              <Button type="button" variant="outline" size="sm" onClick={useEveryone}>
                <RotateCcw className="me-1 h-3.5 w-3.5" /> {t('use_everyone')}
              </Button>
            ) : (
              <Button type="button" variant="outline" size="sm" onClick={useOwn} data-testid="org-labels-own">
                {t('set_own')}
              </Button>
            )}
          </div>
        )}

        {editing ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor={`${id}-preset`} className="text-sm text-muted-foreground">{t('preset')}</label>
              <select
                id={`${id}-preset`}
                data-testid="org-labels-preset"
                className="h-9 max-w-full rounded-md border border-input bg-background px-2 text-sm"
                value=""
                onChange={(e) => applyPreset(e.target.value)}
              >
                <option value="">{t('preset_choose')}</option>
                {LABEL_PRESETS.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {t(PRESET_KEYS[preset.id], { labels: preset.list.map((l) => l.name).join(' / ') })}
                  </option>
                ))}
              </select>
              <span className="text-xs text-muted-foreground">{t('preset_hint')}</span>
            </div>

            {list.length === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="org-labels-empty">{t('empty')}</p>
            ) : (
              <ul className="space-y-2" data-testid="org-labels-list">
                {list.map((label, index) => (
                  <LabelEditor
                    key={label.id}
                    label={label}
                    index={index}
                    count={list.length}
                    extraHeader={extraHeader}
                    onChange={(l) => change(index, l)}
                    onMove={(delta) => move(index, delta)}
                    onRemove={() => remove(index)}
                  />
                ))}
              </ul>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" variant="outline" size="sm" onClick={add} disabled={list.length >= MAX_LABELS} data-testid="org-labels-add">
                <Plus className="me-1 h-4 w-4" /> {t('add')}
              </Button>
              {list.length >= MAX_LABELS && <span className="text-xs text-muted-foreground">{t('max', { count: MAX_LABELS })}</span>}
            </div>

            <div>
              <SettingItem label={t('default')} description={t('default_hint')}>
                <select
                  className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm sm:w-56"
                  data-testid="org-labels-default"
                  value={defaultId}
                  disabled={list.length === 0}
                  onChange={(e) => set('defaultId', e.target.value)}
                >
                  <option value="">{t('none')}</option>
                  {list.filter((l) => l.name.trim()).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
              </SettingItem>
              <SettingItem
                label={t('required')}
                description={t('required_hint')}
              >
                <ToggleSwitch checked={required} disabled={list.length === 0} onChange={(v) => set('required', v)} testId="org-labels-required" />
              </SettingItem>
              <SettingItem
                label={t('extra')}
                description={t('extra_hint', { example: EXTRA_HEADER_EXAMPLE, purview: PURVIEW_HEADER })}
              >
                <div className="flex flex-col items-start gap-1 sm:items-end">
                  <input
                    type="text"
                    spellCheck={false}
                    autoComplete="off"
                    placeholder={EXTRA_HEADER_EXAMPLE}
                    value={headerText}
                    onChange={(e) => onHeader(e.target.value)}
                    aria-invalid={headerInvalid || undefined}
                    data-testid="org-labels-extra-header"
                    className={cn(inputClass, 'sm:w-56', headerInvalid && 'border-red-500')}
                  />
                  {headerInvalid && (
                    <p className="text-xs text-red-600 dark:text-red-400" role="alert">
                      {t('header_invalid')}
                    </p>
                  )}
                </div>
              </SettingItem>
            </div>
          </>
        ) : (
          <div data-testid="org-labels-inherited">
            {everyone.list.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('everyone_none')}</p>
            ) : (
              <ul className="flex flex-wrap gap-2">
                {everyone.list.map((l) => (
                  <li key={l.id} className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-xs">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: l.color }} aria-hidden="true" />
                    {l.name}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <p className="text-xs text-muted-foreground">
          {t('no_label_note')}{' '}
          <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className={docsLinkClass}>
            {t('docs')}
          </a>
        </p>
      </div>
    </SettingsSection>
  );
}

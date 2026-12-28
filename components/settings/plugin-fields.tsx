'use client';

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Eye, EyeOff } from '@/components/icons';
import { Input } from '@/components/ui/input';
import { InfoTip } from '@/components/ui/term';
import { TagInput } from '@/components/ui/tag-input';
import { useTimeoutWhileMounted } from '@/hooks/use-timeout-while-mounted';
import { useGatedPageLinks } from '@/hooks/use-gated-page-links';
import { gateLinkClick } from '@/lib/plugin-hook-result';
import { isComposingKey } from '@/lib/composing-key';
import { cn } from '@/lib/cn';
import {
  fieldHelp, fieldProblem, groupFields, isFieldShown, listEntryProblem, parseNumber, selectOptions, tidyListEntry,
  type FieldProblem, type PluginField,
} from '@/lib/plugin-setting-fields';
import { Select, SettingItem, ToggleSwitch } from './settings-section';

/** Looks a plugin's text up in its own translations; text without an entry is shown as written. */
export type Translate = (text: string) => string;

/**
 * How a field hands its value on. `blur`: text and numbers when the field is
 * left or Enter is pressed, and only valid values, like the app's own
 * settings (the user's form saves each change). `change`: every keystroke,
 * valid or not, for a form with a Save button (the admin's).
 */
export type CommitMode = 'blur' | 'change';

interface PluginFieldGroupsProps {
  schema: Record<string, PluginField>;
  values: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
  translate: Translate;
  commit: CommitMode;
  /** Secrets the server already has: the field says so instead of showing them. */
  storedSecrets?: ReadonlySet<string>;
  /** Show every problem now, not only in fields the user has left (the admin pressed Save). */
  showErrors?: boolean;
  /** Prefix for the fields' ids, unique on the page. */
  idPrefix: string;
}

/** One group of a plugin's settings: its heading (null for the fields without a group, translated otherwise) and its rows. */
export interface PluginFieldGroup {
  heading: string | null;
  key: string;
  rows: ReactNode[];
}

/**
 * A plugin's settings form, drawn from its manifest with the app's own
 * settings rows and controls, in its groups for the page to lay out. One
 * renderer for the user's settings and the admin's plugin config. Fields
 * whose `visibleWhen` doesn't hold are left out, and groups left empty.
 */
export function pluginFieldGroups({ schema, values, onChange, translate, commit, storedSecrets, showErrors, idPrefix }: PluginFieldGroupsProps): PluginFieldGroup[] {
  return groupFields(schema).flatMap(({ group, keys }) => {
    const shown = keys.filter((key) => isFieldShown(key, schema, values));
    if (shown.length === 0) return [];
    const rows = shown.map((key, i) => {
      const field = schema[key];
      // A field that depends on the row right above it sits under it, as
      // the app draws a sub-option of a switch.
      const deps = field.visibleWhen ? Object.keys(field.visibleWhen) : [];
      const nested = deps.length === 1 && i > 0 && deps[0] === shown[i - 1] && !schema[shown[i - 1]].visibleWhen;
      return (
        <PluginFieldRow
          key={key}
          id={`${idPrefix}-${key}`}
          field={field}
          value={values[key]}
          onChange={(value) => onChange(key, value)}
          translate={translate}
          commit={commit}
          stored={storedSecrets?.has(key) ?? false}
          showErrors={showErrors}
          nested={nested}
        />
      );
    });
    return [{ heading: group === null ? null : translate(group), key: group ?? '', rows }];
  });
}

/** Every problem in the shown fields, for a form that saves everything at once. */
export function pluginFieldProblems(schema: Record<string, PluginField>, values: Record<string, unknown>, storedSecrets?: ReadonlySet<string>): Record<string, FieldProblem> {
  const out: Record<string, FieldProblem> = {};
  for (const [key, field] of Object.entries(schema)) {
    if (!isFieldShown(key, schema, values)) continue;
    // A stored secret left empty keeps what the server has.
    if (field.type === 'secret' && !values[key] && storedSecrets?.has(key)) continue;
    const problem = fieldProblem(field, values[key]);
    if (problem) out[key] = problem;
  }
  return out;
}

function useProblemText(field: PluginField, translate: Translate) {
  const t = useTranslations('plugin_fields');
  return (problem: FieldProblem): string => {
    const example = field.placeholder ? translate(field.placeholder) : '';
    switch (problem.code) {
      case 'required': return t('error_required');
      case 'required_list': return t('error_required_list');
      case 'number':
        if (problem.min !== undefined && problem.max !== undefined) return t('error_number_range', { min: problem.min, max: problem.max });
        if (problem.min !== undefined) return t('error_number_min', { min: problem.min });
        if (problem.max !== undefined) return t('error_number_max', { max: problem.max });
        return t('error_number');
      case 'step': return t('error_step', { step: problem.step });
      case 'email': return t('error_email', { entry: problem.entry });
      case 'domain': return t('error_domain', { entry: problem.entry });
      case 'pattern':
        if (problem.entry !== undefined) {
          if (field.error) return t('error_entry_custom', { entry: problem.entry, message: translate(field.error) });
          return example ? t('error_entry_pattern_example', { entry: problem.entry, example }) : t('error_entry_pattern', { entry: problem.entry });
        }
        if (field.error) return translate(field.error);
        return example ? t('error_pattern_example', { example }) : t('error_pattern');
    }
  };
}

interface RowProps {
  id: string;
  field: PluginField;
  value: unknown;
  onChange: (value: unknown) => void;
  translate: Translate;
  commit: CommitMode;
  stored: boolean;
  showErrors?: boolean;
  nested?: boolean;
}

/**
 * A field's "Learn more" link, which the plugin names: it meets the link
 * checks on every way of opening it (a click, a middle click, the browser's
 * menu), as a link in a message does.
 */
function HelpLink({ url, label }: { url: string; label: string }) {
  const [root, setRoot] = useState<HTMLSpanElement | null>(null);
  useGatedPageLinks(root, url);
  return (
    <span ref={setRoot}>
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="text-primary underline underline-offset-2 hover:text-primary/80"
        onClick={gateLinkClick}
        onAuxClick={gateLinkClick}
      >
        {label}
      </a>
    </span>
  );
}

function textOf(field: PluginField, value: unknown): string {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : String(value);
}

/** One setting: label, description, help and the control its type asks for. */
export function PluginFieldRow({ id, field, value, onChange, translate, commit, stored, showErrors, nested }: RowProps) {
  const t = useTranslations('plugin_fields');
  const problemText = useProblemText(field, translate);
  const label = translate(field.label);
  const help = fieldHelp(field);
  const errorId = `${id}-error`;
  const [touched, setTouched] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [saved, setSaved] = useState(false);
  const later = useTimeoutWhileMounted();
  const inputRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null);

  // Text and numbers are edited as text and handed on when committed.
  const [draft, setDraft] = useState(() => textOf(field, value));
  useEffect(() => {
    // A change from elsewhere (reset, another browser, Discard) shows,
    // unless the user is typing in this field.
    if (field.type === 'secret' && !value && stored) setRevealed(false);
    else if (inputRef.current && inputRef.current === document.activeElement) return;
    setDraft(textOf(field, value));
  }, [field, value, stored]);

  const typedValue = (text: string): unknown => {
    if (field.type !== 'number') return text;
    const n = parseNumber(text);
    if (commit === 'change') return n ?? text.trim();
    return n ?? field.default;
  };
  const draftProblem = field.type === 'string' || field.type === 'secret' || field.type === 'number'
    ? (field.type === 'secret' && !draft && stored ? null : fieldProblem(field, draft))
    : field.type === 'list' ? fieldProblem(field, value) : null;
  const shownProblem = listError ?? ((touched || showErrors) && draftProblem ? problemText(draftProblem) : null);

  // Commit what is typed (blur mode): only a valid value that differs.
  const latest = useRef({ draft, value, draftProblem, onChange });
  latest.current = { draft, value, draftProblem, onChange };
  const commitDraft = (quiet = false): void => {
    const { draft: text, value: current, draftProblem: problem, onChange: change } = latest.current;
    if (commit !== 'blur') return;
    if (problem) {
      if (!quiet) setTouched(true);
      return;
    }
    if (text === textOf(field, current)) return;
    if (field.type === 'secret' && !text && stored) return;
    change(typedValue(text));
    if (!quiet) {
      setSaved(true);
      later(() => setSaved(false), 2000);
    }
  };
  // Leaving the page with a change still typed: it is saved, not dropped.
  const commitRef = useRef(commitDraft);
  commitRef.current = commitDraft;
  useEffect(() => () => commitRef.current(true), []);

  const onText = (text: string) => {
    setDraft(text);
    if (commit === 'change') onChange(typedValue(text));
  };

  const description = field.description || help?.url
    ? (
      <>
        {/* A text the plugin has no translation for stays in its own direction. */}
        {field.description ? <span dir="auto">{translate(field.description)}</span> : null}
        {help?.url && (
          <>
            {field.description ? ' ' : null}
            <HelpLink url={help.url} label={t('learn_more')} />
          </>
        )}
      </>
    )
    : undefined;
  const info = (
    <>
      {field.required && <span aria-hidden="true" className="text-sm text-muted-foreground">*</span>}
      {help?.text && <InfoTip label={t('help_label', { label })} text={translate(help.text)} />}
    </>
  );
  const describedBy = shownProblem ? errorId : undefined;
  const error = shownProblem
    ? <p id={errorId} role="alert" className="mt-1.5 text-xs text-destructive">{shownProblem}</p>
    : null;
  // Said to screen readers; on screen the value stays as typed, like the
  // app's own settings, so nothing moves the field.
  const savedMark = <span className="sr-only" aria-live="polite">{saved ? t('saved') : ''}</span>;
  const placeholder = field.placeholder ? translate(field.placeholder) : undefined;
  const onEnter = (e: KeyboardEvent) => {
    if (isComposingKey(e)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      setTouched(true);
      commitDraft();
    }
  };
  const onBlur = () => {
    setTouched(true);
    commitDraft();
  };

  switch (field.type) {
    case 'boolean':
      return (
        <SettingItem label={label} description={description} info={info} nested={nested}>
          <ToggleSwitch checked={value === true || value === 'true'} onChange={(checked) => onChange(checked)} />
        </SettingItem>
      );

    case 'select': {
      const options = selectOptions(field).map((o) => ({ value: o.value, label: translate(o.label) }));
      const current = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
      const known = options.some((o) => o.value === current);
      // The admin's field may start unset: then it asks for a choice.
      const withChoose = !known ? [{ value: '', label: t('choose') }, ...options] : options;
      return (
        <SettingItem label={label} description={description} info={info} nested={nested}>
          <Select value={known ? current : ''} onChange={(v) => onChange(v)} options={withChoose} className="max-w-full sm:min-w-48" />
        </SettingItem>
      );
    }

    case 'list':
      return (
        <WideRow id={id} label={label} description={description} info={info} nested={nested}>
          <TagInput
            id={id}
            value={Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []}
            onChange={(next) => { setTouched(true); onChange(next); }}
            placeholder={placeholder}
            normalize={(entry) => tidyListEntry(field, entry)}
            validate={(entry) => {
              const problem = listEntryProblem(field, entry);
              return problem ? problemText(problem) : null;
            }}
            onError={setListError}
            removeLabel={(entry) => t('remove_entry', { entry })}
            invalid={!!shownProblem}
            aria-describedby={describedBy}
            aria-required={field.required}
            className="mt-2"
          />
          {error}
        </WideRow>
      );

    case 'string':
      if (field.multiline) {
        return (
          <WideRow id={id} label={label} description={description} info={info} nested={nested}>
            <textarea
              ref={inputRef}
              id={id}
              value={draft}
              onChange={(e) => onText(e.target.value)}
              onBlur={onBlur}
              placeholder={placeholder}
              rows={4}
              dir="auto"
              aria-invalid={shownProblem ? true : undefined}
              aria-describedby={describedBy}
              aria-required={field.required || undefined}
              className={cn(
                'mt-2 block min-h-24 w-full resize-y rounded-md border bg-background px-3 py-2 text-sm leading-relaxed text-foreground',
                'placeholder:text-muted-foreground hover:border-muted-foreground focus-visible:border-ring focus-visible:outline-hidden',
                shownProblem ? 'border-destructive' : 'border-input',
              )}
            />
            {savedMark}
            {error}
          </WideRow>
        );
      }
      return (
        <SettingItem label={label} description={description} info={info} nested={nested}>
          <div>
            <Input
              ref={inputRef}
              id={id}
              value={draft}
              onChange={(e) => onText(e.target.value)}
              onBlur={onBlur}
              onKeyDown={onEnter}
              placeholder={placeholder}
              dir="auto"
              autoComplete="off"
              aria-invalid={shownProblem ? true : undefined}
              aria-describedby={describedBy}
              aria-required={field.required || undefined}
              className={cn('w-full sm:w-64 pointer-coarse:h-11', shownProblem && 'border-destructive')}
            />
            {commit === 'blur' && savedMark}
          </div>
          {error}
        </SettingItem>
      );

    case 'secret':
      return (
        <SettingItem label={label} description={description} info={info} nested={nested}>
          <div>
            <div className="relative w-full sm:w-64">
              <Input
                ref={inputRef}
                id={id}
                type={revealed ? 'text' : 'password'}
                value={draft}
                onChange={(e) => onText(e.target.value)}
                onBlur={onBlur}
                onKeyDown={onEnter}
                placeholder={stored ? t('secret_stored') : placeholder}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={shownProblem ? true : undefined}
                aria-describedby={describedBy}
                aria-required={field.required || undefined}
                className={cn('w-full pe-11 font-mono pointer-coarse:h-11', shownProblem && 'border-destructive')}
              />
              <button
                type="button"
                onClick={() => setRevealed((v) => !v)}
                aria-label={revealed ? t('hide_secret') : t('show_secret')}
                aria-pressed={revealed}
                className="absolute inset-y-0 end-0 flex w-10 items-center justify-center rounded-e-md text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:w-11"
              >
                {revealed ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {commit === 'blur' && savedMark}
          </div>
          {error}
        </SettingItem>
      );

    case 'number': {
      const unitId = `${id}-unit`;
      return (
        <SettingItem label={label} description={description} info={info} nested={nested}>
          <div className="flex items-center gap-2">
            <Input
              ref={inputRef}
              id={id}
              type="number"
              inputMode="decimal"
              value={draft}
              min={field.min}
              max={field.max}
              step={field.step ?? 'any'}
              onChange={(e) => onText(e.target.value)}
              onBlur={onBlur}
              onKeyDown={onEnter}
              placeholder={placeholder}
              aria-invalid={shownProblem ? true : undefined}
              aria-describedby={[field.unit ? unitId : null, describedBy].filter(Boolean).join(' ') || undefined}
              aria-required={field.required || undefined}
              className={cn('w-28 tabular-nums pointer-coarse:h-11', shownProblem && 'border-destructive')}
            />
            {field.unit && <span id={unitId} className="text-sm text-muted-foreground">{translate(field.unit)}</span>}
            {commit === 'blur' && savedMark}
          </div>
          {error}
        </SettingItem>
      );
    }

    default:
      return null;
  }
}

/**
 * A setting whose control needs the whole width (several lines of text, a
 * list): label and description on top, the control under them. Spaced and
 * ruled like a SettingItem.
 */
function WideRow({ id, label, description, info, nested, children }: {
  id: string;
  label: string;
  description?: ReactNode;
  info?: ReactNode;
  nested?: boolean;
  children: ReactNode;
}) {
  const labelId = useId();
  return (
    <div
      data-search-label={label}
      className={cn(
        'border-b border-border py-3 last:border-b-0',
        nested && 'ms-4 border-s-2 border-b-transparent border-s-border ps-3 py-2',
      )}
    >
      <div className="flex items-center gap-1.5">
        <label id={labelId} htmlFor={id} className="text-sm font-medium text-foreground">{label}</label>
        {info}
      </div>
      {description && <p className="mt-1 text-xs text-muted-foreground">{description}</p>}
      {children}
    </div>
  );
}

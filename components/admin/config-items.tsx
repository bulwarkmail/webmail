'use client';

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, RotateCcw } from '@/components/icons';
import { SettingItem, ToggleSwitch } from '@/components/settings/settings-section';
import type { GlossaryId } from '@/components/ui/term';
import { cn } from '@/lib/cn';
import { Badge } from './badge';

/**
 * Rows for the server configuration pages (Server, Authentication,
 * Branding). Each shows where the value comes from and offers to drop an
 * admin override; the page keeps the edits and saves them as one.
 */

export const inputClass =
  'h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground ' +
  'hover:border-muted-foreground focus-visible:outline-hidden focus-visible:border-ring ' +
  'disabled:cursor-not-allowed disabled:opacity-50 transition-colors';

/** A form field that fills its row, with its label above it (the Organisation pages). */
export const blockInputClass =
  'block w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground ' +
  'placeholder:text-muted-foreground hover:border-muted-foreground focus-visible:outline-hidden focus-visible:border-ring';
export const labelClass = 'mb-1 block text-xs font-medium text-foreground';

export function SourceBadge({ source, label }: { source?: string; label?: string }) {
  const t = useTranslations('admin.common');
  if (!source || source === 'default') return null;
  return (
    <Badge tone={source === 'admin' ? 'accent' : 'muted'} title={t(source === 'env' ? 'source_env' : 'source_admin')}>
      {label ?? source}
    </Badge>
  );
}

export function RevertButton({ onClick, title }: { onClick: () => void; title?: string }) {
  const t = useTranslations('admin.common');
  const label = title ?? t('revert');
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className="shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
    >
      <RotateCcw className="h-3.5 w-3.5" />
    </button>
  );
}

interface ConfigItemBase {
  label: string;
  description?: string;
  configKey: string;
  source?: string;
  onChange: (key: string, value: unknown) => void;
  onRevert?: (key: string) => void;
  /** Rows that only matter in unusual setups, hidden behind the Advanced switch. */
  advanced?: boolean;
  /** A technical term in the label that gets an info button with its explanation. */
  term?: GlossaryId;
}

interface ConfigTextItemProps extends ConfigItemBase {
  value: string | undefined | null;
  placeholder?: string;
  type?: 'text' | 'url' | 'password' | 'number';
  mono?: boolean;
}

export function ConfigTextItem({ label, description, configKey, value, source, onChange, onRevert, placeholder, type = 'text', mono, advanced, term }: ConfigTextItemProps) {
  return (
    <SettingItem label={label} description={description} advanced={advanced} term={term}>
      <div className="flex w-full items-center gap-1.5 sm:w-auto">
        <SourceBadge source={source} />
        <input
          type={type}
          value={value ?? ''}
          onChange={(e) => onChange(configKey, e.target.value)}
          placeholder={placeholder}
          aria-label={label}
          autoComplete="off"
          spellCheck={false}
          // One width for every field, so the fields of a page line up.
          className={cn(inputClass, 'w-full min-w-0 sm:w-80', mono && 'font-mono')}
        />
        {source === 'admin' && onRevert && <RevertButton onClick={() => onRevert(configKey)} />}
      </div>
    </SettingItem>
  );
}

interface ConfigToggleItemProps extends ConfigItemBase {
  value: boolean | undefined | null;
}

export function ConfigToggleItem({ label, description, configKey, value, source, onChange, onRevert, advanced, term }: ConfigToggleItemProps) {
  return (
    <SettingItem label={label} description={description} advanced={advanced} term={term}>
      <div className="flex items-center gap-1.5">
        <SourceBadge source={source} />
        <ToggleSwitch checked={!!value} onChange={(checked) => onChange(configKey, checked)} />
        {source === 'admin' && onRevert && <RevertButton onClick={() => onRevert(configKey)} />}
      </div>
    </SettingItem>
  );
}

interface ConfigSelectItemProps extends ConfigItemBase {
  value: string | undefined | null;
  options: ReadonlyArray<string | { value: string; label: string }>;
}

export function ConfigSelectItem({ label, description, configKey, value, source, options, onChange, onRevert, advanced, term }: ConfigSelectItemProps) {
  const normalized = options.map((o) => (typeof o === 'string' ? { value: o, label: o } : o));
  return (
    <SettingItem label={label} description={description} advanced={advanced} term={term}>
      <div className="flex max-w-full items-center gap-1.5">
        <SourceBadge source={source} />
        <select
          value={value ?? ''}
          onChange={(e) => onChange(configKey, e.target.value)}
          aria-label={label}
          className={cn(inputClass, 'min-w-0 pe-8 cursor-pointer text-ellipsis')}
        >
          {normalized.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        {source === 'admin' && onRevert && <RevertButton onClick={() => onRevert(configKey)} />}
      </div>
    </SettingItem>
  );
}

/**
 * Help text under a group of rows: plain small text, no box. A warning is
 * amber with an icon in front. Pages that write their own note markup take
 * these classes, so every note in the admin looks the same.
 */
export const noteClass = 'text-xs leading-relaxed text-muted-foreground';
/** The policy page's group headings and hints. */
export const subLabelClass = 'mt-2 text-xs font-semibold text-muted-foreground';
export const hintClass = 'text-xs text-muted-foreground';
export const warningNoteClass = 'flex items-start gap-2 text-xs leading-relaxed text-amber-700 dark:text-amber-400';

/** A note under a group of rows, for a warning or an explanation. */
export function ConfigNote({ tone = 'info', children }: { tone?: 'info' | 'warning'; children: ReactNode }) {
  if (tone === 'warning') {
    return (
      <div className={warningNoteClass}>
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <div className="min-w-0">{children}</div>
      </div>
    );
  }
  return <div className={noteClass}>{children}</div>;
}

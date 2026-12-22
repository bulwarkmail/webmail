'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Plus, X } from '@/components/icons';
import { Select } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/admin/badge';
import { inputClass, RevertButton } from '@/components/admin/config-items';
import { EVERYONE } from '@/components/admin/org/use-org-policy-draft';
import type { SettingsPolicy } from '@/lib/admin/types';
import { TAGS_DEFAULT_KEY, defaultAt, withDefaultAt, type PolicyKeyword } from '@/lib/admin/policy-settings';
import { chooseKeywordId } from '@/lib/keyword-nesting';
import { DEFAULT_KEYWORDS, KEYWORD_PALETTE, KEYWORD_PALETTE_ROWS } from '@/stores/settings-keywords';
import { cn } from '@/lib/cn';

type PolicyChange = (change: (policy: SettingsPolicy) => SettingsPolicy) => void;

const subLabelClass = 'mt-2 text-xs font-semibold text-muted-foreground';
const noteClass = 'text-xs text-muted-foreground';

/** Longest tag name the server keeps in policy.json (lib/admin/policy-defaults.ts). */
const MAX_LABEL_LENGTH = 100;

const PALETTE_KEYS = KEYWORD_PALETTE_ROWS.flat().filter((key) => key in KEYWORD_PALETTE);
const BASE_COLORS = KEYWORD_PALETTE_ROWS[1];

/** What each palette colour is called (admin.policy.*): "Light red", "Red", "Dark red". */
const COLOR_NAMES: Readonly<Record<string, string>> = {
  'red-light': 'tags_color_red_light', red: 'tags_color_red', 'red-dark': 'tags_color_red_dark',
  'orange-light': 'tags_color_orange_light', orange: 'tags_color_orange', 'orange-dark': 'tags_color_orange_dark',
  'amber-light': 'tags_color_amber_light', amber: 'tags_color_amber', 'amber-dark': 'tags_color_amber_dark',
  'yellow-light': 'tags_color_yellow_light', yellow: 'tags_color_yellow', 'yellow-dark': 'tags_color_yellow_dark',
  'lime-light': 'tags_color_lime_light', lime: 'tags_color_lime', 'lime-dark': 'tags_color_lime_dark',
  'green-light': 'tags_color_green_light', green: 'tags_color_green', 'green-dark': 'tags_color_green_dark',
  'teal-light': 'tags_color_teal_light', teal: 'tags_color_teal', 'teal-dark': 'tags_color_teal_dark',
  'cyan-light': 'tags_color_cyan_light', cyan: 'tags_color_cyan', 'cyan-dark': 'tags_color_cyan_dark',
  'blue-light': 'tags_color_blue_light', blue: 'tags_color_blue', 'blue-dark': 'tags_color_blue_dark',
  'indigo-light': 'tags_color_indigo_light', indigo: 'tags_color_indigo', 'indigo-dark': 'tags_color_indigo_dark',
  'purple-light': 'tags_color_purple_light', purple: 'tags_color_purple', 'purple-dark': 'tags_color_purple_dark',
  'pink-light': 'tags_color_pink_light', pink: 'tags_color_pink', 'pink-dark': 'tags_color_pink_dark',
  'gray-light': 'tags_color_gray_light', gray: 'tags_color_gray', 'gray-dark': 'tags_color_gray_dark',
};

/** A tag being edited. A row added with Add tag has no id yet: it follows the name. */
interface TagRow {
  key: number;
  id: string | null;
  label: string;
  color: string;
}

let nextRowKey = 0;

function toRows(value: unknown): TagRow[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object')
    .map((entry) => ({
      key: nextRowKey++,
      id: typeof entry.id === 'string' ? entry.id : null,
      label: typeof entry.label === 'string' ? entry.label : '',
      color: typeof entry.color === 'string' ? entry.color : 'gray',
    }));
}

interface CheckedRow {
  row: TagRow;
  id: string;
  /** The message (admin.policy.*) that says what keeps the row out. */
  error: 'tags_error_no_name' | 'tags_error_taken' | null;
}

/**
 * Each row's id, as Settings > Tags picks one for a new tag, and what keeps
 * it out of the policy: no name, or a name or id an earlier row has.
 */
function checkRows(rows: TagRow[]): CheckedRow[] {
  const ids: string[] = [];
  const labels = new Set<string>();
  return rows.map((row) => {
    const label = row.label.trim();
    const id = row.id ?? chooseKeywordId(null, label, ids);
    let error: CheckedRow['error'] = null;
    if (!label) error = 'tags_error_no_name';
    else if (labels.has(label.toLowerCase()) || ids.some((taken) => taken.toLowerCase() === id.toLowerCase())) {
      error = 'tags_error_taken';
    }
    if (id) ids.push(id);
    if (label) labels.add(label.toLowerCase());
    return { row, id, error };
  });
}

function toPolicyList(checked: CheckedRow[]): PolicyKeyword[] {
  return checked
    .filter((entry) => !entry.error)
    .map((entry) => ({ id: entry.id, label: entry.row.label.trim(), color: entry.row.color }));
}

function ColorDot({ color }: { color: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn('inline-block h-3 w-3 shrink-0 rounded-full', KEYWORD_PALETTE[color]?.dot ?? KEYWORD_PALETTE.gray.dot)}
    />
  );
}

/**
 * The built-in colour tags not yet in the list, to pick one or more of.
 * Rendered in place under the buttons.
 */
function ColorTagPicker({ offered, onAdd, onCancel }: {
  offered: PolicyKeyword[];
  onAdd: (tags: PolicyKeyword[]) => void;
  onCancel: () => void;
}) {
  const t = useTranslations('admin.policy');
  const tCommon = useTranslations('common');
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string, on: boolean) => {
    const next = new Set(checked);
    if (on) next.add(id);
    else next.delete(id);
    setChecked(next);
  };
  return (
    <fieldset
      className="mt-2 rounded-md border border-border bg-muted/30 p-3"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <legend className="px-1 text-xs font-medium text-muted-foreground">{t('tags_picker')}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {offered.map((tag, index) => (
          <label key={tag.id} className="flex cursor-pointer items-center gap-1.5 text-sm text-foreground">
            <input
              type="checkbox"
              className="rounded border-input"
              checked={checked.has(tag.id)}
              autoFocus={index === 0}
              onChange={(e) => toggle(tag.id, e.target.checked)}
            />
            <ColorDot color={tag.color} />
            {tag.label}
          </label>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          className="h-8 text-xs"
          disabled={checked.size === 0}
          onClick={() => onAdd(offered.filter((tag) => checked.has(tag.id)))}
        >
          {t('tags_add_selected')}
        </Button>
        <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={onCancel}>
          {tCommon('cancel')}
        </Button>
      </div>
    </fieldset>
  );
}

/**
 * The tags new users start with (`defaults.emailKeywords`, #1612), for
 * Everyone or the scope picked above. A default only: tags can't be locked.
 */
export function TagDefaults({ policy, scopeId, onChange }: { policy: SettingsPolicy; scopeId: string; onChange: PolicyChange }) {
  const t = useTranslations('admin.policy');
  const preset = defaultAt(policy, scopeId, TAGS_DEFAULT_KEY);
  const scoped = scopeId !== EVERYONE;
  const signature = preset.own ? JSON.stringify(preset.value) : null;
  const [rows, setRows] = useState<TagRow[]>(() => (preset.own ? toRows(preset.value) : []));
  const [seen, setSeen] = useState({ scopeId, signature });
  const [picking, setPicking] = useState(false);

  // Another scope, a revert or the saved policy coming back: start over from
  // the policy. The editor's own writes leave rows that aren't written yet.
  if (seen.scopeId !== scopeId || seen.signature !== signature) {
    setSeen({ scopeId, signature });
    setRows(preset.own ? toRows(preset.value) : []);
    setPicking(false);
  }

  const checked = checkRows(rows);
  const present = new Set(checked.filter((entry) => entry.id).map((entry) => entry.id.toLowerCase()));
  const offered = DEFAULT_KEYWORDS.filter((tag) => !present.has(tag.id.toLowerCase()))
    .map(({ id, label, color }) => ({ id, label, color }));

  const update = (next: TagRow[]) => {
    const list = toPolicyList(checkRows(next));
    setRows(next);
    setSeen({ scopeId, signature: JSON.stringify(list) });
    onChange((p) => withDefaultAt(p, scopeId, TAGS_DEFAULT_KEY, list));
  };
  const revert = () => onChange((p) => withDefaultAt(p, scopeId, TAGS_DEFAULT_KEY, undefined));
  const patchRow = (key: number, patch: Partial<TagRow>) =>
    update(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const addRow = () => {
    const used = new Set(rows.map((row) => row.color));
    const color = BASE_COLORS.find((c) => !used.has(c)) ?? BASE_COLORS[rows.length % BASE_COLORS.length];
    update([...rows, { key: nextRowKey++, id: null, label: '', color }]);
  };
  const addColorTags = (tags: PolicyKeyword[]) => {
    update([...rows, ...tags.map((tag) => ({ key: nextRowKey++, ...tag }))]);
    setPicking(false);
  };

  return (
    <div data-testid="defaults-tags">
      <p className={subLabelClass}>{t('tags_title')}</p>
      <p className={cn(noteClass, 'mt-1')}>
        {t('tags_description')}
      </p>
      {!preset.own ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p className={noteClass}>
            {scoped && preset.everyone !== undefined
              ? t('tags_from_everyone', { count: Array.isArray(preset.everyone) ? preset.everyone.length : 0 })
              : t('tags_built_in')}
          </p>
          <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5 text-xs" onClick={() => update([])}>
            <Plus className="h-3.5 w-3.5" /> {t('tags_set')}
          </Button>
        </div>
      ) : (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone="accent">{t('badge_set')}</Badge>
            <span className={noteClass}>{t('tags_built_in')}</span>
            <RevertButton onClick={revert} title={t(scoped ? 'use_everyone' : 'remove_default')} />
          </div>
          {rows.length === 0 && <p className={noteClass}>{t('tags_empty')}</p>}
          {checked.map(({ row, error }) => {
            const errorId = `tag-default-error-${row.key}`;
            const colorOptions = PALETTE_KEYS.map((key) => ({ value: key, label: COLOR_NAMES[key] ? t(COLOR_NAMES[key]) : key }));
            if (!PALETTE_KEYS.includes(row.color)) colorOptions.unshift({ value: row.color, label: t('not_valid', { value: row.color }) });
            return (
              <div key={row.key} data-testid="tag-default-row">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    aria-label={t('tags_name')}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? errorId : undefined}
                    value={row.label}
                    maxLength={MAX_LABEL_LENGTH}
                    autoComplete="off"
                    onChange={(e) => patchRow(row.key, { label: e.target.value })}
                    className={cn(inputClass, 'w-full min-w-0 sm:w-56')}
                  />
                  <span className="flex items-center gap-1.5">
                    <ColorDot color={row.color} />
                    <Select
                      value={row.color}
                      ariaLabel={t('tags_color')}
                      onChange={(color) => patchRow(row.key, { color })}
                      options={colorOptions}
                    />
                  </span>
                  <button
                    type="button"
                    aria-label={t('tags_remove')}
                    title={t('tags_remove')}
                    onClick={() => update(rows.filter((r) => r.key !== row.key))}
                    className="shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {error && <p id={errorId} className="mt-1 text-xs text-destructive">{t(error)}</p>}
              </div>
            );
          })}
          <div className="flex flex-wrap gap-2 pt-1">
            <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5 text-xs" onClick={addRow}>
              <Plus className="h-3.5 w-3.5" /> {t('tags_add')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              aria-expanded={picking && offered.length > 0}
              disabled={offered.length === 0}
              title={offered.length === 0 ? t('tags_all_added') : undefined}
              onClick={() => setPicking((open) => !open)}
            >
              <Plus className="h-3.5 w-3.5" /> {t('tags_add_colors')}
            </Button>
          </div>
          {picking && offered.length > 0 && (
            <ColorTagPicker offered={offered} onAdd={addColorTags} onCancel={() => setPicking(false)} />
          )}
        </div>
      )}
    </div>
  );
}

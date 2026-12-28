'use client';

import { useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Download, Loader2, Upload } from '@/components/icons';
import { downloadBlob } from '@/lib/download-blob';
import { SettingsSection } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/browser-navigation';
import type { KeyChanges, PolicyChangeSummary } from '@/lib/admin/policy-diff';
import type { OrgPolicyDraft } from './use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';

/** admin.policy_file in the catalog. */
type Translate = (key: string, values?: Record<string, string | number>) => string;

/** "contrast, fontSize and 3 more": which keys, so an admin can tell what the file does. */
function names(t: Translate, keys: string[]): string {
  const shown = keys.slice(0, 5).join(', ');
  return keys.length > 5 ? t('more', { names: shown, count: keys.length - 5 }) : shown;
}

/** "Defaults: 2 added (fontSize, contrast), 1 removed (reduceMotion)", from the line's message (line_*). */
function describe(t: Translate, locale: string, line: string, changes: KeyChanges): string | null {
  const parts = (['added', 'changed', 'removed'] as const)
    .filter((kind) => changes[kind].length > 0)
    .map((kind) => t(kind, { count: changes[kind].length, names: names(t, changes[kind]) }));
  return parts.length ? t(line, { changes: new Intl.ListFormat(locale, { type: 'unit' }).format(parts) }) : null;
}

function summaryLines(t: Translate, locale: string, summary: PolicyChangeSummary): string[] {
  return [
    describe(t, locale, 'line_scopes', summary.scopes),
    describe(t, locale, 'line_organisation', summary.organisation),
    describe(t, locale, 'line_restrictions', summary.restrictions),
    describe(t, locale, 'line_features', summary.features),
    describe(t, locale, 'line_defaults', summary.defaults),
    summary.other.length ? t('line_other', { names: summary.other.join(', ') }) : null,
  ].filter((line): line is string => !!line);
}

/**
 * Export and import of the whole user policy as policy.json, so the policy
 * can live in git, move to another instance or go next to a Lite build.
 * An import shows what it changes before it replaces anything.
 */
export function PolicyFileSection({ draft }: { draft: OrgPolicyDraft }) {
  const t = useTranslations('admin.policy_file');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const nav = useAdminNavText();
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ name: string; text: string; summary: PolicyChangeSummary } | null>(null);
  const [busy, setBusy] = useState(false);

  async function exportFile() {
    try {
      const res = await apiFetch('/api/admin/policy/file');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'bulwark-policy.json';
      downloadBlob(blob, name);
    } catch {
      draft.setMessage({ type: 'error', text: t('export_failed') });
    }
  }

  async function pick(file: File) {
    setBusy(true);
    try {
      const text = await file.text();
      const res = await apiFetch('/api/admin/policy/file?preview=1', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: text });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        draft.setMessage({ type: 'error', text: data.error || t('read_failed') });
        return;
      }
      setPending({ name: file.name, text, summary: data.summary });
    } catch {
      draft.setMessage({ type: 'error', text: t('read_failed') });
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }

  async function apply() {
    if (!pending) return;
    setBusy(true);
    try {
      const res = await apiFetch('/api/admin/policy/file', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: pending.text });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        draft.setMessage({ type: 'error', text: data.error || t('import_failed') });
        return;
      }
      setPending(null);
      await draft.reload();
      draft.setMessage({ type: 'success', text: t('imported', { name: pending.name }) });
    } catch {
      draft.setMessage({ type: 'error', text: t('import_failed') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsSection
      id="policy-file"
      title={nav.section('organisation', 'policy-file')}
      description={t('description', { file: 'policy.json' })}
    >
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5 text-xs" onClick={() => void exportFile()}>
          <Download className="h-3.5 w-3.5" /> {t('export_file', { file: 'policy.json' })}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 gap-1.5 text-xs"
          disabled={busy || draft.dirty}
          onClick={() => input.current?.click()}
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} {t('import_file')}
        </Button>
        <input
          ref={input}
          type="file"
          accept="application/json,.json"
          className="hidden"
          aria-label={t('file_input')}
          onChange={(e) => { const file = e.target.files?.[0]; if (file) void pick(file); }}
        />
      </div>
      {draft.dirty && <p className="text-xs text-muted-foreground">{t('save_first')}</p>}
      {pending && (
        <div className="rounded-md border border-border bg-muted/30 p-3 space-y-2" data-testid="policy-import-preview">
          <p className="text-sm font-medium text-foreground">{t('importing', { name: pending.name })}</p>
          {pending.summary.unchanged ? (
            <p className="text-sm text-muted-foreground">{t('unchanged')}</p>
          ) : (
            <ul className="list-disc ps-5 text-sm text-foreground">
              {summaryLines(t, locale, pending.summary).map((line) => <li key={line}>{line}</li>)}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" className="h-8 text-xs" disabled={busy || draft.dirty || pending.summary.unchanged} onClick={() => void apply()}>
              {t('replace')}
            </Button>
            <Button type="button" variant="outline" size="sm" className="h-8 text-xs" disabled={busy} onClick={() => setPending(null)}>
              {tCommon('cancel')}
            </Button>
          </div>
        </div>
      )}
    </SettingsSection>
  );
}

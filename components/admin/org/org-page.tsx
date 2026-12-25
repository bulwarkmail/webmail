'use client';

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, Lock, RotateCcw } from '@/components/icons';
import { AdminPageHeader } from '@/components/admin/page-header';
import { AdminSaveBar } from '@/components/admin/save-bar';
import { PolicyLoadFailed } from '@/components/admin/policy-load-failed';
import { AdminLink } from '@/components/admin/admin-link';
import { SectionNav, SettingItem } from '@/components/settings/settings-section';
import type { AdminPageId } from '@/lib/admin/admin-nav';
import { useAdminPageHeader } from '@/components/admin/admin-nav-text';
import { useSettingText } from '@/components/admin/policy/setting-text';
import type { RestrictionKeyDef } from '@/lib/admin/restriction-keys';
import type { PolicyScope } from '@/lib/admin/policy-scopes';
import { cn } from '@/lib/cn';
import { EVERYONE, type OrgPolicyDraft } from './use-org-policy-draft';

export const chipClass = (selected: boolean) => cn(
  'h-8 px-3 rounded-md text-sm font-medium transition-colors max-w-full truncate',
  selected ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground hover:bg-accent hover:text-accent-foreground',
);

/** "example.com, sales@example.com": what a scope matches, for labels. `nobody` is said for a scope that matches nothing (admin.org.matches_nobody). */
export function scopeMatchSummary(scope: PolicyScope, nobody: string): string {
  const parts = [...(scope.match.domains ?? []), ...(scope.match.groups ?? [])];
  return parts.length > 0 ? parts.join(', ') : nobody;
}

/**
 * Which part of the organisation an Organisation page edits: Everyone, or
 * one domain or group scope. Chips on wide screens; they wrap at phone width.
 */
export function ScopeBar({ draft }: { draft: OrgPolicyDraft }) {
  const t = useTranslations('admin.org');
  const summary = (scope: PolicyScope) => scopeMatchSummary(scope, t('matches_nobody'));
  // Without domains or groups there is nothing to pick: one line says who
  // the page applies to, instead of a box around a single selected chip.
  if (draft.scopes.length === 0) {
    return (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" data-testid="org-scope-bar">
        <span className="text-muted-foreground">
          {t('applies_to')} <span className="font-medium text-foreground">{t('everyone')}</span>
        </span>
        <AdminLink href="/admin/organisation" className="ms-auto text-xs text-muted-foreground underline-offset-2 hover:underline">
          {t('manage_scopes')}
        </AdminLink>
      </div>
    );
  }
  return (
    <div data-testid="org-scope-bar">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-muted-foreground me-1">{t('applies_to')}</span>
        <button
          type="button"
          aria-pressed={draft.scopeId === EVERYONE}
          className={chipClass(draft.scopeId === EVERYONE)}
          onClick={() => draft.setScopeId(EVERYONE)}
        >
          {t('everyone')}
        </button>
        {draft.scopes.map((scope) => (
          <button
            key={scope.id}
            type="button"
            aria-pressed={draft.scopeId === scope.id}
            className={chipClass(draft.scopeId === scope.id)}
            title={summary(scope)}
            onClick={() => draft.setScopeId(scope.id)}
          >
            {scope.label}
          </button>
        ))}
        <AdminLink href="/admin/organisation" className="ms-auto text-xs text-muted-foreground underline-offset-2 hover:underline">
          {t('manage_scopes')}
        </AdminLink>
      </div>
      {draft.scope && (
        <p className="mt-2 text-xs text-muted-foreground">
          {t('scope_note', { scope: summary(draft.scope) })}
        </p>
      )}
    </div>
  );
}

/** "From Everyone: 15 minutes" with a reset, under a field a scope inherits or overrides. */
export function InheritNote({ draft, own, everyone, onReset }: {
  draft: OrgPolicyDraft;
  own: boolean;
  everyone: ReactNode;
  onReset: () => void;
}) {
  const t = useTranslations('admin.org');
  if (!draft.scope) return null;
  return (
    <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <span>{t(own ? 'everyone_value' : 'inherited_value')} {everyone}</span>
      {own && (
        <button type="button" onClick={onReset} className="inline-flex items-center gap-1 underline-offset-2 hover:underline">
          <RotateCcw className="h-3 w-3" /> {t('use_everyone')}
        </button>
      )}
    </p>
  );
}

/**
 * Lock, hide and allowed values of one restriction key, at the selected
 * scope. Every user-facing option of the Organisation features is
 * restricted through this, never through a flag of its own.
 */
export function RestrictionRow({ draft, def }: { draft: OrgPolicyDraft; def: RestrictionKeyDef }) {
  const t = useTranslations('admin.org');
  const text = useSettingText();
  const { value, own, everyone } = draft.restriction(def.key);
  const current = value ?? {};
  const modes = def.modes ?? ['locked', 'hidden'];
  const set = (patch: Partial<typeof current>) => draft.setRestriction(def.key, { ...current, ...patch });
  const describe = (r: typeof current | undefined) =>
    r?.hidden ? t('restriction_hidden') : r?.locked ? t('restriction_locked') : r?.allowedValues?.length ? t('restriction_limited', { values: r.allowedValues.map((v) => text.value(def.key, v)).join(', ') }) : t('restriction_free');
  return (
    <SettingItem label={text.name(def)} description={text.description(def)}>
      <div className="flex flex-col items-start gap-1 sm:items-end">
        <div className="flex flex-wrap items-center gap-3">
          {modes.includes('locked') && (
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
              <input type="checkbox" className="rounded border-input" checked={!!current.locked} onChange={(e) => set({ locked: e.target.checked })} />
              <Lock className="h-3 w-3" /> {t('lock')}
            </label>
          )}
          {modes.includes('hidden') && (
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
              <input type="checkbox" className="rounded border-input" checked={!!current.hidden} onChange={(e) => set({ hidden: e.target.checked })} />
              {t('hide')}
            </label>
          )}
          {modes.includes('allowedValues') && def.allowedValues?.map((option) => {
            const allowed = current.allowedValues as string[] | undefined;
            const checked = !allowed || allowed.length === 0 || allowed.includes(option);
            // With none ticked nothing would be limited, so the last one stays.
            const last = checked && allowed?.length === 1;
            return (
              <label key={option} className={cn('flex items-center gap-1.5 text-xs text-muted-foreground', !last && 'cursor-pointer')}>
                <input
                  type="checkbox"
                  className="rounded border-input"
                  checked={checked}
                  disabled={last}
                  onChange={(e) => {
                    const base = allowed && allowed.length > 0 ? allowed : def.allowedValues!;
                    const next = e.target.checked ? [...new Set([...base, option])] : base.filter((v) => v !== option);
                    set({ allowedValues: next.length === def.allowedValues!.length ? undefined : next });
                  }}
                />
                {text.value(def.key, option)}
              </label>
            );
          })}
        </div>
        <InheritNote draft={draft} own={own} everyone={describe(everyone)} onReset={() => draft.setRestriction(def.key, undefined)} />
      </div>
    </SettingItem>
  );
}

/**
 * The frame of an Organisation page: title and the one sentence on what it
 * does for users, the scope bar, messages, and the save bar.
 */
export function OrgPage({ pageId, draft, children, scoped = true }: {
  pageId: AdminPageId;
  draft: OrgPolicyDraft;
  children: ReactNode;
  /** Pages whose settings can be set per scope show the scope bar. */
  scoped?: boolean;
}) {
  const t = useTranslations('admin.org');
  const header = useAdminPageHeader(pageId);
  return (
    <div>
      <AdminPageHeader title={header.title} description={header.description} />
      {draft.loading ? (
        <div className="flex items-center justify-center py-10 text-sm text-muted-foreground">
          <Loader2 className="me-2 h-4 w-4 animate-spin" /> {t('loading')}
        </div>
      ) : draft.loadFailed ? (
        <PolicyLoadFailed onRetry={() => void draft.reload()} />
      ) : (
        <div className="space-y-10">
          {scoped && <ScopeBar draft={draft} />}
          <SectionNav />
          {children}
        </div>
      )}
      <AdminSaveBar
        dirty={draft.dirty}
        saving={draft.saving}
        onSave={() => void draft.save()}
        onDiscard={draft.discard}
        saveLabel={t('save')}
        note={t('save_note')}
      />
    </div>
  );
}

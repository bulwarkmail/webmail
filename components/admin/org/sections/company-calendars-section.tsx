'use client';

import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { Plus, X } from '@/components/icons';
import { SettingsSection } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { MIN_FEED_REFRESH_MINUTES, type CompanyFeed } from '@/lib/admin/organisation-policy';
import { generateUUID } from '@/lib/uuid';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { docsLinkClass } from '@/components/admin/docs-link';
import { noteClass } from '@/components/admin/config-items';

const inputClass =
  'block w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground ' +
  'placeholder:text-muted-foreground hover:border-muted-foreground focus-visible:outline-hidden focus-visible:border-ring';
const labelClass = 'mb-1 block text-xs font-medium text-foreground';
const DOCS_URL = 'https://bulwarkmail.org/docs/guides/organisation/company-calendars';
/** Same cap as the sanitiser (organisation-policy.ts). */
const MAX_FEEDS = 50;
const MAX_REFRESH = 7 * 24 * 60;

/** Why the address can't be saved (its catalog key), or null when it can. */
function feedUrlProblem(value: string): 'url_missing' | 'url_scheme' | 'url_invalid' | null {
  const v = value.trim().replace(/^webcals?:\/\//i, 'https://');
  if (!v) return 'url_missing';
  try {
    const url = new URL(v);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'url_scheme';
    return null;
  } catch {
    return 'url_invalid';
  }
}

function FeedEditor({ feed, onChange, onRemove }: { feed: CompanyFeed; onChange: (feed: CompanyFeed) => void; onRemove: () => void }) {
  const t = useTranslations('admin.org.calendars');
  const id = useId();
  const set = (patch: Partial<CompanyFeed>) => onChange({ ...feed, ...patch });
  const urlProblem = feedUrlProblem(feed.url);
  return (
    <li className="space-y-3 rounded-md border border-border p-3" data-testid="org-feed-item">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto]">
        <div>
          <label htmlFor={`${id}-name`} className={labelClass}>{t('name')}</label>
          <input id={`${id}-name`} data-testid="org-feed-name" className={inputClass} value={feed.name} maxLength={100} onChange={(e) => set({ name: e.target.value })} />
        </div>
        <div>
          <label htmlFor={`${id}-color`} className={labelClass}>{t('color')}</label>
          <input id={`${id}-color`} type="color" className="h-9 w-16 cursor-pointer rounded-md border border-input bg-background" value={feed.color || '#2563eb'} onChange={(e) => set({ color: e.target.value })} />
        </div>
      </div>
      <div>
        <label htmlFor={`${id}-url`} className={labelClass}>{t('url')}</label>
        <input
          id={`${id}-url`}
          data-testid="org-feed-url"
          type="url"
          inputMode="url"
          spellCheck={false}
          className={inputClass}
          placeholder="https://calendar.example.com/holidays.ics"
          value={feed.url}
          aria-invalid={!!urlProblem}
          aria-describedby={urlProblem ? `${id}-url-error` : undefined}
          onChange={(e) => set({ url: e.target.value })}
        />
        {urlProblem && <p id={`${id}-url-error`} className="mt-1 text-xs text-red-600 dark:text-red-400">{t(urlProblem)} {t('url_not_saved')}</p>}
      </div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <label htmlFor={`${id}-refresh`} className={labelClass}>{t('refresh')}</label>
          <input
            id={`${id}-refresh`}
            type="number"
            inputMode="numeric"
            min={MIN_FEED_REFRESH_MINUTES}
            max={MAX_REFRESH}
            step={15}
            className={`${inputClass} w-32`}
            value={feed.refreshMinutes}
            onChange={(e) => {
              const n = Math.round(Number(e.target.value));
              if (Number.isFinite(n)) set({ refreshMinutes: Math.min(MAX_REFRESH, Math.max(MIN_FEED_REFRESH_MINUTES, n)) });
            }}
          />
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={onRemove} className="h-9 px-2 hover:text-red-600" aria-label={feed.name ? t('remove_named', { name: feed.name }) : t('remove_unnamed')}>
          <X className="me-1 h-4 w-4" /> {t('remove')}
        </Button>
      </div>
      {!feed.name.trim() && <p className="text-xs text-red-600 dark:text-red-400">{t('name_missing')}</p>}
    </li>
  );
}

/**
 * Organisation > Calendars > Company calendars
 * (policy.json `organisation.calendars.feeds`): ICS feeds every user in the
 * scope sees read-only under "Organisation". A scope's feeds add to
 * Everyone's by id.
 */
export function CompanyCalendarsSection({ draft }: { draft: OrgPolicyDraft }) {
  const t = useTranslations('admin.org.calendars');
  const nav = useAdminNavText();
  const feeds = draft.orgValue('calendars', 'feeds');
  const inScope = !!draft.scope;
  const own: CompanyFeed[] = inScope ? (feeds.own ? feeds.value : []) : feeds.value;
  const everyone = feeds.everyone;
  const setOwn = (next: CompanyFeed[]) => {
    if (inScope && next.length === 0) draft.clearOrgValue('calendars', 'feeds');
    else draft.setOrgValue('calendars', 'feeds', next);
  };
  const add = () => setOwn([...own, { id: generateUUID(), name: '', url: '', color: '#2563eb', refreshMinutes: MIN_FEED_REFRESH_MINUTES }]);
  const total = new Set([...everyone.map((f) => f.id), ...own.map((f) => f.id)]).size;

  return (
    <SettingsSection
      id="company-calendars"
      title={nav.section('org-calendars', 'company-calendars')}
      description={t('description')}
    >
      <div className="space-y-4">
        {inScope && (
          <div>
            <p className="mb-2 text-sm font-medium text-foreground">{t('from_everyone')}</p>
            {everyone.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('everyone_none')}</p>
            ) : (
              <ul className="space-y-1.5" data-testid="org-feed-inherited">
                {everyone.map((feed) => (
                  <li key={feed.id} className="flex items-center gap-2 rounded-md border border-dashed border-border px-3 py-2 text-sm">
                    <span className="h-3 w-3 shrink-0 rounded-sm" style={{ backgroundColor: feed.color }} aria-hidden="true" />
                    <span className="min-w-0 truncate">{feed.name}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-4 mb-1 text-sm font-medium text-foreground">{t('for_scope')}</p>
            <p className="mb-2 text-xs text-muted-foreground">{t('scope_note')}</p>
          </div>
        )}

        {own.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="org-feed-empty">
            {inScope ? t('scope_empty') : t('empty')}
          </p>
        ) : (
          <ul className="space-y-2" data-testid="org-feed-list">
            {own.map((feed, index) => (
              <FeedEditor
                key={feed.id}
                feed={feed}
                onChange={(next) => setOwn(own.map((f, i) => (i === index ? next : f)))}
                onRemove={() => setOwn(own.filter((_, i) => i !== index))}
              />
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" size="sm" onClick={add} disabled={total >= MAX_FEEDS} data-testid="org-feed-add">
            <Plus className="me-1 h-4 w-4" /> {t('add')}
          </Button>
          {total >= MAX_FEEDS && <span className="text-xs text-muted-foreground">{t('max', { count: MAX_FEEDS })}</span>}
        </div>

        <div className={`space-y-1 ${noteClass}`} data-testid="org-feed-notes">
          <p>{t('note_server')}</p>
          <p>
            {t('note_lite')}{' '}
            <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className={docsLinkClass}>
              {t('docs')}
            </a>
          </p>
        </div>
      </div>
    </SettingsSection>
  );
}

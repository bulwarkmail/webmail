'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { usePolicyStore } from '@/stores/policy-store';
import type { CalendarResource } from '@/lib/admin/organisation-policy';
import type { EditorAttendee } from '@/lib/recurrence-scope-edit';
import { useAttendeeAvailability } from './participant-availability';

interface Props {
  attendees: EditorAttendee[];
  start: Date | null;
  end: Date | null;
  onAdd: (resource: EditorAttendee) => void;
}

const PAGE = 8;

export function ResourceFinder(props: Props) {
  const list = usePolicyStore(s => s.policy?.organisation?.resources?.list);
  const t = useTranslations('calendar');
  const [open, setOpen] = useState(false);
  if (!list?.length) return null;
  return (
    <details className="mt-2 text-sm" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">{t('resources.title')}</summary>
      {open && <Directory {...props} list={list} />}
    </details>
  );
}

function Directory({ attendees, start, end, onAdd, list }: Props & { list: CalendarResource[] }) {
  const t = useTranslations('calendar');
  const common = useTranslations('common');
  const mail = useTranslations('email_list');
  const [query, setQuery] = useState('');
  const [minimum, setMinimum] = useState('');
  const [offset, setOffset] = useState(0);
  const [available, setAvailable] = useState(false);
  const invited = new Set(attendees.map(a => a.email.toLowerCase()));
  const terms = query.toLowerCase().trim().split(/\s+/);
  const matches = list.filter(r => {
    if (invited.has(r.email) || r.capacity < Number(minimum)) return false;
    const text = [r.name, r.category, r.email, r.location, r.equipment, r.accessibility].join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  });
  const first = Math.min(offset, Math.max(0, Math.floor((matches.length - 1) / PAGE) * PAGE));
  const page = matches.slice(first, first + PAGE);
  return (
    <div className="space-y-2 py-2">
      <p className="text-xs text-muted-foreground">{t('resources.note')}</p>
      <div className="flex flex-wrap gap-2">
        <label className="min-w-0 flex-1">{common('search')}
          <input type="search" className="block w-full rounded-md border border-input bg-background p-2" value={query} maxLength={120}
            onChange={event => { setQuery(event.target.value); setOffset(0); }} />
        </label>
        <label>{t('resources.capacity')}
          <input type="number" className="block w-24 rounded-md border border-input bg-background p-2" min="0" max="100000" value={minimum}
            onChange={event => { setMinimum(event.target.value); setOffset(0); }} />
        </label>
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={available} onChange={event => setAvailable(event.target.checked)} />
        {t('participants.availability.free')}
      </label>
      {!page.length && <p role="status">{mail('no_search_results')}</p>}
      {page.length > 0 && <Results key={[start?.getTime(), end?.getTime(), ...page.map(r => r.email)].join('|')}
        available={available} page={page} start={start} end={end} onAdd={onAdd} />}
      {matches.length > PAGE && <div className="flex items-center justify-between">
        <button type="button" className="p-2 disabled:opacity-50" disabled={!first} onClick={() => setOffset(first - PAGE)}>{t('nav_prev')}</button>
        <span>{first + 1}–{first + page.length} / {matches.length}</span>
        <button type="button" className="p-2 disabled:opacity-50" disabled={first + PAGE >= matches.length} onClick={() => setOffset(first + PAGE)}>{t('nav_next')}</button>
      </div>}
    </div>
  );
}

function Results({ page, start, end, onAdd, available }: Omit<Props, 'attendees'> & { page: CalendarResource[]; available: boolean }) {
  const t = useTranslations('calendar');
  const availability = useAttendeeAvailability(page, start, end);
  const statusOf = (r: CalendarResource) => availability.kind === 'ok' ? availability.statuses[r.email]?.status : undefined;
  const visible = available ? page.filter(r => statusOf(r) === 'free') : page;
  const checking = page.some(r => statusOf(r) === 'checking');
  if (!visible.length) {
    const reason = checking ? 'checking' : availability.kind === 'unavailable' ? 'unavailable_on_server' :
      page.every(r => statusOf(r) === 'busy') ? 'busy' : 'no_busy_times';
    return <p role="status">{t(`participants.availability.${reason}`)}</p>;
  }
  return (
    <ul className="max-h-60 divide-y overflow-y-auto" aria-live="polite">
      {visible.map(r => {
        const status = statusOf(r);
        const description = [r.category, r.location, r.capacity && t('resources.capacity') + ' ' + r.capacity,
          r.equipment, r.accessibility].filter(Boolean).join(' · ');
        return (
          <li key={r.id}>
            <button type="button" disabled={status === 'busy' || status === 'checking'}
              className="flex w-full flex-wrap items-center justify-between gap-1 rounded p-2 text-start hover:bg-accent disabled:opacity-60"
              onClick={() => onAdd({ email: r.email, kind: r.kind, name: r.name })}>
              <span className="min-w-0 break-words"><strong>{r.name}</strong> · {r.email}
                <span className="block text-xs text-muted-foreground">{description}</span>
              </span>
              <span className="text-xs">{t(`participants.availability.${!status || status === 'not_looked_up' ? 'no_busy_times' : status}`)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

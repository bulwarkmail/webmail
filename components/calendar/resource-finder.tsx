'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { usePolicyStore } from '@/stores/policy-store';
import type { CalendarResource } from '@/lib/admin/organisation-policy';
import type { EditorAttendee } from '@/lib/recurrence-series-changes';
import { useAttendeeAvailability } from './participant-availability';
import { calendarAddressKey } from '@/lib/calendar-address';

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

  const invited = new Set(attendees.map(a => calendarAddressKey(a.email)));
  const terms = query.toLowerCase().trim().split(/\s+/);
  const matches = list.filter(r => {
    if (invited.has(calendarAddressKey(r.email)) || r.capacity < Number(minimum)) return false;
    const text = [r.name, r.category, r.email, r.location, r.equipment, r.accessibility].join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  });

  return (
    <div className="space-y-2 py-2">
      <p className="text-xs text-muted-foreground">{t('resources.note')}</p>
      <div className="flex flex-wrap gap-2">
        <label className="min-w-0 flex-1">{common('search')}
          <input type="search" className="block w-full rounded-md border border-input bg-background p-2" value={query} maxLength={120}
            onChange={event => { setQuery(event.target.value); }} />
        </label>
        <label>{t('resources.capacity')}
          <input type="number" className="block w-24 rounded-md border border-input bg-background p-2" min="0" max="100000" value={minimum}
            onChange={event => { setMinimum(event.target.value); }} />
        </label>
      </div>
      {!matches.length && <p role="status">{mail('no_search_results')}</p>}
      {matches.length > 0 && <Results key={[start?.getTime(), end?.getTime(), ...matches.map(r => r.email)].join('|')}
        matches={matches} start={start} end={end} onAdd={onAdd} />}
    </div>
  );
}

function Results({ matches, start, end, onAdd }: Omit<Props, 'attendees'> & { matches: CalendarResource[] }) {
  const t = useTranslations('calendar');
  const mail = useTranslations('email_list');
  const [offset, setOffset] = useState(0);
  const [available, setAvailable] = useState(false);
  const [limit, setLimit] = useState(32);
  // Only a deliberate filter request expands the free/busy lookup. Reuse
  // the existing per-window cache and let the organizer request more.
  const candidates = available && offset === 0 ? matches.slice(0, limit) : matches.slice(offset, offset + PAGE);
  const availability = useAttendeeAvailability(candidates, start, end);
  const statusOf = (r: CalendarResource) => availability.kind === 'ok' ? availability.statuses[r.email]?.status : undefined;
  const filtered = available && availability.kind === 'ok';
  const visible = filtered ? candidates.filter(r => statusOf(r) === 'free') : candidates.slice(0, PAGE);
  const checking = availability.kind === 'ok' && candidates.some(r => !statusOf(r) || statusOf(r) === 'checking');
  return (
    <>
      {availability.kind === 'ok' && <label className="flex items-center gap-2">
        <input type="checkbox" checked={available} onChange={event => {
          setOffset(0);
          setLimit(32);
          setAvailable(event.target.checked);
        }} />
        {t('participants.availability.free')}
      </label>}
      {availability.kind === 'unavailable' && <p role="status">{t('participants.availability.unavailable_on_server')}</p>}
      {filtered && checking && <p role="status">{t('participants.availability.checking')}</p>}
      {!checking && !visible.length && <p role="status">{mail('no_search_results')}</p>}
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
              {availability.kind === 'ok' && <span className="text-xs">{t(`participants.availability.${status === 'not_looked_up' ? 'no_busy_times' : status ?? 'checking'}`)}</span>}
            </button>
          </li>
        );
      })}
      </ul>
      {filtered && limit < matches.length && <button type="button" className="p-2 underline"
        disabled={checking} onClick={() => setLimit(n => n + 32)}>{t('events.show_more')}</button>}
      {!filtered && matches.length > PAGE && <div className="flex items-center justify-between">
        <button type="button" className="p-2 disabled:opacity-50" disabled={!offset} onClick={() => setOffset(offset - PAGE)}>{t('nav_prev')}</button>
        <span>{offset + 1}–{offset + visible.length} / {matches.length}</span>
        <button type="button" className="p-2 disabled:opacity-50" disabled={offset + PAGE >= matches.length} onClick={() => setOffset(offset + PAGE)}>{t('nav_next')}</button>
      </div>}
    </>
  );
}

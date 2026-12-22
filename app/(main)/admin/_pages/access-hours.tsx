'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { type AccessWindow, evaluateWindow, validWindow } from '@/lib/admin/access-window';
import { inputClass } from '@/components/admin/config-items';
import { DateTimeField } from '@/components/ui/date-time-field';

function minutes(value: string) {
  const [hours, mins] = value.split(':').map(Number);
  return hours * 60 + mins;
}

/** calendar.days keys, Sunday first like the days of an AccessWindow. */
const dayKeys = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

function clock(n: number) {
  return [Math.floor(n / 60), n % 60].map(part => String(part).padStart(2, '0')).join(':');
}

/**
 * A schedule as the delegation pages show it, in the user's language
 * (describeWindow says it in English for the report).
 */
export function useScheduleText(): (window: AccessWindow) => string {
  const t = useTranslations('admin.access_hours');
  const days = useTranslations('calendar.days');
  return (window) => validWindow(window)
    ? t('schedule', {
      mode: window.mode, days: window.days.map(day => days(dayKeys[day])).join(', '),
      start: clock(window.start), end: clock(window.end),
    })
    : t('schedule_invalid');
}

export function AccessHours({ value, change, expiry }: {
  value?: AccessWindow;
  expiry: string;
  change: (value: AccessWindow | undefined) => void;
}) {
  const t = useTranslations('admin.access_hours');
  const days = useTranslations('calendar.days');
  const [previousEnd, setPreviousEnd] = useState<number>();
  const [when, setWhen] = useState('');
  const valid = value && validWindow(value);
  const assessment = when && valid ? evaluateWindow(value, Date.parse(when + 'Z') / 1000) : null;
  const time = (n: number) => !Number.isInteger(n) ? '' :
    [Math.floor(n/60),n%60].map(part => String(part).padStart(2,'0')).join(':');
  return <fieldset className="sm:col-span-2 space-y-2 min-w-0">
    <legend>{t('legend')}</legend>
    <label className="block">{t('label')}<select className={inputClass} value={value?.mode ?? 'off'}
      onChange={event => {
        const mode = event.target.value;
        change(mode === 'off' ? undefined : {
          days: value?.days ?? [1,2,3,4,5], start: value?.start ?? 540, end: value?.end ?? 1020,
          mode: mode === 'report' ? 'report' : 'enforce',
        });
      }}>
      <option value="off">{t('mode_off')}</option>
      <option value="report">{t('mode_report')}</option>
      <option value="enforce">{t('mode_enforce')}</option>
    </select></label>
    {value && <>
      <p>{t('scope')}</p>
      <div className="flex flex-wrap gap-3">
        {dayKeys.map((day,i) => <label key={day} className="flex gap-1">
          <input type="checkbox" checked={value.days.includes(i)} onChange={e => change({...value,
            days:e.target.checked ? [...value.days,i].sort() : value.days.filter(d => d !== i)})} />{days(day)}
        </label>)}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>{t('start')}<input type="time" required className={inputClass} value={time(value.start)}
          onChange={e=>change({...value,start:minutes(e.target.value)})} /></label>
        <label>{t('end')}<input disabled={value.end === 1440} type="time" required className={inputClass} value={time(value.end === 1440 ? 0 : value.end)}
          onChange={e=>change({...value,end:minutes(e.target.value)})} /></label>
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" checked={value.end === 1440}
        onChange={e => {
          if (e.target.checked) setPreviousEnd(value.end);
          change({...value,end:e.target.checked ? 1440 : previousEnd ?? Math.min(value.start + 60, 1439)});
        }} />{t('midnight')}</label>
      {!valid && <p role="alert">{t('invalid')}</p>}
      <div className="block">{t('simulate')}<DateTimeField aria-label={t('simulate')}
        value={when} onChange={setWhen} /></div>
      <p role="status">{assessment && (expiry && Date.parse(when + 'Z') >= Date.parse(expiry) ? t('result_expired') :
        !assessment.allowed ? t('result_denied') :
        assessment.outside ? t('result_reported') :
        t('result_inside'))}</p>
    </>}
  </fieldset>;
}

'use client';

import { useState } from 'react';
import { type AccessWindow, evaluateWindow, validWindow, weekdays } from '@/lib/admin/access-window';
import { inputClass } from '@/components/admin/config-items';
import { DateTimeField } from '@/components/ui/date-time-field';

function minutes(value: string) {
  const [hours, mins] = value.split(':').map(Number);
  return hours * 60 + mins;
}

export function AccessHours({ value, change, expiry }: {
  value?: AccessWindow;
  expiry: string;
  change: (value: AccessWindow | undefined) => void;
}) {
  const [previousEnd, setPreviousEnd] = useState<number>();
  const [when, setWhen] = useState('');
  const valid = value && validWindow(value);
  const assessment = when && valid ? evaluateWindow(value, Date.parse(when + 'Z') / 1000) : null;
  const time = (n: number) => !Number.isInteger(n) ? '' :
    [Math.floor(n/60),n%60].map(part => String(part).padStart(2,'0')).join(':');
  return <fieldset className="sm:col-span-2 space-y-2 min-w-0">
    <legend>Conditional access</legend>
    <label className="block">Access hours<select className={inputClass} value={value?.mode ?? 'off'}
      onChange={event => {
        const mode = event.target.value;
        change(mode === 'off' ? undefined : {
          days: value?.days ?? [1,2,3,4,5], start: value?.start ?? 540, end: value?.end ?? 1020,
          mode: mode === 'report' ? 'report' : 'enforce',
        });
      }}>
      <option value="off">Any time</option>
      <option value="report">Report only</option>
      <option value="enforce">Enforce schedule</option>
    </select></label>
    {value && <>
      <p>Applies only to this assignment. Other roles still grant access. Hours use UTC throughout the year. Overnight shifts start on the selected days.</p>
      <div className="flex flex-wrap gap-3">
        {weekdays.map((day,i) => <label key={day} className="flex gap-1">
          <input type="checkbox" checked={value.days.includes(i)} onChange={e => change({...value,
            days:e.target.checked ? [...value.days,i].sort() : value.days.filter(d => d !== i)})} />{day}
        </label>)}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>Start UTC<input type="time" required className={inputClass} value={time(value.start)}
          onChange={e=>change({...value,start:minutes(e.target.value)})} /></label>
        <label>End UTC<input disabled={value.end === 1440} type="time" required className={inputClass} value={time(value.end === 1440 ? 0 : value.end)}
          onChange={e=>change({...value,end:minutes(e.target.value)})} /></label>
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" checked={value.end === 1440}
        onChange={e => {
          if (e.target.checked) setPreviousEnd(value.end);
          change({...value,end:e.target.checked ? 1440 : previousEnd ?? Math.min(value.start + 60, 1439)});
        }} />End at midnight (24:00 UTC)</label>
      {!valid && <p role="alert">Select at least one day and two different times.</p>}
      <div className="block">Simulate sign-in time (UTC)<DateTimeField aria-label="Simulate sign-in time (UTC)"
        value={when} onChange={setWhen} /></div>
      <p role="status">{assessment && (expiry && Date.parse(when + 'Z') >= Date.parse(expiry) ? 'The assignment would already have expired.' :
        !assessment.allowed ? 'Outside hours. This assignment would be denied.' :
        assessment.outside ? 'Outside hours. Report only would allow this assignment. Repeated audit entries are limited.' :
        'Inside the scheduled hours.')}</p>
    </>}
  </fieldset>;
}

/** Minute boundaries in UTC. For an overnight window the day is its start day. */
export interface AccessWindow {
  mode: 'report' | 'enforce';
  days: number[];
  start: number;
  end: number;
}

export function validWindow(value: unknown): value is AccessWindow {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { mode, days, start, end } = value as AccessWindow;
  return Object.keys(value).every(k => ['mode', 'days', 'start', 'end'].includes(k)) &&
    (mode === 'enforce' || mode === 'report') &&
    Array.isArray(days) && days.length > 0 && days.length <= 7 && new Set(days).size === days.length &&
    days.every(n => Number.isInteger(n) && n >= 0 && n < 7) &&
    Number.isInteger(start) && start >= 0 && start < 1440 &&
    Number.isInteger(end) && end >= 0 && end <= 1440 && start !== end;
}

export function evaluateWindow(window: AccessWindow | undefined, now: number) {
  if (window === undefined) return { allowed: true, outside: false };
  if (!validWindow(window) || !Number.isSafeInteger(now)) return { allowed: false, outside: true };
  const time = new Date(now * 1000);
  const day = time.getUTCDay();
  const minute = time.getUTCHours() * 60 + time.getUTCMinutes();
  const overnight = window.end < window.start;
  const previous = overnight && minute < window.end;
  const inside = window.days.includes(previous ? (day + 6) % 7 : day) &&
    (overnight ? minute >= window.start || previous : minute >= window.start && minute < window.end);
  if (!inside || window.mode === 'report') return { allowed: window.mode === 'report', outside: !inside };
  const remaining = window.end - minute + (overnight && !previous ? 1440 : 0);
  return { allowed: true, outside: false, until: now - time.getUTCSeconds() + remaining * 60 };
}

export const weekdays = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
export function describeWindow(window: AccessWindow): string {
  if (!validWindow(window)) return 'Invalid schedule. Access denied.';
  const clock = (n: number) => [Math.floor(n/60),n%60].map(v => String(v).padStart(2,'0')).join(':');
  return (window.mode === 'report' ? 'Report only' : 'Enforced') + ' / ' +
    window.days.map(day => weekdays[day]).join(', ') + ' ' + clock(window.start) + ' to ' + clock(window.end) + ' UTC';
}

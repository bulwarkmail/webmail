/**
 * The iCalendar object of an iMIP message (RFC 6047).
 */
import { foldIcsLine } from '@/lib/ics-format';

/**
 * A DTSTART or DTEND line (RFC 5545 §3.3.4-5): a date for an all-day value,
 * else the date-time as a UTC time when it ends in "Z", or as a local time in
 * `timeZone` (TZID), or floating without one.
 */
export function icsDateLine(name: 'DTSTART' | 'DTEND', value: string, allDay: boolean | undefined, timeZone?: string | null): string {
  if (allDay) return `${name};VALUE=DATE:${value.replace(/[-]/g, '').substring(0, 8)}`;
  const basic = value.replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  if (value.endsWith('Z') || !timeZone) return `${name}:${basic}`;
  return `${name};TZID=${timeZone}:${basic}`;
}

/** The iCalendar object of an iMIP message: one VEVENT of `body` lines, folded. */
export function imipCalendar(method: 'REQUEST' | 'CANCEL' | 'REPLY', uid: string, body: string[]): string {
  const now = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const lines = [
    'BEGIN:VCALENDAR',
    'PRODID:-//Bulwark Mail//Bulwark Webmail//EN',
    'VERSION:2.0',
    'CALSCALE:GREGORIAN',
    `METHOD:${method}`,
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${now}`,
    ...body,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}

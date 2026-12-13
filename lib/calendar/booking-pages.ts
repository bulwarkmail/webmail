import { randomBytes } from 'node:crypto';
import { getStatePath } from '@/lib/admin/paths';
import { getStore, type CollectionOptions } from '@/lib/shared-store';
import { isValidEmail } from '@/lib/validation';
import { SchedulingError } from './scheduling-error';

const day = 86400000;
export const BOOKINGS_COLLECTION: CollectionOptions = {
  ttlMs: 400 * day,
  local: {
    dir: () => getStatePath('booking-pages'),
    file: id => id + '.json',
    idOf: path => /^[a-f0-9]{64}\.json$/.test(path) ? path.slice(0, -5) : null,
    mode: 0o600,
  },
};

export interface AppointmentRequest {
  id: string;
  start: number;
  email: string;
  status: 'pending' | 'approved';
}
export interface BookingPage {
  key: string;
  title: string;
  location: string;
  zone: string;
  starts: number[];
  minutes: number;
  buffer: number;
  notice: number;
  advance: number;
  paused: boolean;
  version: string;
  verified: number;
  requests: AppointmentRequest[];
}

type Input = Record<string, unknown>;
const minute = 60000;
const random = () => randomBytes(24).toString('hex');
const bounded = (n: unknown, min: number, max: number): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max;
const clean = (s: unknown): s is string => typeof s === 'string' && s.length <= 160 && !/[\r\n]/.test(s);

function publish(input: Input, now: number, version: string): BookingPage {
  const { title, location, zone, starts, minutes, buffer, notice, advance } = input;
  if (!clean(title) || !title.trim() || !clean(location) || !clean(zone) ||
      !bounded(minutes, 5, 720) || !bounded(buffer, 0, 240) || !bounded(notice, 0, 43200) ||
      !bounded(advance, 1, 365) || notice >= advance * 1440 ||
      !Array.isArray(starts) || !starts.length || starts.length > 50 || new Set(starts).size !== starts.length ||
      !starts.every(t => bounded(t, now + notice * minute + 1, now + 365 * day))) throw new SchedulingError(400);
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); } catch { throw new SchedulingError(400); }
  return { key: random(), title: title.trim(), location: location.trim(), zone, starts: [...starts].sort((a,b) => a-b),
    minutes, buffer, notice, advance, paused: false, requests: [], version, verified: now };
}

/** Published windows only. Pending and approved requests both block overlapping
 * slots on every page of the organizer. Calendar events are handled separately. */
function available(pages: BookingPage[], page: BookingPage, now: number, except?: AppointmentRequest) {
  return page.starts.filter(start => start > now + page.notice * minute && start <= now + page.advance * day &&
    !pages.some(other => other.requests.some(request => request !== except &&
      start - page.buffer * minute < request.start + (other.minutes + other.buffer) * minute &&
      request.start - other.buffer * minute < start + (page.minutes + page.buffer) * minute)));
}

export async function operateBooking(owner: string, input: Input, guestKey: string | undefined, version: string) {
  if (!/^[a-f0-9]{64}$/.test(owner)) throw new SchedulingError(404);
  const docs = getStore().collection('booking-pages', BOOKINGS_COLLECTION);
  const { action, start, id } = input;
  const parse = (data?: Buffer | null): BookingPage[] => data ? JSON.parse(data.toString()) : [];
  function find(pages: BookingPage[]) {
    const page = pages.find(p => p.key === (guestKey ?? input.page));
    if (!page || (guestKey !== undefined && page.version !== version)) throw new SchedulingError(404);
    return page;
  }
  function lookup(page: BookingPage) {
    const row = page.requests.find(r => r.id === id);
    if (!row) throw new SchedulingError(404);
    return row;
  }
  const cutoff = Date.now() - 30 * day;
  const expired = (p: BookingPage) => Math.max(...p.starts) <= cutoff || p.requests.some(r => r.start <= cutoff);
  if (guestKey !== undefined && action === 'view') {
    let pages = parse((await docs.get(owner))?.data);
    find(pages);
    if (pages.some(expired)) {
      const current = await docs.update(owner, raw => {
        const kept = parse(raw).filter(p => Math.max(...p.starts) > cutoff);
        for (const p of kept) p.requests = p.requests.filter(r => r.start > cutoff);
        return kept.length ? JSON.stringify(kept) : null;
      });
      pages = parse(current.data);
    }
    const page = find(pages);
    const row = id === undefined ? undefined : page.requests.find(r => r.id === id);
    if (id !== undefined && !row) throw new SchedulingError(410);
    const paused = page.paused || !(page.verified > cutoff);
    if (paused && !row) throw new SchedulingError(404);
    const { title, location, minutes, zone } = page;
    return { title, location, minutes, zone, starts: paused ? [] : available(pages, page, Date.now(), row),
      ...(row && { status: row.status, start: row.start }) };
  }
  if (guestKey === undefined && action === 'list') {
    const pages = parse((await docs.get(owner))?.data);
    if (pages.every(p => p.version === version && p.verified > Date.now() - day && !expired(p))) return { pages };
  }
  const receipt = random();
  const result = await docs.update(owner, raw => {
    const now = Date.now();
    const pages = parse(raw).filter(p => Math.max(...p.starts) + 30 * day > now);
    for (const p of pages) p.requests = p.requests.filter(r => r.start + 30 * day > now);
    if (guestKey !== undefined) {
      const page = find(pages);
      if (action === 'withdraw') {
        const row = lookup(page);
        if (row.status !== 'pending') throw new SchedulingError(409);
        page.requests.splice(page.requests.indexOf(row), 1);
      } else if (action === 'request' || action === 'move') {
        const row = action === 'move' ? lookup(page) : undefined;
        if (page.paused || !(page.verified > now - 30 * day) || row?.status === 'approved' || typeof start !== 'number' ||
            !available(pages, page, now, row).includes(start)) throw new SchedulingError(409);
        if (row) row.start = start;
        else {
          if (typeof input.email !== 'string' || !isValidEmail(input.email)) throw new SchedulingError(400);
          const email = input.email.toLowerCase();
          if (pages.some(p => p.requests.some(r => r.status === 'pending' && r.start > now && r.email.toLowerCase() === email))) {
            throw new SchedulingError(409);
          }
          page.requests.push({ id: receipt, email: input.email, start, status: 'pending' });
        }
      } else throw new SchedulingError(404);
    } else if (action === 'list') {
      for (const page of pages) { page.version = version; page.verified = now; }
    } else if (action === 'publish') {
      if (pages.length >= 10) throw new SchedulingError(409);
      pages.unshift(publish(input, now, version));
    } else {
      const page = find(pages);
      if (action === 'pause' || action === 'resume') page.paused = action === 'pause';
      else if (action === 'delete' && page.paused && page.requests.every(r => r.start <= now)) pages.splice(pages.indexOf(page), 1);
      else if (action === 'approve' || action === 'remove') {
        const row = lookup(page);
        if (row.start !== start) throw new SchedulingError(409);
        if (action === 'approve') {
          if (row.start <= now || row.status !== 'pending') throw new SchedulingError(409);
          row.status = 'approved';
        } else page.requests.splice(page.requests.indexOf(row), 1);
      } else throw new SchedulingError(409);
    }
    return pages.length ? JSON.stringify(pages) : null;
  });
  if (guestKey !== undefined) return action === 'request' ? { id: receipt } : { ok: true };
  return { pages: parse(result.data) };
}

import { SchedulingError as PollError } from './scheduling-error';
import { randomBytes } from 'node:crypto';
import { getStatePath } from '@/lib/admin/paths';
import { getStore, type CollectionOptions } from '@/lib/shared-store';

export const POLLS_COLLECTION: CollectionOptions = {
  // Options are bounded to 366 days after creation. Expire inactive accounts too.
  ttlMs: 400 * 86400000,
  local: {
    dir: () => getStatePath('meeting-polls'),
    file: id => id + '.json',
    idOf: path => /^[a-f0-9]{64}\.json$/.test(path) ? path.slice(0, -5) : null,
    mode: 0o600,
  },
};

export type Choice = 'yes' | 'prefer' | 'no';
export interface MeetingPoll {
  id: string;
  policyVersion?: string;
  verified?: number;
  cancelledAt?: number;
  title: string;
  zone: string;
  starts: number[];
  minutes: number;
  deadline: number;
  status: 'open' | 'closed' | 'cancelled';
  guests: Array<{ email: string; key: string; votes: Choice[] }>;
}

const day = 86400000;
const random = () => randomBytes(24).toString('hex');
type Input = Record<string, unknown>;
function create(input: Input, now: number): MeetingPoll | null {
  const { title, zone, starts, minutes, deadline, emails } = input;
  if (typeof title !== 'string' || !title.trim() || title.length > 150 || /[\r\n]/.test(title) ||
      typeof zone !== 'string' || zone.length > 80 ||
      typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 5 || minutes > 1440 ||
      typeof deadline !== 'number' || !Number.isSafeInteger(deadline) || deadline <= now ||
      !Array.isArray(starts) || starts.length < 2 || starts.length > 20 || new Set(starts).size !== starts.length ||
      !starts.every(t => Number.isSafeInteger(t) && t > deadline && t <= now + 366 * day) ||
      !Array.isArray(emails) || !emails.length || emails.length > 50 ||
      !emails.every(v => typeof v === 'string' && v.length <= 254 && /^[^\s@,;<>]+@[^\s@,;<>]+$/.test(v))) return null;
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); } catch { return null; }
  const unique = new Set<string>(emails.map(v => v.toLowerCase()));
  if (unique.size !== emails.length) return null;
  return { id: random(), title: title.trim(), zone, starts: [...starts].sort((a,b) => a-b), minutes, deadline,
    status: 'open', guests: emails.map(email => ({ email, key: random(), votes: [] })) };
}

export async function operatePoll(owner: string, input: Input, guestKey?: string, policyVersion = '') {
  if (!/^[a-f0-9]{64}$/.test(owner)) throw new PollError(404);
  const docs = getStore().collection('meeting-polls', POLLS_COLLECTION);
  const { action, id, votes } = input;
  const parse = (data?: Buffer | null): MeetingPoll[] => data ? JSON.parse(data.toString()) : [];
  const find = (rows: MeetingPoll[]) => {
    const poll = rows.find(p => p.id === id);
    if (!poll) throw new PollError(404);
    return poll;
  };
  const voter = (poll: MeetingPoll) => {
    const guest = poll.guests.find(g => g.key === guestKey);
    if (!guest || !poll.verified || poll.verified + 30 * day <= Date.now() || poll.policyVersion !== policyVersion || poll.status === 'cancelled') throw new PollError(404);
    if (poll.status !== 'open' || Date.now() >= poll.deadline) throw new PollError(409);
    return guest;
  };
  const publicView = (poll: MeetingPoll) => {
    const { title, starts, minutes, zone, deadline, status } = poll;
    return { title, starts, minutes, zone, deadline, votes: voter(poll).votes,
      open: status === 'open' && deadline > Date.now() };
  };
  const fresh = (p: MeetingPoll) => (p.cancelledAt ?? Math.max(...p.starts)) + 30 * day > Date.now();
  if (action === 'list' && guestKey === undefined) {
    const polls = parse((await docs.get(owner))?.data);
    if (polls.every(p => fresh(p) && p.policyVersion === policyVersion && p.verified && p.verified > Date.now() - day)) return { polls };
    // A verified organizer can resume voting after calendar policy changes.
    const updated = await docs.update(owner, raw => {
      const current = parse(raw).filter(fresh);
      for (const poll of current) { poll.policyVersion = policyVersion; poll.verified = Date.now(); }
      return current.length ? JSON.stringify(current) : null;
    });
    return { polls: parse(updated.data) };
  }
  if (action === 'view' && guestKey !== undefined) {
    const polls = parse((await docs.get(owner))?.data);
    const poll = find(polls);
    if (poll.guests.some(g => g.key === guestKey) && !polls.every(fresh)) {
      const updated = await docs.update(owner, raw => {
        const kept = parse(raw).filter(fresh);
        return kept.length ? JSON.stringify(kept) : null;
      });
      return publicView(find(parse(updated.data)));
    }
    return publicView(poll);
  }
  const { data } = await docs.update(owner, raw => {
    const rows = parse(raw).filter(fresh);
    const now = Date.now();
    if (guestKey !== undefined) {
      const poll = find(rows);
      const guest = voter(poll);
      if (action !== 'vote' || poll.status !== 'open' || now >= poll.deadline) throw new PollError(409);
      if (!Array.isArray(votes) || votes.length !== poll.starts.length ||
          !votes.every(v => v === 'yes' || v === 'prefer' || v === 'no')) throw new PollError(400);
      guest.votes = votes;
    } else if (action === 'create') {
      if (rows.length >= 25) throw new PollError(409);
      const poll = create(input, now);
      if (!poll) throw new PollError(400);
      poll.verified = now;
      poll.policyVersion = policyVersion;
      rows.unshift(poll);
    } else {
      const poll = find(rows);
      if (action === 'close' && poll.status === 'open') poll.status = 'closed';
      else if (action === 'cancel' && poll.status !== 'cancelled') {
        poll.status = 'cancelled';
        poll.cancelledAt = now;
        poll.guests = [];
      }
      else if (action === 'delete' && poll.status !== 'open') rows.splice(rows.indexOf(poll), 1);
      else throw new PollError(409);
    }
    return rows.length ? JSON.stringify(rows) : null;
  });
  const result = parse(data);
  return guestKey !== undefined ? publicView(find(result)) : { polls: result };
}

import { createHash } from 'node:crypto';
import { loadState, updateState } from './password';
import { enabled, readAccess } from './delegation';
import type { AdminSessionPayload, AdminSessionRecord, AdminStateData } from './types';

export type SessionView = Omit<AdminSessionRecord, 'delegationVersion'> & { id: string; current: boolean; delegated?: boolean; protected?: boolean };

function publicId(sid: string) {
  return createHash('sha256').update('admin-inventory:').update(sid).digest('hex');
}

// Keep only coarse hints. User-agent strings can contain identifying information.
function clientHint(ua: string) {
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox|Chrome|Safari/.exec(ua)?.[0];
  const platform = /Android|iPhone|iPad|Windows|Macintosh|Linux/.exec(ua)?.[0];
  return [browser, platform].filter(Boolean).join(' / ');
}

function live(state: AdminStateData, now: number) {
  return Object.entries(state.adminSessions ?? {}).filter(([sid, row]) =>
    row.expires > now && !Object.hasOwn(state.revokedSessions ?? {}, sid));
}

export async function recordSession(payload: AdminSessionPayload, ua: string) {
  const now = Math.floor(Date.now() / 1000);
  const recent = (await loadState())?.adminSessions?.[payload.sid];
  if (recent && now - recent.active < 60) return;
  await updateState(previous => {
    const date = new Date(now * 1000).toISOString();
    const state = previous ?? { createdAt: date, lastLogin: null, passwordChangedAt: date };
    if ((state.sessionGeneration ?? 0) !== payload.gen || state.revokedSessions?.[payload.sid] || payload.exp <= now) return state;
    const rows = Object.fromEntries(live(state, now));
    rows[payload.sid] = {
      delegationVersion: payload.delegation?.version,
      name: payload.name,
      via: payload.via ?? (payload.slot === undefined ? 'password' : 'unknown'),
      client: clientHint(ua),
      started: payload.iat,
      active: Math.max(rows[payload.sid]?.active ?? 0, now),
      expires: payload.exp,
    };
    return { ...state, adminSessions: rows };
  });
}

export async function listSessions(current: AdminSessionPayload, passwordEnabled: boolean): Promise<SessionView[]> {
  const state = await loadState();
  if (!state || current.gen !== (state.sessionGeneration ?? 0)) return [];
  const version = enabled() ? (await readAccess()).version : null;
  return live(state, Math.floor(Date.now() / 1000))
    .filter(([, row]) => passwordEnabled || row.via !== 'password')
    .filter(([, row]) => !row.delegationVersion || row.delegationVersion === version)
    .map(([sid, { name, client, via, started, active, expires, delegationVersion }]) =>
      ({ name, client, via, started, active, expires, id: publicId(sid), current: sid === current.sid,
        ...(delegationVersion ? { delegated: true } : current.delegation ? { protected: true } : {}) }))
    .sort((a, b) => b.active - a.active || a.id.localeCompare(b.id));
}

export class SessionChanged extends Error {}

export async function revokeSelectedSessions(current: AdminSessionPayload, ids: string[]) {
  const selected = new Set(ids);
  const now = Math.floor(Date.now() / 1000);
  let ended: Array<{ id: string; name?: string; via: string; delegated: boolean }> = [];
  if (!await loadState()) return ended;
  await updateState(state => {
    ended = [];
    if (!state || current.exp <= now || current.gen !== (state.sessionGeneration ?? 0) || state.revokedSessions?.[current.sid]) {
      throw new SessionChanged('Administrator session changed');
    }
    const revoked = Object.fromEntries(Object.entries(state.revokedSessions ?? {}).filter(([, exp]) => exp >= now));
    const rows = Object.fromEntries(live(state, now));
    for (const [sid, row] of Object.entries(rows)) {
      const id = publicId(sid);
      // Delegated administrators cannot remove a full administrator's access.
      if (current.delegation && row.delegationVersion !== current.delegation.version) continue;
      if (sid !== current.sid && selected.has(id)) {
        revoked[sid] = row.expires;
        delete rows[sid];
        ended.push({ id, name: row.name, via: row.via, delegated: !!row.delegationVersion });
      }
    }
    return { ...state, adminSessions: rows, revokedSessions: revoked };
  });
  return ended.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
}

export async function endSessions(current: AdminSessionPayload, ids: string[]) {
  return (await revokeSelectedSessions(current, ids)).map(row => row.id);
}

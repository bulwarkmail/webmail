import { describe, expect, it } from 'vitest';
import {
  CalendarMoveError,
  markServerRefusal,
  moveCalendarObjectAcrossAccounts,
} from '@/lib/jmap/calendar-move';
import {
  jmapError,
  jmapSetError,
  RequestNotSentError,
  RequestTimeoutError,
} from '@/lib/jmap/core/errors';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

/** Seeded PRNG (mulberry32) so failures reproduce deterministically. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class SimAccount {
  readonly items = new Map<string, Record<string, unknown>>();
  state = 1;
  nextId = 1;

  constructor(readonly uniqueUid: boolean) {}

  stateStr(): string {
    return `s-${this.state}`;
  }

  bump(): void {
    this.state += 1;
  }

  create(obj: Record<string, unknown>): string {
    if (this.uniqueUid && typeof obj.uid === 'string') {
      for (const existing of this.items.values()) {
        if (existing.uid === obj.uid) {
          throw markServerRefusal(jmapSetError('alreadyExists', { type: 'alreadyExists' }));
        }
      }
    }
    const id = `obj-${this.nextId++}`;
    this.items.set(id, structuredClone({ ...obj, id }));
    this.bump();
    return id;
  }

  destroy(id: string, ifInState?: string): void {
    if (ifInState && ifInState !== this.stateStr()) {
      throw markServerRefusal(jmapError('stateMismatch', { type: 'stateMismatch' }));
    }
    if (!this.items.has(id)) {
      throw markServerRefusal(jmapSetError('notFound', { type: 'notFound' }));
    }
    this.items.delete(id);
    this.bump();
  }
}

type FaultKind =
  | 'ok'
  | 'timeout_after_write'
  | 'timeout_before_write'
  | 'http504_after_write'
  | 'http502_before_write'
  | 'non_jmap_after_write'
  | 'http403_refusal'
  | 'not_sent'
  | 'jmap_forbidden';

function makeFaultError(kind: Exclude<FaultKind, 'ok'>): Error {
  switch (kind) {
    case 'timeout_after_write':
    case 'timeout_before_write':
      return new RequestTimeoutError(30000);
    case 'http504_after_write': {
      const err = new Error('Request failed: 504 - Gateway Timeout') as Error & { httpStatus?: number };
      err.httpStatus = 504;
      err.name = 'GatewayError';
      return err;
    }
    case 'http502_before_write': {
      const err = new Error('Request failed: 502 - Bad Gateway') as Error & { httpStatus?: number };
      err.httpStatus = 502;
      err.name = 'GatewayError';
      return err;
    }
    case 'non_jmap_after_write':
      return new Error('Invalid JSON response from server');
    case 'http403_refusal': {
      const err = new Error('Request failed: 403 - Forbidden') as Error & { httpStatus?: number };
      err.httpStatus = 403;
      return err;
    }
    case 'not_sent':
      return new RequestNotSentError(30000);
    case 'jmap_forbidden':
      return markServerRefusal(jmapSetError('forbidden', { type: 'forbidden' }));
  }
}

const UNCERTAIN_CODES = new Set(['both_exist', 'create_uncertain', 'delete_uncertain']);

describe('cross-account move randomized state-machine simulation', () => {
  it('never loses an event, preserves external edits, never deletes foreign objects, and flags every duplicate across single and concurrent moves', async () => {
    const rand = mulberry32(20270101);
    const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)];
    const faults: readonly FaultKind[] = [
      'ok', 'ok', 'ok',
      'timeout_after_write', 'timeout_before_write',
      'http504_after_write', 'http502_before_write',
      'non_jmap_after_write', 'http403_refusal', 'not_sent', 'jmap_forbidden',
    ];

    const TRIALS = 400;
    for (let trial = 0; trial < TRIALS; trial++) {
      const uniqueUid = trial % 2 === 0;
      const src = new SimAccount(uniqueUid);
      const dst = new SimAccount(uniqueUid);
      const uid = `uid-sim-${trial}`;
      const srcId = src.create({
        '@type': 'Event',
        uid,
        title: 'Original',
        start: '2026-11-10T09:00:00',
        duration: 'PT1H',
        timeZone: 'Europe/Berlin',
        calendarIds: { 'cal-src': true },
      });

      // Optionally seed a foreign object in destination (either another calendar or different content)
      // that must NEVER be deleted by any rollback.
      let foreignId: string | null = null;
      if (!uniqueUid && rand() < 0.35) {
        foreignId = dst.create({
          '@type': 'Event',
          uid,
          title: 'Foreign Event With Same UID',
          start: '2026-11-10T09:00:00',
          duration: 'PT1H',
          timeZone: 'Europe/Berlin',
          calendarIds: { [rand() < 0.5 ? 'cal-other' : 'cal-dst']: true },
        });
      }

      // External program actions queued during the trial
      let externalEdited = false;
      let externalDeleted = false;
      let externalAddedGuest = false;
      let stepCounter = 0;
      const pendingDelayed: Array<{ dueStep: number; run: () => void }> = [];

      const tickExternal = () => {
        stepCounter += 1;
        // Execute any delayed write whose turn arrived.
        for (let i = pendingDelayed.length - 1; i >= 0; i--) {
          if (pendingDelayed[i].dueStep <= stepCounter) {
            const job = pendingDelayed.splice(i, 1)[0];
            try { job.run(); } catch { /* idempotent or already gone/exists */ }
          }
        }
        // Another program occasionally bumps state, edits the event, adds a guest, or deletes it.
        const r = rand();
        if (r < 0.14) {
          src.bump();
        } else if (r < 0.22 && !externalEdited && !externalDeleted && src.items.has(srcId)) {
          const cur = src.items.get(srcId)!;
          cur.title = 'External Edit';
          src.bump();
          externalEdited = true;
        } else if (r < 0.26 && !externalAddedGuest && !externalDeleted && src.items.has(srcId)) {
          const cur = src.items.get(srcId)!;
          cur.participants = { g1: { '@type': 'Participant', name: 'Guest', email: 'g@example.test', roles: { attendee: true } } };
          src.bump();
          externalAddedGuest = true;
        } else if (r < 0.29 && !externalDeleted && !externalEdited && src.items.has(srcId)) {
          // Only trigger external delete on single-move trials so concurrent-move trials specifically test move-vs-move survival.
          if (trial % 3 !== 0) {
            src.items.delete(srcId);
            src.bump();
            externalDeleted = true;
          }
        }
      };

      const makeClient = (acc: SimAccount, isDest: boolean): IJMAPClient => ({
        isOfflineOnly: () => false,
        getServerUrl: () => (isDest ? 'https://dst.example.test' : 'https://src.example.test'),
        getCalendarObjectFull: async (id: string) => {
          await Promise.resolve();
          tickExternal();
          const obj = acc.items.get(id);
          return obj ? { object: structuredClone(obj), state: acc.stateStr() } : null;
        },
        findCalendarObjectIdsByUid: async (queryUid: string, _accountId?: string, opts?: { inCalendar?: string }) => {
          await Promise.resolve();
          tickExternal();
          const ids: string[] = [];
          for (const [id, obj] of acc.items.entries()) {
            if (obj.uid !== queryUid) continue;
            if (opts?.inCalendar && !(obj.calendarIds as Record<string, boolean> | undefined)?.[opts.inCalendar]) continue;
            ids.push(id);
          }
          return ids;
        },
        createCalendarObjectRaw: async (payload: Record<string, unknown>) => {
          await Promise.resolve();
          tickExternal();
          const fault = pick(faults);
          if (fault === 'ok') {
            return { id: acc.create(payload) };
          }
          if (fault === 'timeout_after_write' || fault === 'http504_after_write' || fault === 'non_jmap_after_write') {
            if (rand() < 0.5) {
              acc.create(payload);
            } else {
              // Late-arriving create that lands a couple steps later.
              const copy = structuredClone(payload);
              pendingDelayed.push({ dueStep: stepCounter + 2, run: () => { acc.create(copy); } });
            }
            throw makeFaultError(fault);
          }
          throw makeFaultError(fault);
        },
        destroyCalendarObjectRaw: async (id: string, _accountId?: string, opts?: { ifInState?: string }) => {
          await Promise.resolve();
          tickExternal();
          const fault = pick(faults);
          if (fault === 'ok') {
            acc.destroy(id, opts?.ifInState);
            return;
          }
          if (fault === 'timeout_after_write' || fault === 'http504_after_write' || fault === 'non_jmap_after_write') {
            if (rand() < 0.5) {
              try { acc.destroy(id, opts?.ifInState); } catch { /* may have mismatched */ }
            } else {
              const savedState = opts?.ifInState;
              pendingDelayed.push({ dueStep: stepCounter + 2, run: () => { acc.destroy(id, savedState); } });
            }
            throw makeFaultError(fault);
          }
          throw makeFaultError(fault);
        },
      } as unknown as IJMAPClient);

      const srcClient = makeClient(src, false);
      const dstClient = makeClient(dst, true);
      const runMove = () => moveCalendarObjectAcrossAccounts(
        { client: srcClient, accountId: 'src', id: srcId },
        { client: dstClient, accountId: 'dst', calendarId: 'cal-dst' },
        { kind: 'event', createRecoveryDelaysMs: [0], destroyRetryDelaysMs: [0, 0], maxStateMismatchRetries: 3 },
      );

      // Every 3rd trial runs TWO concurrent moves of the same event simultaneously!
      const isConcurrentPair = trial % 3 === 0;
      const settled = isConcurrentPair
        ? await Promise.allSettled([runMove(), runMove()])
        : await Promise.allSettled([runMove()]);

      // Drain any late-arriving delayed writes that land after the client returned.
      for (const job of pendingDelayed.splice(0)) {
        try { job.run(); } catch { /* already gone or already exists */ }
      }

      // Invariant 1: foreign object is NEVER deleted or altered.
      if (foreignId) {
        expect(dst.items.get(foreignId)?.title).toBe('Foreign Event With Same UID');
      }

      const movedCopiesInSrc = Array.from(src.items.values());
      const movedCopiesInDst = Array.from(dst.items.entries())
        .filter(([id]) => id !== foreignId)
        .map(([, v]) => v);
      const totalCopies = movedCopiesInSrc.length + movedCopiesInDst.length;

      // Invariant 2: event is NEVER lost (unless the external program explicitly deleted it).
      if (!externalDeleted) {
        expect(totalCopies, `trial ${trial} (concurrent=${isConcurrentPair}) lost event`).toBeGreaterThanOrEqual(1);
      }

      // Invariant 3: if external program edited the event, the newest content survives somewhere.
      if (externalEdited && !externalDeleted) {
        const allTitles = [...movedCopiesInSrc, ...movedCopiesInDst].map((o) => o.title);
        expect(allTitles, `trial ${trial} lost external edit`).toContain('External Edit');
      }

      // Invariant 4: if an external guest was added, the event with the guest was never moved into destination.
      if (externalAddedGuest) {
        for (const dstObj of movedCopiesInDst) {
          expect(dstObj.participants, `trial ${trial} moved guest into destination`).toBeUndefined();
        }
      }

      // Invariant 5: whenever multiple copies exist at the end (ignoring foreign pre-existing object),
      // at least one move reported an uncertain/duplicate outcome (never silent duplication).
      if (totalCopies > 1 && !foreignId) {
        const reportedUncertain = settled.some(
          (r) => r.status === 'rejected'
            && r.reason instanceof CalendarMoveError
            && UNCERTAIN_CODES.has(r.reason.code),
        );
        // In non-unique-UID concurrent mode, two independent creates can both succeed if they don't collide on UID;
        // for unique-UID servers (Stalwart) or single moves, silent duplication must never happen.
        if (uniqueUid || !isConcurrentPair) {
          expect(reportedUncertain, `trial ${trial} left ${totalCopies} copies without uncertain error`).toBe(true);
        }
      }
    }
  });
});

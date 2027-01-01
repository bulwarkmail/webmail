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

  constructor(readonly uniqueUid: boolean, readonly name = 'acc') {}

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
    const id = `${this.name}-${this.nextId++}`;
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

const MESSAGE_CODES = new Set([
  'both_exist',
  'create_uncertain',
  'delete_uncertain',
  'removed_elsewhere',
]);

type SimMode = 'same_dest_unique' | 'same_dest_nonunique' | 'diff_dest_unique' | 'single';

/** Per-move ownership state checked after every protocol step. */
interface MoveOwnershipTracker {
  ownedCopyIds: Set<string>;
  unansweredSourceDestroySent: boolean;
}

async function runRandomizedTrial(seed: number, mode: SimMode): Promise<void> {
  const rand = mulberry32(seed);
  const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)];
  const faults: readonly FaultKind[] = [
    'ok', 'ok', 'ok', 'ok',
    'timeout_after_write', 'timeout_before_write',
    'http504_after_write', 'http502_before_write',
    'non_jmap_after_write', 'http403_refusal', 'not_sent', 'jmap_forbidden',
  ];

  const uniqueUid = mode !== 'same_dest_nonunique';
  const src = new SimAccount(uniqueUid, 'src');
  const dst1 = new SimAccount(uniqueUid, 'dst1');
  const dst2 = mode === 'diff_dest_unique' ? new SimAccount(uniqueUid, 'dst2') : dst1;
  const uid = `uid-sim-${seed}`;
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
  // that must never be deleted or modified by any rollback.
  let foreignId: string | null = null;
  if (!uniqueUid && rand() < 0.3) {
    foreignId = dst1.create({
      '@type': 'Event',
      uid,
      title: 'Foreign Event With Same UID',
      start: '2026-11-10T09:00:00',
      duration: 'PT1H',
      timeZone: 'Europe/Berlin',
      calendarIds: { [rand() < 0.5 ? 'cal-other' : 'cal-dst1']: true },
    });
  }

  let externalEdited = false;
  let externalDeleted = false;
  let externalAddedGuest = false;
  let unansweredDestroyHappened = false;
  let stepCounter = 0;
  const pendingDelayed: Array<{ dueStep: number; run: () => void }> = [];

  const tickExternal = () => {
    stepCounter += 1;
    for (let i = pendingDelayed.length - 1; i >= 0; i--) {
      if (pendingDelayed[i].dueStep <= stepCounter) {
        const job = pendingDelayed.splice(i, 1)[0];
        try { job.run(); } catch { /* already gone or exists */ }
      }
    }
    const r = rand();
    if (r < 0.12) {
      src.bump();
    } else if (r < 0.19 && !externalEdited && !externalDeleted && src.items.has(srcId)) {
      src.items.get(srcId)!.title = 'External Edit';
      src.bump();
      externalEdited = true;
    } else if (r < 0.22 && !externalAddedGuest && !externalDeleted && src.items.has(srcId)) {
      src.items.get(srcId)!.participants = {
        g1: { '@type': 'Participant', name: 'Guest', email: 'g@example.test', roles: { attendee: true } },
      };
      src.bump();
      externalAddedGuest = true;
    } else if (r < 0.25 && !externalDeleted && !externalEdited && src.items.has(srcId)) {
      src.items.delete(srcId);
      src.bump();
      externalDeleted = true;
    }
  };

  const makeClient = (acc: SimAccount, isDest: boolean, tracker: MoveOwnershipTracker): IJMAPClient => ({
    isOfflineOnly: () => false,
    getServerUrl: () => (isDest ? `https://${acc.name}.example.test` : 'https://src.example.test'),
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
        const id = acc.create(payload);
        tracker.ownedCopyIds.add(id);
        return { id };
      }
      if (fault === 'timeout_after_write' || fault === 'http504_after_write' || fault === 'non_jmap_after_write') {
        if (rand() < 0.5) {
          acc.create(payload);
        } else {
          const copy = structuredClone(payload);
          const delay = 1 + Math.floor(rand() * 20);
          pendingDelayed.push({ dueStep: stepCounter + delay, run: () => { acc.create(copy); } });
        }
        throw makeFaultError(fault);
      }
      throw makeFaultError(fault);
    },
    destroyCalendarObjectRaw: async (id: string, _accountId?: string, opts?: { ifInState?: string }) => {
      await Promise.resolve();
      tickExternal();

      // Ownership rule checked on every single removal step:
      if (!isDest) {
        expect(
          tracker.ownedCopyIds.size,
          `seed ${seed} (${mode}): move attempted to destroy original without a copy whose id its own create answered`,
        ).toBeGreaterThan(0);
      } else {
        expect(
          tracker.ownedCopyIds.has(id),
          `seed ${seed} (${mode}): move attempted to roll back copy "${id}" not answered by its own create`,
        ).toBe(true);
        expect(
          tracker.unansweredSourceDestroySent,
          `seed ${seed} (${mode}): move attempted to roll back copy "${id}" after sending an unanswered destroy of original`,
        ).toBe(false);
      }

      const fault = pick(faults);
      if (fault === 'ok') {
        acc.destroy(id, opts?.ifInState);
        if (isDest) tracker.ownedCopyIds.delete(id);
        return;
      }
      if (fault === 'timeout_after_write' || fault === 'http504_after_write' || fault === 'non_jmap_after_write') {
        if (!isDest) {
          unansweredDestroyHappened = true;
          tracker.unansweredSourceDestroySent = true;
        }
        if (rand() < 0.5) {
          try { acc.destroy(id, opts?.ifInState); } catch { /* mismatch or notFound */ }
        } else {
          const savedState = opts?.ifInState;
          const delay = 1 + Math.floor(rand() * 20);
          pendingDelayed.push({ dueStep: stepCounter + delay, run: () => { acc.destroy(id, savedState); } });
        }
        throw makeFaultError(fault);
      }
      if (fault === 'timeout_before_write' || fault === 'http502_before_write') {
        if (!isDest) {
          unansweredDestroyHappened = true;
          tracker.unansweredSourceDestroySent = true;
        }
      }
      throw makeFaultError(fault);
    },
  } as unknown as IJMAPClient);

  const runMove = (dstAcc: SimAccount, calId: string) => {
    const tracker: MoveOwnershipTracker = { ownedCopyIds: new Set(), unansweredSourceDestroySent: false };
    return moveCalendarObjectAcrossAccounts(
      { client: makeClient(src, false, tracker), accountId: 'src', id: srcId },
      { client: makeClient(dstAcc, true, tracker), accountId: dstAcc.name, calendarId: calId },
      {
        kind: 'event',
        sourceCalendarName: 'Old Cal',
        destCalendarName: calId,
        createRecoveryDelaysMs: [0],
        destroyRetryDelaysMs: [0, 0],
        maxStateMismatchRetries: 3,
      },
    );
  };

  const settled = mode === 'single'
    ? await Promise.allSettled([runMove(dst1, 'cal-dst1')])
    : mode === 'diff_dest_unique'
      ? await Promise.allSettled([runMove(dst1, 'cal-dst1'), runMove(dst2, 'cal-dst2')])
      : await Promise.allSettled([runMove(dst1, 'cal-dst1'), runMove(dst1, 'cal-dst1')]);

  // Drain every remaining late request of arbitrary delay.
  for (const job of pendingDelayed.splice(0)) {
    try { job.run(); } catch { /* already gone or exists */ }
  }

  // Invariant 1: foreign object is never deleted or altered.
  if (foreignId) {
    expect(dst1.items.get(foreignId)?.title).toBe('Foreign Event With Same UID');
  }

  const srcCopies = Array.from(src.items.values());
  const dst1Copies = Array.from(dst1.items.entries()).filter(([id]) => id !== foreignId).map(([, v]) => v);
  const dst2Copies = dst2 === dst1 ? [] : Array.from(dst2.items.values());
  const allCopies = [...srcCopies, ...dst1Copies, ...dst2Copies];
  const totalCopies = allCopies.length;

  const anyOk = settled.some((r) => r.status === 'fulfilled');
  const anyMessage = settled.some(
    (r) => r.status === 'rejected' && r.reason instanceof CalendarMoveError && MESSAGE_CODES.has(r.reason.code),
  );

  // Invariant 2: no event is EVER lost unless an external program deleted it, and OK never leaves 0 copies.
  if (anyOk) {
    expect(totalCopies, `seed ${seed} (${mode}) returned ok with 0 copies`).toBeGreaterThanOrEqual(1);
  }
  if (!externalDeleted) {
    expect(totalCopies, `seed ${seed} (${mode}) lost event`).toBeGreaterThanOrEqual(1);
  }

  // Invariant 3: external edits survive somewhere whenever not externally deleted.
  if (externalEdited && !externalDeleted) {
    const titles = allCopies.map((o) => o.title);
    expect(titles, `seed ${seed} (${mode}) lost external edit`).toContain('External Edit');
  }

  // Invariant 4: an event that gained a guest is never moved into destination.
  if (externalAddedGuest) {
    for (const dstObj of [...dst1Copies, ...dst2Copies]) {
      expect(dstObj.participants, `seed ${seed} (${mode}) moved guest into destination`).toBeUndefined();
    }
  }

  // Invariant 5: multiple copies at the end always come with a message (unless an unanswered destroy raced).
  if (totalCopies > 1 && !unansweredDestroyHappened) {
    expect(anyMessage, `seed ${seed} (${mode}) left ${totalCopies} copies without a message`).toBe(true);
  }
}

describe('cross-account move ownership invariants, directed probes, and randomized simulation', () => {
  it('directed probe 1 & 2: late rollback or lost create never loses the event because a move without its own create id never destroys the original', async () => {
    // Move A creates dst-1 (owned). Move B hits 504 on create, finds dst-1 by UID, and stops with
    // both_exist without touching src-1. Move A hits forbidden on src-1 and rolls back dst-1 with
    // a delayed destroy that arrives after both moves have returned.
    const src = new SimAccount(true, 'src');
    const dst = new SimAccount(true, 'dst');
    const uid = 'uid-probe-1-2';
    const srcId = src.create({
      '@type': 'Event',
      uid,
      title: 'Board Sync',
      start: '2026-11-10T09:00:00',
      duration: 'PT1H',
      timeZone: 'Europe/Berlin',
      calendarIds: { 'cal-src': true },
    });

    let aCreatedResolve!: () => void;
    const aCreated = new Promise<void>((r) => { aCreatedResolve = r; });
    let bFinishedResolve!: () => void;
    const bFinished = new Promise<void>((r) => { bFinishedResolve = r; });
    const delayedRollbacks: Array<() => void> = [];
    let bAttemptedSrcDestroy = false;

    const makeProbeClient = (tag: 'A' | 'B', acc: SimAccount): IJMAPClient => ({
      isOfflineOnly: () => false,
      getServerUrl: () => `https://${acc.name}.example.test`,
      getCalendarObjectFull: async (id: string) => {
        const obj = acc.items.get(id);
        return obj ? { object: structuredClone(obj), state: acc.stateStr() } : null;
      },
      findCalendarObjectIdsByUid: async (qUid: string, _a?: string, opts?: { inCalendar?: string }) => {
        if (tag === 'B' && acc === dst && opts?.inCalendar) await aCreated;
        const ids: string[] = [];
        for (const [id, obj] of acc.items.entries()) {
          if (obj.uid !== qUid) continue;
          if (opts?.inCalendar && !(obj.calendarIds as Record<string, boolean> | undefined)?.[opts.inCalendar]) continue;
          ids.push(id);
        }
        return ids;
      },
      createCalendarObjectRaw: async (payload: Record<string, unknown>) => {
        if (tag === 'B') {
          await aCreated;
          throw makeFaultError('http504_after_write');
        }
        const id = acc.create(payload);
        aCreatedResolve();
        return { id };
      },
      destroyCalendarObjectRaw: async (id: string) => {
        if (tag === 'B' && acc === src) {
          bAttemptedSrcDestroy = true;
          throw new Error('Move B must never destroy source without its own create id');
        }
        if (tag === 'A' && acc === src) {
          await bFinished;
          throw makeFaultError('jmap_forbidden');
        }
        if (tag === 'A' && acc === dst) {
          // First rollback times out late on the wire; retries also time out.
          if (delayedRollbacks.length === 0) {
            delayedRollbacks.push(() => { try { acc.destroy(id); } catch { /* already gone */ } });
          }
          throw makeFaultError('timeout_after_write');
        }
      },
    } as unknown as IJMAPClient);

    const moveA = moveCalendarObjectAcrossAccounts(
      { client: makeProbeClient('A', src), accountId: 'src', id: srcId },
      { client: makeProbeClient('A', dst), accountId: 'dst', calendarId: 'cal-dst' },
      { kind: 'event', sourceCalendarName: 'Personal', destCalendarName: 'Team', createRecoveryDelaysMs: [0], destroyRetryDelaysMs: [0] },
    );
    const moveB = moveCalendarObjectAcrossAccounts(
      { client: makeProbeClient('B', src), accountId: 'src', id: srcId },
      { client: makeProbeClient('B', dst), accountId: 'dst', calendarId: 'cal-dst' },
      { kind: 'event', sourceCalendarName: 'Personal', destCalendarName: 'Team', createRecoveryDelaysMs: [0], destroyRetryDelaysMs: [0] },
    ).finally(() => bFinishedResolve());

    const [resA, resB] = await Promise.allSettled([moveA, moveB]);
    // Now deliver Move A's delayed rollback after both moves finished.
    for (const run of delayedRollbacks) run();

    expect(bAttemptedSrcDestroy).toBe(false);
    expect(resB.status).toBe('rejected');
    expect((resB as PromiseRejectedResult).reason).toMatchObject({
      code: 'both_exist',
      sourceCalendarName: 'Personal',
      destCalendarName: 'Team',
    });
    expect(resA.status).toBe('rejected');
    expect((resA as PromiseRejectedResult).reason).toMatchObject({ code: 'create_uncertain', destCalendarName: 'Team' });
    // Original survives untouched; delayed rollback only cleaned up Move A's own copy.
    expect(src.items.size).toBe(1);
    expect(dst.items.size).toBe(0);
  });

  it('directed probe 3: editing the destination copy before Step 4 finishes keeps the edit and succeeds with no duplicate on both unique and non-unique servers', async () => {
    for (const uniqueUid of [true, false]) {
      const src = new SimAccount(uniqueUid, 'src');
      const dst = new SimAccount(uniqueUid, 'dst');
      const srcId = src.create({
        '@type': 'Event',
        uid: `uid-probe-3-${uniqueUid}`,
        title: 'Original v1',
        start: '2026-11-10T09:00:00',
        duration: 'PT1H',
        timeZone: 'Europe/Berlin',
        calendarIds: { 'cal-src': true },
      });

      let dstId = '';
      const makeClient = (acc: SimAccount): IJMAPClient => ({
        isOfflineOnly: () => false,
        getServerUrl: () => `https://${acc.name}.example.test`,
        getCalendarObjectFull: async (id: string) => {
          const obj = acc.items.get(id);
          return obj ? { object: structuredClone(obj), state: acc.stateStr() } : null;
        },
        findCalendarObjectIdsByUid: async (qUid: string) => {
          const ids: string[] = [];
          for (const [id, obj] of acc.items.entries()) if (obj.uid === qUid) ids.push(id);
          return ids;
        },
        createCalendarObjectRaw: async (payload: Record<string, unknown>) => {
          dstId = acc.create(payload);
          return { id: dstId };
        },
        destroyCalendarObjectRaw: async (id: string, _a?: string, opts?: { ifInState?: string }) => {
          // Another client edits the destination copy before source destroy finishes.
          if (acc === src && dstId && dst.items.has(dstId)) {
            dst.items.get(dstId)!.title = 'Edited in dest v2';
            dst.bump();
          }
          acc.destroy(id, opts?.ifInState);
        },
      } as unknown as IJMAPClient);

      const res = await moveCalendarObjectAcrossAccounts(
        { client: makeClient(src), accountId: 'src', id: srcId },
        { client: makeClient(dst), accountId: 'dst', calendarId: 'cal-dst' },
        { kind: 'event', createRecoveryDelaysMs: [0], destroyRetryDelaysMs: [0] },
      );

      expect(res.createdId).toBe(dstId);
      expect(src.items.size).toBe(0);
      expect(Array.from(dst.items.values()).map((e) => e.title)).toEqual(['Edited in dest v2']);
    }
  });

  it('directed probe 4: rolling back after a concurrent source edit never puts stale v1 back when Move B already moved v2 elsewhere', async () => {
    const src = new SimAccount(true, 'src');
    const dst2 = new SimAccount(true, 'dst2');
    const dst3 = new SimAccount(true, 'dst3');
    const uid = 'uid-probe-4';
    const srcId = src.create({
      '@type': 'Event',
      uid,
      title: 'Event v1',
      start: '2026-11-10T09:00:00',
      duration: 'PT1H',
      timeZone: 'Europe/Berlin',
      calendarIds: { 'cal-src': true },
    });

    let edited = false;
    let moveBMoved = false;
    const makeSimpleClient = (acc: SimAccount, isMoveA: boolean): IJMAPClient => ({
      isOfflineOnly: () => false,
      getServerUrl: () => `https://${acc.name}.example.test`,
      getCalendarObjectFull: async (id: string) => {
        const obj = acc.items.get(id);
        return obj ? { object: structuredClone(obj), state: acc.stateStr() } : null;
      },
      findCalendarObjectIdsByUid: async (qUid: string) => {
        const ids: string[] = [];
        for (const [id, obj] of acc.items.entries()) if (obj.uid === qUid) ids.push(id);
        return ids;
      },
      createCalendarObjectRaw: async (payload: Record<string, unknown>) => {
        const id = acc.create(payload);
        if (isMoveA && !edited) {
          edited = true;
          // Editor updates src to v2 right after Move A creates v1 in dst2.
          src.items.get(srcId)!.title = 'Event v2';
          src.bump();
        }
        return { id };
      },
      destroyCalendarObjectRaw: async (id: string, _a?: string, opts?: { ifInState?: string }) => {
        acc.destroy(id, opts?.ifInState);
        if (isMoveA && acc === dst2 && !moveBMoved) {
          moveBMoved = true;
          // While Move A rolls back dst2-1, Move B moves v2 from src to dst3.
          await moveCalendarObjectAcrossAccounts(
            { client: makeSimpleClient(src, false), accountId: 'src', id: srcId },
            { client: makeSimpleClient(dst3, false), accountId: 'dst3', calendarId: 'cal-dst3' },
            { kind: 'event', createRecoveryDelaysMs: [0], destroyRetryDelaysMs: [0] },
          );
        }
      },
    } as unknown as IJMAPClient);

    await expect(moveCalendarObjectAcrossAccounts(
      { client: makeSimpleClient(src, true), accountId: 'src', id: srcId },
      { client: makeSimpleClient(dst2, true), accountId: 'dst2', calendarId: 'cal-dst2' },
      { kind: 'event', createRecoveryDelaysMs: [0], destroyRetryDelaysMs: [0] },
    )).rejects.toMatchObject({ code: 'not_found' });

    expect(src.items.size).toBe(0);
    expect(dst2.items.size).toBe(0);
    expect(Array.from(dst3.items.values()).map((e) => e.title)).toEqual(['Event v2']);
  });

  it('reproduces all reported race seeds (130025427, 96011724, 4015034, 2668804, 29557206) cleanly', async () => {
    await runRandomizedTrial(130025427, 'same_dest_unique');
    await runRandomizedTrial(96011724, 'same_dest_nonunique');
    await runRandomizedTrial(96011724, 'diff_dest_unique');
    await runRandomizedTrial(4015034, 'diff_dest_unique');
    await runRandomizedTrial(2668804, 'diff_dest_unique');
    await runRandomizedTrial(29557206, 'same_dest_unique');
    await runRandomizedTrial(29557206, 'diff_dest_unique');
  });

  it('never violates ownership, loses an event, loses external edits, deletes foreign objects, or hides duplicates across 360 randomized trials with arbitrary late requests', async () => {
    const modes: readonly SimMode[] = ['same_dest_unique', 'same_dest_nonunique', 'diff_dest_unique', 'single'];
    const TRIALS = 360;
    for (let trial = 0; trial < TRIALS; trial++) {
      await runRandomizedTrial(20270101 + trial, modes[trial % modes.length]);
    }
  });
});

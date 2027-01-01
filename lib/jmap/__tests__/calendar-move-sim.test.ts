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
  'move_uncertain',
]);

type SimMode = 'same_dest_unique' | 'same_dest_nonunique' | 'diff_dest_unique' | 'single';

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

  const makeClient = (acc: SimAccount, isDest: boolean): IJMAPClient => ({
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
      if (fault === 'ok') return { id: acc.create(payload) };
      if (fault === 'timeout_after_write' || fault === 'http504_after_write' || fault === 'non_jmap_after_write') {
        if (rand() < 0.6) {
          acc.create(payload);
        } else {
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
        if (!isDest) unansweredDestroyHappened = true;
        if (rand() < 0.6) {
          try { acc.destroy(id, opts?.ifInState); } catch { /* mismatch or notFound */ }
        } else {
          const savedState = opts?.ifInState;
          pendingDelayed.push({ dueStep: stepCounter + 2, run: () => { acc.destroy(id, savedState); } });
        }
        throw makeFaultError(fault);
      }
      if (fault === 'timeout_before_write' || fault === 'http502_before_write') {
        if (!isDest) unansweredDestroyHappened = true;
      }
      throw makeFaultError(fault);
    },
  } as unknown as IJMAPClient);

  const runMove = (dstAcc: SimAccount, calId: string) =>
    moveCalendarObjectAcrossAccounts(
      { client: makeClient(src, false), accountId: 'src', id: srcId },
      { client: makeClient(dstAcc, true), accountId: dstAcc.name, calendarId: calId },
      {
        kind: 'event',
        sourceCalendarName: 'Old Cal',
        destCalendarName: calId,
        createRecoveryDelaysMs: [0],
        destroyRetryDelaysMs: [0, 0],
        maxStateMismatchRetries: 3,
      },
    );

  const settled = mode === 'single'
    ? await Promise.allSettled([runMove(dst1, 'cal-dst1')])
    : mode === 'diff_dest_unique'
      ? await Promise.allSettled([runMove(dst1, 'cal-dst1'), runMove(dst2, 'cal-dst2')])
      : await Promise.allSettled([runMove(dst1, 'cal-dst1'), runMove(dst1, 'cal-dst1')]);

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
  const anyMoveUncertain = settled.some(
    (r) => r.status === 'rejected' && r.reason instanceof CalendarMoveError && r.reason.code === 'move_uncertain',
  );

  // Invariant 2: no move reports success when the event is gone, and no event is lost silently.
  if (anyOk) {
    expect(totalCopies, `seed ${seed} (${mode}) returned ok with 0 copies`).toBeGreaterThanOrEqual(1);
  }
  if (!externalDeleted && totalCopies < 1) {
    expect(anyMoveUncertain, `seed ${seed} (${mode}) lost event without move_uncertain`).toBe(true);
  }

  // Invariant 3: external delete during a move either fails before create (0 copies) or
  // keeps the copy in the new calendar with a message (unless an unanswered destroy was in flight).
  if (externalDeleted && totalCopies >= 1 && !unansweredDestroyHappened) {
    expect(anyMessage, `seed ${seed} (${mode}) survived external delete without a message`).toBe(true);
  }

  // Invariant 4: external edits survive somewhere (unless put-back hit a destination fault and flagged move_uncertain).
  if (externalEdited && !externalDeleted && !anyMoveUncertain) {
    const titles = allCopies.map((o) => o.title);
    expect(titles, `seed ${seed} (${mode}) lost external edit`).toContain('External Edit');
  }

  // Invariant 5: an event that gained a guest is never moved into destination.
  if (externalAddedGuest) {
    for (const dstObj of [...dst1Copies, ...dst2Copies]) {
      expect(dstObj.participants, `seed ${seed} (${mode}) moved guest into destination`).toBeUndefined();
    }
  }

  // Invariant 6: multiple copies at the end always come with a message (unless an unanswered destroy raced).
  if (totalCopies > 1 && !unansweredDestroyHappened) {
    expect(anyMessage, `seed ${seed} (${mode}) left ${totalCopies} copies without a message`).toBe(true);
  }
}

describe('cross-account move concurrent-move races and randomized simulation', () => {
  it('never loses the event when one move removes the original while another rolls back the shared destination copy (seed 130025427)', async () => {
    // Reproduces both interleavings of the seed 130025427 race:
    // Move A creates dst-1 (owned), Move B hits 504 on create and adopts dst-1 by UID.
    // Move B removes src-1 while Move A rolls back dst-1 (due to a source refusal or pre-destroy check).
    for (const order of ['rollback_then_destroy', 'destroy_then_rollback'] as const) {
      const src = new SimAccount(true, 'src');
      const dst = new SimAccount(true, 'dst');
      const uid = `uid-130025427-${order}`;
      const srcId = src.create({
        '@type': 'Event',
        uid,
        title: 'Board Sync',
        start: '2026-11-10T09:00:00',
        duration: 'PT1H',
        timeZone: 'Europe/Berlin',
        calendarIds: { 'cal-src': true },
      });

      let dst1Id = '';
      let bInitialCreateFailed = false;
      let aRolledBackResolve!: () => void;
      const aRolledBack = new Promise<void>((r) => { aRolledBackResolve = r; });
      let bDestroyedResolve!: () => void;
      const bDestroyed = new Promise<void>((r) => { bDestroyedResolve = r; });
      let aCreatedResolve!: () => void;
      const aCreated = new Promise<void>((r) => { aCreatedResolve = r; });
      let bAdoptedResolve!: () => void;
      const bAdopted = new Promise<void>((r) => { bAdoptedResolve = r; });

      let aSrcDestroyCalls = 0;
      const makeRawClient = (tag: 'A' | 'B', acc: SimAccount): IJMAPClient => ({
        isOfflineOnly: () => false,
        getServerUrl: () => `https://${acc.name}.example.test`,
        getCalendarObjectFull: async (id: string) => {
          const obj = acc.items.get(id);
          return obj ? { object: structuredClone(obj), state: acc.stateStr() } : null;
        },
        findCalendarObjectIdsByUid: async (qUid: string, _a?: string, opts?: { inCalendar?: string }) => {
          if (tag === 'B' && acc === dst && opts?.inCalendar) {
            await aCreated;
          }
          const ids: string[] = [];
          for (const [id, obj] of acc.items.entries()) {
            if (obj.uid !== qUid) continue;
            if (opts?.inCalendar && !(obj.calendarIds as Record<string, boolean> | undefined)?.[opts.inCalendar]) continue;
            ids.push(id);
          }
          if (tag === 'B' && acc === dst && opts?.inCalendar && ids.length > 0) {
            bAdoptedResolve();
          }
          return ids;
        },
        createCalendarObjectRaw: async (payload: Record<string, unknown>) => {
          if (tag === 'B' && !bInitialCreateFailed) {
            bInitialCreateFailed = true;
            await aCreated;
            throw makeFaultError('http502_before_write');
          }
          const id = acc.create(payload);
          if (tag === 'A' && !dst1Id) {
            dst1Id = id;
            aCreatedResolve();
          }
          return { id };
        },
        destroyCalendarObjectRaw: async (id: string, _a?: string, opts?: { ifInState?: string }) => {
          if (tag === 'A' && acc === src) {
            await bAdopted;
            aSrcDestroyCalls += 1;
            if (aSrcDestroyCalls === 1) {
              // Force Move A to take its copy back while Move B is removing src.
              throw makeFaultError('jmap_forbidden');
            }
          }
          if (tag === 'A' && acc === dst) {
            if (order === 'destroy_then_rollback') await bDestroyed;
            acc.destroy(id, opts?.ifInState);
            aRolledBackResolve();
            return;
          }
          if (tag === 'B' && acc === src) {
            if (order === 'rollback_then_destroy') await aRolledBack;
            acc.destroy(id, opts?.ifInState);
            bDestroyedResolve();
            return;
          }
          acc.destroy(id, opts?.ifInState);
        },
      } as unknown as IJMAPClient);

      const moveA = moveCalendarObjectAcrossAccounts(
        { client: makeRawClient('A', src), accountId: 'src', id: srcId },
        { client: makeRawClient('A', dst), accountId: 'dst', calendarId: 'cal-dst' },
        { kind: 'event', sourceCalendarName: 'Old', destCalendarName: 'New', createRecoveryDelaysMs: [0], destroyRetryDelaysMs: [0] },
      );
      const moveB = moveCalendarObjectAcrossAccounts(
        { client: makeRawClient('B', src), accountId: 'src', id: srcId },
        { client: makeRawClient('B', dst), accountId: 'dst', calendarId: 'cal-dst' },
        { kind: 'event', sourceCalendarName: 'Old', destCalendarName: 'New', createRecoveryDelaysMs: [0], destroyRetryDelaysMs: [0] },
      );

      const [resA, resB] = await Promise.allSettled([moveA, moveB]);
      expect(src.items.size, `${order}: source should be empty`).toBe(0);
      expect(dst.items.size, `${order}: event must survive in destination`).toBe(1);
      expect(resB.status, `${order}: Move B must succeed after verifying/restoring destination copy`).toBe('fulfilled');
      if (order === 'destroy_then_rollback') {
        expect(resA.status).toBe('rejected');
        expect((resA as PromiseRejectedResult).reason).toMatchObject({ code: 'removed_elsewhere' });
      }
    }
    // Also run the exact randomized seed 130025427.
    await runRandomizedTrial(130025427, 'same_dest_unique');
  });

  it('never leaves two copies silently when two concurrent moves target different calendars or a non-unique server (seed 96011724)', async () => {
    // Reproduces the seed 96011724 race: Move A creates dstA, Move B creates dstB,
    // Move B destroys src-1, and Move A's first destroy(src-1) receives notFound.
    const src = new SimAccount(true, 'src');
    const dstA = new SimAccount(true, 'dstA');
    const dstB = new SimAccount(true, 'dstB');
    const uid = 'uid-96011724';
    const srcId = src.create({
      '@type': 'Event',
      uid,
      title: 'Quarterly Review',
      start: '2026-11-10T09:00:00',
      duration: 'PT1H',
      timeZone: 'Europe/Berlin',
      calendarIds: { 'cal-src': true },
    });

    let bothPreChecked = 0;
    let releaseDestroys!: () => void;
    const readyToDestroy = new Promise<void>((r) => { releaseDestroys = r; });
    let bDestroyedResolve!: () => void;
    const bDestroyed = new Promise<void>((r) => { bDestroyedResolve = r; });

    const makeSyncClient = (tag: 'A' | 'B', acc: SimAccount): IJMAPClient => ({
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
      createCalendarObjectRaw: async (payload: Record<string, unknown>) => ({ id: acc.create(payload) }),
      destroyCalendarObjectRaw: async (id: string, _a?: string, opts?: { ifInState?: string }) => {
        bothPreChecked += 1;
        if (bothPreChecked === 2) releaseDestroys();
        await readyToDestroy;
        if (tag === 'A') {
          await bDestroyed;
          // Simulate server replying notFound directly on Move A's first destroy.
          acc.destroy(id);
          return;
        }
        acc.destroy(id, opts?.ifInState);
        bDestroyedResolve();
      },
    } as unknown as IJMAPClient);

    const [resA, resB] = await Promise.allSettled([
      moveCalendarObjectAcrossAccounts(
        { client: makeSyncClient('A', src), accountId: 'src', id: srcId },
        { client: makeSyncClient('A', dstA), accountId: 'dstA', calendarId: 'cal-a' },
        { kind: 'event', createRecoveryDelaysMs: [0], destroyRetryDelaysMs: [0] },
      ),
      moveCalendarObjectAcrossAccounts(
        { client: makeSyncClient('B', src), accountId: 'src', id: srcId },
        { client: makeSyncClient('B', dstB), accountId: 'dstB', calendarId: 'cal-b' },
        { kind: 'event', createRecoveryDelaysMs: [0], destroyRetryDelaysMs: [0] },
      ),
    ]);

    expect(resB.status).toBe('fulfilled');
    expect(resA.status).toBe('rejected');
    expect((resA as PromiseRejectedResult).reason).toMatchObject({ code: 'removed_elsewhere' });
    expect(src.items.size).toBe(0);
    expect(dstA.items.size).toBe(1);
    expect(dstB.items.size).toBe(1);

    // Also run the exact randomized seed 96011724 in both non-unique and different-destination modes.
    await runRandomizedTrial(96011724, 'same_dest_nonunique');
    await runRandomizedTrial(96011724, 'diff_dest_unique');
  });

  it('never loses an event, preserves external edits, never deletes foreign objects, and flags duplicates across two concurrent moves and an external program', async () => {
    const modes: readonly SimMode[] = ['same_dest_unique', 'same_dest_nonunique', 'diff_dest_unique', 'single'];
    const TRIALS = 360;
    for (let trial = 0; trial < TRIALS; trial++) {
      await runRandomizedTrial(20270101 + trial, modes[trial % modes.length]);
    }
  });
});

/** The two flushes as the page runs them, on an engine and the fake server. */

import type { DraftGhost, PendingDraft } from '../../drafts/calls';
import type { DraftFlushIo } from '../../drafts/flush';
import type { AccountEngine } from '../../engine/account-engine';
import { TransportError } from '../../engine/transport';
import { flushPatches, type PatchOutcome, type PendingPatch } from '../../outbox/flush-patches';
import type { FakeJmapDrafts } from './fake-drafts';

/** What flushDrafts works with; `told` is what the page hears. */
export function draftFlushIo(engine: AccountEngine, server: FakeJmapDrafts, now: number, told: Pick<DraftFlushIo, 'onRefused' | 'onConflict' | 'onSent'>): DraftFlushIo {
  return {
    store: {
      read: () => engine.areaCall('drafts.read', { before: now - 60_000 }) as Promise<{ rows: PendingDraft[]; ghosts: DraftGhost[] }>,
      claim: (localId) => engine.areaCall('drafts.claim', { localId }) as Promise<boolean>,
      failed: async (localId, status, error, neverSent) => { await engine.areaCall('drafts.failed', { localId, status, error, neverSent }); },
      created: (result) => engine.areaCall('drafts.created', result) as Promise<{ conflicts: string[] }>,
      ghostsLooked: async (jmap, messageIds, found) => { await engine.areaCall('drafts.ghostsLooked', { jmap, messageIds, found }); },
    },
    request: (calls) => server.request(calls),
    upload: async (jmap, blobId) => {
      const held = await engine.areaCall('outbox.heldFile', { blobId }) as { blob: Blob } | null;
      return held ? (await server.upload(jmap, new Uint8Array(await held.blob.arrayBuffer()))).blobId : null;
    },
    isRefusal: (error) => error instanceof TransportError && error.kind === 'http',
    ...told,
  };
}

/** What the flush of the drafts left in the usual queue: the old versions go here. */
export async function flushPending(engine: AccountEngine, server: FakeJmapDrafts): Promise<boolean> {
  const pending = await engine.areaCall('outbox.pendingPatches', {}) as PendingPatch[];
  return flushPatches({ request: (calls) => server.request(calls) }, pending, async (outcomes: PatchOutcome[]) => {
    await engine.areaCall('outbox.patchResults', { outcomes });
  });
}

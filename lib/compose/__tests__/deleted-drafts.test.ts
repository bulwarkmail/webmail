import { afterEach, describe, expect, it, vi } from 'vitest';
import { draftWasDeleted, onDraftsDeleted, type DeletedDrafts } from '../deleted-drafts';
import { discardSavedDraft } from '../discard-saved-draft';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
  vi.restoreAllMocks();
});

function heard(): DeletedDrafts[] {
  const events: DeletedDrafts[] = [];
  stop = onDraftsDeleted((event) => events.push(event));
  return events;
}

describe('draftWasDeleted', () => {
  const draft = { draftId: 'd1', draftAccountId: 'acc', draftLocalAccountId: 'login-a' };

  it('matches the draft by id, in its account and login', () => {
    expect(draftWasDeleted({ ids: ['d0', 'd1'], accountId: 'acc', localAccountId: 'login-a' }, draft)).toBe(true);
    expect(draftWasDeleted({ ids: ['d2'] }, draft)).toBe(false);
  });

  it('takes a side the delete or the draft does not name as the same', () => {
    expect(draftWasDeleted({ ids: ['d1'] }, draft)).toBe(true);
    expect(draftWasDeleted({ ids: ['d1'], accountId: 'acc', localAccountId: 'login-a' }, { draftId: 'd1' })).toBe(true);
  });

  it('leaves the same id in another account or login alone', () => {
    expect(draftWasDeleted({ ids: ['d1'], accountId: 'shared' }, draft)).toBe(false);
    expect(draftWasDeleted({ ids: ['d1'], localAccountId: 'login-b' }, draft)).toBe(false);
  });

  it('never matches a draft without an id', () => {
    expect(draftWasDeleted({ ids: ['d1'] }, { draftId: null })).toBe(false);
  });
});

describe('discardSavedDraft', () => {
  it('says the draft is gone once the server deleted it', async () => {
    const events = heard();
    const client = { deleteEmail: vi.fn().mockResolvedValue(undefined) } as unknown as IJMAPClient;
    await discardSavedDraft('d1', { accountId: 'acc' }, client, () => {});
    expect(events).toEqual([{ ids: ['d1'], accountId: 'acc', localAccountId: undefined }]);
  });

  it('says nothing when the delete failed: the draft is still there', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const events = heard();
    const client = { deleteEmail: vi.fn().mockRejectedValue(new Error('offline')) } as unknown as IJMAPClient;
    await discardSavedDraft('d1', undefined, client, () => {});
    expect(events).toEqual([]);
  });
});

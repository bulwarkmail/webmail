import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DraftVersion } from '@/lib/draft-version';
import { useAuthStore } from '@/stores/auth-store';
import type { ComposePopoutPayload } from '../compose-payload';
import { forgetAllDiscarded, keepDiscarded, reopenDiscarded, trashDiscardedDraft } from '../discarded-undo';

const { handOver } = vi.hoisted(() => ({ handOver: vi.fn(async () => true) }));
vi.mock('../open', () => ({ openComposerWindow: () => ({ handOver }) }));

const makeClient = () => ({
  getAccountId: () => 'e',
  getAllMailboxes: vi.fn(async () => [{ id: 'trash-box', role: 'trash' }, { id: 'drafts-box', role: 'drafts' }]),
  isDraftVersion: vi.fn(async () => true),
  moveEmail: vi.fn(async () => {}),
  removeDraftVersion: vi.fn(async () => true),
});
const calls = (client: ReturnType<typeof makeClient>) => [client.getAllMailboxes, client.isDraftVersion, client.moveEmail, client.removeDraftVersion].flatMap((method) => method.mock.calls);

let active: ReturnType<typeof makeClient>;
let saving: ReturnType<typeof makeClient>;
const DRAFT: DraftVersion = { localAccountId: 'login-b', accountId: 'e', id: 'draft-1', blobId: 'blob-1' };
const PAYLOAD = { mode: 'compose', initialData: { subject: 'Budget', draftId: 'draft-1' } } as unknown as ComposePopoutPayload;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  handOver.mockClear();
  active = makeClient();
  saving = makeClient();
  const clients: Record<string, unknown> = { 'login-a': active, 'login-b': saving };
  useAuthStore.setState({ client: active as never, activeAccountId: 'login-a', getClientForAccount: ((id: string) => clients[id]) as never });
});
afterEach(() => {
  forgetAllDiscarded();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// The login of the window may not be known: the draft says where it was saved.
describe('a discarded draft', () => {
  it('goes to Trash and comes back through the login it was saved in', async () => {
    expect(await trashDiscardedDraft(DRAFT)).toBe(true);
    const token = keepDiscarded(PAYLOAD, null, DRAFT);

    expect(await reopenDiscarded(token)).toBe(true);

    expect(saving.moveEmail.mock.calls).toEqual([['draft-1', 'trash-box', 'e'], ['draft-1', 'drafts-box', 'e']]);
    expect(calls(active)).toEqual([]);
    expect(handOver).toHaveBeenCalledWith(expect.objectContaining({ initialData: expect.objectContaining({ draftId: 'draft-1', draftLocalAccountId: 'login-b', draftVersion: DRAFT }) }));
  });

  it('comes back as a new one when that login is gone', async () => {
    const token = keepDiscarded(PAYLOAD, null, { ...DRAFT, localAccountId: 'login-c' });

    expect(await reopenDiscarded(token)).toBe(true);

    expect([...calls(active), ...calls(saving)]).toEqual([]);
    expect(handOver).toHaveBeenCalledWith(expect.objectContaining({ initialData: expect.objectContaining({ subject: 'Budget', draftId: null, draftVersion: undefined }) }));
  });
});

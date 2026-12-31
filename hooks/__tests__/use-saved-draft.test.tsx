import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComposerDraftData } from '@/components/email/email-composer';
import type { Identity } from '@/lib/jmap/types';

// Two logins with the same address. The draft lives in B; A is active and its identities
// are there first.
const multi = vi.hoisted(() => ({ value: { enabled: true, groups: [], allIdentities: [] as Identity[] } }));
vi.mock('@/hooks/use-pro-multi-account-identities', async (original) => ({
  ...(await original<typeof import('@/hooks/use-pro-multi-account-identities')>()),
  useProMultiAccountIdentities: () => multi.value,
}));

const { useSavedDraft } = await import('@/hooks/use-saved-draft');
const { useAuthStore } = await import('@/stores/auth-store');
const { clearAllHooks, emailHooks } = await import('@/lib/plugin-hooks');

const identity = (login: string, id: string, email = 'same@example.org') => ({ id: `${login}::${id}`, email, name: '' }) as Identity;
const draft = { id: 'd1', subject: 'Half', from: [{ email: 'same@example.org' }], keywords: { $draft: true }, mailboxIds: { drafts: true }, textBody: [], htmlBody: [], bodyValues: {} };
const client = { getEmail: vi.fn(async () => draft), getMailboxes: vi.fn(async () => [{ id: 'drafts', role: 'drafts' }]) };
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(10); });

function open() {
  const onReady = vi.fn<(data: ComposerDraftData) => void>();
  const view = renderHook(() => useSavedDraft({ draftId: 'd1', localAccountId: 'b' }, { onReady, onGone: vi.fn() }));
  return { onReady, view };
}

beforeEach(() => {
  vi.useFakeTimers();
  useAuthStore.setState({ getClientForAccount: (() => client) as never });
  multi.value = { ...multi.value, allIdentities: [identity('a', '1')] };
});
afterEach(() => { cleanup(); clearAllHooks(); vi.useRealTimers(); });

describe('a draft that comes back', () => {
  it('waits for the identities of its own account, not one of another with the same address', async () => {
    const { onReady, view } = open();
    await settle();
    expect(onReady).not.toHaveBeenCalled();
    multi.value = { ...multi.value, allIdentities: [identity('a', '1'), identity('b', '7')] };
    view.rerender();
    await settle();
    expect(onReady.mock.calls[0][0]).toMatchObject({ selectedIdentityId: 'b::7', draftLocalAccountId: 'b', composerLogin: 'b' });
  });

  it('stays with its account when those never come', async () => {
    const { onReady } = open();
    await settle();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(onReady.mock.calls[0][0]).toMatchObject({ selectedIdentityId: null, composerLogin: 'b', fromOverrideEmail: 'same@example.org' });
  });

  it('keeps the ids it was read with, whatever a plugin makes of them', async () => {
    client.getEmail.mockResolvedValueOnce({ ...draft, blobId: 'as-read' } as never);
    emailHooks.onBeforeEditDraft.register('test', ((read: object) => ({ ...read, id: 'd2', blobId: 'another', subject: 'Filled in' })) as never);
    const { onReady } = open();
    await settle();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(onReady.mock.calls[0][0]).toMatchObject({ subject: 'Filled in', draftId: 'd1', draftBlobId: 'as-read' });
  });
});

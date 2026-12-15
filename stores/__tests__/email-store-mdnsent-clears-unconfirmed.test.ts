import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '../email-store';
import { useAuthStore } from '../auth-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// markEmailKeyword's `clear`: keywords taken off in the write that sets one.
describe('setting a keyword and clearing others', () => {
  const client = {
    getAccountId: () => 'acc',
    setKeyword: vi.fn().mockResolvedValue(undefined),
    batchUpdateKeywords: vi.fn().mockResolvedValue(undefined),
  } as unknown as IJMAPClient & { setKeyword: ReturnType<typeof vi.fn>; batchUpdateKeywords: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ activeAccountId: 'login-a', client: client as never } as never);
    useEmailStore.setState({ emails: [], selectedEmail: null, isUnifiedView: false, viewingAccountId: null } as never);
  });

  it('goes out as one write', async () => {
    await useEmailStore.getState().markEmailKeyword(client, 'm1', '$mdnsent', undefined, ['$bulwark-mdn-unconfirmed']);
    expect(client.setKeyword).not.toHaveBeenCalled();
    expect(client.batchUpdateKeywords).toHaveBeenCalledTimes(1);
    expect(client.batchUpdateKeywords).toHaveBeenCalledWith(
      ['m1'], { 'keywords/$mdnsent': true, 'keywords/$bulwark-mdn-unconfirmed': null }, undefined,
    );
  });

  it('is a plain single keyword write without anything to clear', async () => {
    await useEmailStore.getState().markEmailKeyword(client, 'm1', '$mdnsent');
    expect(client.setKeyword).toHaveBeenCalledWith('m1', '$mdnsent', undefined);
    expect(client.batchUpdateKeywords).not.toHaveBeenCalled();
  });
});

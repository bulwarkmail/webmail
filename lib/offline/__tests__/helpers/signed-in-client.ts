import { vi } from 'vitest';
import { JMAP_ACCOUNT, type FakeJmap } from '@/lib/store/__tests__/helpers/fake-jmap';

/** Alice's client as far as the outbox needs it: sends are mocks, other requests go to `server`. */
export function signedInClient<T extends Record<string, unknown>>(server: FakeJmap, overrides: T = {} as T) {
  return {
    getServerUrl: () => 'https://mail.example.org',
    getUsername: () => 'alice@example.org',
    getAccountId: () => JMAP_ACCOUNT,
    isOfflineOnly: () => false,
    getClientKind: () => 'server' as const, getSessionSnapshot: () => null,
    getAuthHeader: () => 'Basic x',
    keywordSortInverted: () => null,
    sendEmail: vi.fn(async () => ({ scheduled: false, emailId: 'sent-1', emailSubmissionId: 'sub-1' })),
    uploadBlob: vi.fn(async (file: File) => ({ blobId: `server-${file.name}`, size: file.size, type: file.type })),
    requestNetworkOnly: vi.fn((calls: never) => server.request(calls)),
    getMaxObjectsInGet: () => 500,
    getMaxObjectsInSet: () => 500,
    resolveSendAccountId: vi.fn(async () => JMAP_ACCOUNT),
    submissionAccountFor: () => JMAP_ACCOUNT,
    pruneEmailSubmissions: vi.fn(async () => {}),
    ...overrides,
  };
}

/** The same with what offline mode asks to keep the session: accounts and folders. */
export const clientWithAccounts = (server: FakeJmap) => signedInClient(server, {
  getSharedAccounts: () => [],
  getAccountInfo: () => null,
  getPrincipalTypes: async () => ({}),
  getMailboxes: vi.fn(async () => [{ id: 'sent', role: 'sent' }, { id: 'drafts', role: 'drafts' }]),
});

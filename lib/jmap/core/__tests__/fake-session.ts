/** A session on a server of one account, and the server's refusal of one request too many. */

export const SERVER = 'https://jmap.example.test';

export const LIMIT = JSON.stringify({ type: 'urn:ietf:params:jmap:error:limit', limit: 'maxConcurrentRequests', status: 400 });

export function sessionWith(core: Record<string, unknown>) {
  return {
    apiUrl: `${SERVER}/api`,
    downloadUrl: `${SERVER}/download/{accountId}/{blobId}/{name}?type={type}`,
    uploadUrl: `${SERVER}/upload/{accountId}`,
    eventSourceUrl: `${SERVER}/events`,
    username: 'me@example.test',
    state: 's1',
    accounts: { a1: { name: 'me', isPersonal: true, isReadOnly: false, accountCapabilities: { 'urn:ietf:params:jmap:mail': {} } } },
    primaryAccounts: { 'urn:ietf:params:jmap:mail': 'a1' },
    capabilities: { 'urn:ietf:params:jmap:core': { maxCallsInRequest: 16, maxObjectsInGet: 500, maxObjectsInSet: 500, maxSizeUpload: 1, ...core } },
  };
}

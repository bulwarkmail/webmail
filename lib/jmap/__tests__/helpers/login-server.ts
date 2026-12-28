/** What a server with one account, alice's, answers. */

export const SERVER = 'https://mail.example.test';

export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export const problem = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/problem+json' } });

export const session = () => json({
  apiUrl: `${SERVER}/jmap`, downloadUrl: `${SERVER}/d/{accountId}/{blobId}/{name}`, uploadUrl: `${SERVER}/u/{accountId}`, eventSourceUrl: '', username: 'alice',
  capabilities: { 'urn:ietf:params:jmap:core': {} }, accounts: { a: { name: 'alice', isPersonal: true, accountCapabilities: {} } }, primaryAccounts: { 'urn:ietf:params:jmap:mail': 'a' },
});

export const echo = () => json({ methodResponses: [['Core/echo', { ping: 'pong' }, '0']], sessionState: 's' });

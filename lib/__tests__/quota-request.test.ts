import { describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../jmap/client';

type Call = [string, Record<string, unknown>, string];

// Stalwart 1.2.3 answers Quota/get as RFC 9425 asks: only the quota types
// whose capability the request names in `using`, and no quota left without
// one. The account's 10 GiB mail quota, as the server holds it (#1999):
const MAIL_QUOTA = { id: 'q', resourceType: 'octets', scope: 'account', used: 1024, hardLimit: 10 * 2 ** 30, types: ['Email'] };

function serverClient() {
  const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
  Object.assign(client, { accountId: 'me' });
  vi.spyOn(client, 'supportsQuota').mockReturnValue(true);
  vi.spyOn(client as unknown as { request: (c: Call[], using: string[]) => Promise<unknown> }, 'request')
    .mockImplementation(async (calls: Call[], using: string[]) => ({
      methodResponses: calls.map(([method, , id]) => [method, {
        list: using.includes('urn:ietf:params:jmap:mail') ? [MAIL_QUOTA] : [],
      }, id]),
    }));
  return client;
}

describe('getQuota', () => {
  it('asks for the mail quota with the mail capability, so the storage ring shows', async () => {
    expect(await serverClient().getQuota()).toEqual({ used: 1024, total: 10 * 2 ** 30 });
  });
});

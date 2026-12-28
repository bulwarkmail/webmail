import { JMAPClient } from '@/lib/jmap/client';

/** A client of user@example.com, signed in to `account-1` without a request. */
export function createClient(): JMAPClient {
  const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
  Object.assign(client, { apiUrl: 'https://jmap.example.com/api', accountId: 'account-1' });
  return client;
}

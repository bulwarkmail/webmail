import { expect, it } from 'vitest';
import { DemoJMAPClient } from '../demo-client';

it('says which folder a message is in, and what that folder is for', async () => {
  const client = new DemoJMAPClient();
  const trash = (await client.getMailboxes()).find((folder) => folder.role === 'trash')!;
  const [message] = (await client.getEmails(trash.id)).emails;
  expect(await client.getEmailPlaces([message.id], [trash.id])).toEqual([{ [trash.id]: 'trash' }]);
  await client.deleteEmail(message.id);
  expect(await client.getEmailPlaces([message.id], [trash.id])).toEqual([null]);
});

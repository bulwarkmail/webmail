import { describe, expect, it } from 'vitest';
import { FakeCaches, loadWorker } from './sw-harness';

// The server pushes new mail only, so a message read in the app kept its
// notification on screen. The worker sees the page's Email/set and closes the
// account's notification once one of its messages gets $seen.

function onScreen() {
  const closed: string[] = [];
  const notification = (tag: string, data: Record<string, unknown>) => ({ tag, data, close: () => closed.push(tag) });
  const notifications = [
    notification('bulwark-mail:a', { kind: 'email', accountId: 'a', emailId: 'm1', ids: ['m1'] }),
    notification('bulwark-mail:b', { kind: 'mail-list', accountId: 'b', ids: ['m1', 'm2'] }),
    notification('calendar-reminder:x', { accountId: 'a', ids: ['m1'] }),
  ];
  return { closed, notifications };
}

async function post(body: unknown, contentType = 'application/json') {
  const { closed, notifications } = onScreen();
  const worker = loadWorker({ buildId: 'b', caches: new FakeCaches(), clients: [], notifications });
  const request = new Request('https://mail.example.com/jmap/', {
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body: JSON.stringify(body),
  });
  await worker.dispatch('fetch', { request, respondWith: () => {} });
  return closed;
}

const markRead = (accountId: string, id: string, patch: Record<string, unknown>) => ({
  using: ['urn:ietf:params:jmap:mail'],
  methodCalls: [['Email/set', { accountId, update: { [id]: patch } }, '0']],
});

describe('a message marked read in the app', () => {
  it('closes the notification of that message', async () => {
    expect(await post(markRead('a', 'm1', { 'keywords/$seen': true }))).toEqual(['bulwark-mail:a']);
  });

  it('closes a group notification naming that message', async () => {
    expect(await post(markRead('b', 'm2', { keywords: { $seen: true } }))).toEqual(['bulwark-mail:b']);
  });

  it('leaves the notifications of other accounts', async () => {
    expect(await post(markRead('c', 'm1', { 'keywords/$seen': true }))).toEqual([]);
  });

  it('leaves them when the message is marked unread', async () => {
    expect(await post(markRead('a', 'm1', { 'keywords/$seen': null }))).toEqual([]);
  });

  it('leaves the body of an upload unread', async () => {
    expect(await post(markRead('a', 'm1', { 'keywords/$seen': true }), 'application/octet-stream')).toEqual([]);
  });
});

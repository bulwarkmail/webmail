import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clients, put, servers, signInBoth, where, type Login } from '@/lib/__tests__/helpers/two-logins';
import { CancelledCopyError } from '@/lib/outgoing/undo';
import { SendCancelledCleanupError } from '@/lib/send-failure-message';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';

// `me` is the active login, and `them` signed in beside it. Ids repeat, but what is Drafts and Sent
// in one login are other folders in the other.

const initialAuth = useAuthStore.getState();
const store = () => useEmailStore.getState();
const undo = (login: Login) => store().cancelUndoSend(clients[login], {
  submissionId: 's', emailId: 'z', sendAt: new Date(Date.now() + 10_000).toISOString(), identityId: 'i', isSmime: false, localAccountId: login,
});

beforeEach(async () => {
  signInBoth();
  Object.assign(servers.me.roles.own, { drafts: 'drafts', sent: 'sent' });
  Object.assign(servers.them.roles.own, { work: 'drafts', junk: 'sent', sent: null });
  put('z', ['sent']); put('z', ['junk'], { login: 'them' });
  for (const login of ['me', 'them'] as const) {
    vi.spyOn(clients[login], 'cancelEmailSubmission').mockResolvedValue(undefined);
    vi.spyOn(clients[login], 'pruneEmailSubmissions').mockResolvedValue(0);
    vi.spyOn(clients[login], 'getScheduledEmails').mockResolvedValue({ emails: [], total: 0, hasMore: false, nextPosition: 0, totalByAccount: {} });
  }
  useEmailStore.setState({ ...useEmailStore.getInitialState(), mailboxes: await clients.me.getAllMailboxes(), selectedMailbox: 'inbox' }, true);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); useAuthStore.setState(initialAuth, true); });

it.each([['me', 'drafts', 'sent'], ['them', 'work', 'junk']] as const)('puts a message %s sent back into the Drafts of that login', async (login, drafts, sent) => {
  const restore = vi.spyOn(clients[login], 'restoreEmailToDraft');
  await undo(login);
  expect(restore).toHaveBeenCalledWith('z', drafts, sent);
  expect(where('z', login)).toEqual([drafts]);
});

it.each([['me', 'sent'], ['them', 'junk']] as const)('knows the Sent of %s when the message can\'t go back', async (login, sent) => {
  vi.spyOn(clients[login], 'restoreEmailToDraft').mockRejectedValue(new Error('refused'));
  const failure = await undo(login).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(SendCancelledCleanupError);
  expect(failure).not.toBeInstanceOf(CancelledCopyError);
  expect(where('z', login)).toEqual([sent]);
});

it.each([['', false], [', also when the message can\'t go back', true]])('leaves the scheduled mail of the active login on screen%s', async (_also, refused) => {
  const scheduled = (login: Login, total: number) => vi.spyOn(clients[login], 'getScheduledEmails').mockResolvedValue({
    emails: Array.from({ length: total }, (_, n) => ({
      id: `s${n}`, threadId: `t${n}`, subject: login, emailSubmissionId: `sub${n}`, keywords: {}, mailboxIds: {}, scheduledSendAt: '2099-01-05T10:00:00Z',
    })) as never, total, hasMore: false, nextPosition: total, totalByAccount: { own: total },
  });
  scheduled('me', 1); scheduled('them', 3);
  if (refused) vi.spyOn(clients.them, 'restoreEmailToDraft').mockRejectedValue(new Error('refused'));
  store().setScheduledView(true);
  await store().fetchScheduledEmails(clients.me);
  await undo('them').catch(() => {});
  expect([store().scheduledTotal, store().scheduledTotalByAccount, store().scheduledEmails.map(({ subject }) => subject)]).toEqual([1, { own: 1 }, ['me']]);
});

it('a send another login may still take back hides no scheduled mail with its id', async () => {
  vi.spyOn(clients.me, 'getScheduledEmails').mockResolvedValue({
    emails: ['s', 'held'].map((id) => ({ id, threadId: id, emailSubmissionId: id, keywords: {}, mailboxIds: {}, scheduledSendAt: '2099-01-05T10:00:00Z' })) as never,
    total: 2, hasMore: false, nextPosition: 2, totalByAccount: { own: 2 },
  });
  store().noteUndoHold(clients.them, 's', new Date(Date.now() + 60_000).toISOString());
  store().noteUndoHold(clients.me, 'held', new Date(Date.now() + 60_000).toISOString());
  await store().fetchScheduledEmails(clients.me);
  expect([store().scheduledTotal, store().scheduledEmails.map(({ id }) => id)]).toEqual([1, ['s']]);
});

it('a send of the login whose folder is open leaves the scheduled mail of the active one as it is', async () => {
  const none = { hasMore: false, nextPosition: 0, totalByAccount: {} };
  vi.spyOn(clients.me, 'getScheduledEmails').mockResolvedValue({ ...none, emails: [], total: 1 });
  const theirs = vi.spyOn(clients.them, 'getScheduledEmails').mockResolvedValue({ ...none, emails: [], total: 3 });
  await store().refreshScheduledMetadata(clients.me);
  store().selectAccountMailbox('them', 'work');
  store().noteUndoHold(clients.them, 's', new Date(Date.now() + 60_000).toISOString());
  await store().fetchScheduledEmails(clients.them);
  await store().refreshScheduledMetadata(clients.them);
  expect([store().scheduledTotal, theirs.mock.calls.length]).toEqual([1, 0]);
});

it('a send held in a shared account hides no scheduled mail of the own one with its id, and is over once it went', async () => {
  const own = { id: 'e', threadId: 't', emailSubmissionId: 's', scheduledAccountId: 'own', keywords: {}, mailboxIds: {}, scheduledSendAt: '2099-01-05T10:00:00Z' };
  const listed = vi.spyOn(clients.me, 'getScheduledEmails');
  const answer = (emails: object[]) => listed.mockResolvedValue({ emails: emails as never, total: emails.length, hasMore: false, nextPosition: 0, totalByAccount: { own: 1, team: 1 } });
  answer([own, { ...own, id: 'f', scheduledAccountId: 'team' }]);
  vi.useFakeTimers();
  store().noteUndoHold(clients.me, 's', new Date(Date.now() + 1000).toISOString(), 'team');
  await store().fetchScheduledEmails(clients.me);
  expect([store().scheduledTotal, store().scheduledEmails.map(({ id }) => id)]).toEqual([1, ['e']]);
  answer([own]);
  await vi.advanceTimersByTimeAsync(5000);
  vi.useRealTimers();
  expect(store().undoHolds.size).toBe(0);
});

describe('a send that can still be taken back', () => {
  const pending = (over: object) => ({ submissionId: 's', emailId: 'x', identityId: 'i', sendAt: '2099-01-05T10:00:00Z', isSmime: false, ...over });
  const mine = { id: 'e', threadId: 't', emailSubmissionId: 's', scheduledAccountId: 'own', scheduledIdentityId: 'i', scheduledUndoStatus: 'canceled', keywords: {}, mailboxIds: {} } as never;
  it.each([
    ['of another login', { localAccountId: 'them' }],
    ['in a shared account', { localAccountId: 'me', submissionAccountId: 'team' }],
  ])('%s stays, whatever happens to a scheduled message with its id', async (_whose, over) => {
    vi.spyOn(clients.me, 'rescheduleEmailSubmission').mockResolvedValue({ scheduled: true, emailId: 'e', emailSubmissionId: 'new', sendAt: '2099-02-01T00:00:00Z' });
    vi.spyOn(clients.me, 'getScheduledEmails').mockResolvedValue({ emails: [mine], total: 1, hasMore: false, nextPosition: 1, totalByAccount: { own: 1 } });
    put('e', ['sent']);
    useEmailStore.setState({ pendingUndoSend: pending(over) });
    await store().fetchScheduledEmails(clients.me);
    await store().rescheduleScheduledEmail(clients.me, 's', 'e', 'i', '2099-02-01T00:00:00Z', 'own');
    await store().cancelScheduledEmailForEdit(clients.me, mine);
    expect(store().pendingUndoSend).toEqual(pending(over));
  });

  it('keeps the login it went through after another one became the active one', async () => {
    vi.spyOn(clients.me, 'sendEmail').mockResolvedValue({ scheduled: true, emailId: 'x', emailSubmissionId: 's', sendAt: '2099-01-05T10:00:00Z' });
    await store().sendEmail(clients.me, ['bob@example.org'], 'Hi', 'text');
    expect(store().pendingUndoSend?.localAccountId).toBe('me');
  });
});

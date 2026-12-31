import { describe, expect, it, vi } from 'vitest';
import { quickReplyEnvelope, removeQuickReplyDraft, saveQuickReplyDraft } from '../quick-reply-envelope';
import type { Email, Identity } from '@/lib/jmap/types';
import { draftMethods } from '@/lib/__tests__/helpers/draft-methods';

const me: Identity = { id: 'id-me', name: 'Org Alice', email: 'org-alice@example.org', mayDelete: false };
const team: Identity = { id: 'id-team', name: 'Org Team', email: 'org-team@example.org', mayDelete: false };

const message = {
  id: 'm1',
  subject: 'Quarterly numbers',
  from: [{ name: 'Bob', email: 'org-bob@example.org' }],
  replyTo: [{ name: 'Bob (desk)', email: 'desk@example.org' }],
  to: [{ name: 'Team', email: 'org-team@example.org' }],
  cc: [],
  messageId: ['abc@example.org'],
  references: ['root@example.org'],
} as unknown as Email;

describe('quick reply addressing', () => {
  it('answers Reply-To from the identity the message was delivered to', () => {
    const envelope = quickReplyEnvelope(message, [me, team]);
    expect(envelope.recipients).toEqual(['desk@example.org']);
    expect(envelope.sendingIdentity?.id).toBe('id-team');
    expect(envelope.primaryIdentity?.id).toBe('id-me');
  });

  // #1353: list mail names the list in To; only Delivered-To shows the alias.
  it('sends from the identity in Delivered-To when To/Cc name none', () => {
    const listMail = {
      ...message,
      to: [{ name: 'Dev list', email: 'dev@lists.example.net' }],
      headers: { 'Delivered-To': ' org-team@example.org' },
    } as unknown as Email;
    expect(quickReplyEnvelope(listMail, [me, team]).sendingIdentity?.id).toBe('id-team');
  });

  // #1694: the identity a plugin picked wins over the delivery match.
  it('sends from the identity a plugin picked', () => {
    expect(quickReplyEnvelope(message, [me, team], 'id-me').sendingIdentity?.id).toBe('id-me');
  });

  it('ignores a plugin pick that is none of the identities', () => {
    expect(quickReplyEnvelope(message, [me, team], 'id-gone').sendingIdentity?.id).toBe('id-team');
  });

  // #2525: in a shared mailbox the user's personal address in To must not
  // answer over the shared mailbox, which sits in Cc.
  it('answers from the shared mailbox when the user is in To and the mailbox in Cc (#2525)', () => {
    const toMeCcTeam = {
      ...message,
      to: [{ name: 'Org Alice', email: 'org-alice@example.org' }],
      cc: [{ name: 'Org Team', email: 'org-team@example.org' }],
    } as unknown as Email;

    expect(quickReplyEnvelope(toMeCcTeam, [me, team], undefined, 'org-team@example.org').sendingIdentity?.id).toBe('id-team');
    // In the personal Sent folder the To-first match is unchanged.
    expect(quickReplyEnvelope(toMeCcTeam, [me, team]).sendingIdentity?.id).toBe('id-me');
  });

  it('in a shared mailbox, answers a message to its alias from the alias and one only to the user from the user', () => {
    const sales: Identity = { id: 'id-sales', name: 'Org Sales', email: 'org-sales@example.org', mayDelete: false };
    const from = (to: string) => quickReplyEnvelope(
      { ...message, to: [{ email: to }] } as unknown as Email, [me, team, sales], undefined, 'org-team@example.org',
    ).sendingIdentity?.id;

    expect(from('org-sales@example.org')).toBe('id-sales');
    expect(from('org-alice@example.org')).toBe('id-me');
    expect(from('list@example.net')).toBe('id-team');
  });

  // #2194: replying to a message the user sent from their personal address to a
  // shared mailbox while viewing it in the shared mailbox replies from the
  // shared mailbox back to the personal sender; in personal Sent it stays self-sent.
  it('replies from shared mailbox to personal sender when scoped to shared mailbox (#2194)', () => {
    const personalToShared = {
      ...message,
      from: [{ name: 'Org Alice', email: 'org-alice@example.org' }],
      replyTo: undefined,
      to: [{ name: 'Org Team', email: 'org-team@example.org' }],
    } as unknown as Email;

    const inShared = quickReplyEnvelope(personalToShared, [me, team], undefined, 'org-team@example.org');
    expect(inShared.sendingIdentity?.id).toBe('id-team');
    expect(inShared.recipients).toEqual(['org-alice@example.org']);

    // Without shared mailbox scope (e.g. personal Sent), preserves self-sent behavior (#703).
    const inPersonalSent = quickReplyEnvelope(personalToShared, [me, team]);
    expect(inPersonalSent.sendingIdentity?.id).toBe('id-me');
    expect(inPersonalSent.recipients).toEqual(['org-team@example.org']);
  });

  // #2699: the reverse direction - the group wrote to the user's personal
  // address and the message is answered in the personal Inbox. The group
  // identity is listed among the user's own, but is not self-sent here.
  it('replies from the personal identity to the group that wrote to the personal inbox (#2699)', () => {
    const groupToPersonal = {
      ...message,
      from: [{ name: 'Org Team', email: 'org-team@example.org' }],
      replyTo: undefined,
      to: [{ name: 'Org Alice', email: 'org-alice@example.org' }],
    } as unknown as Email;

    const inPersonalInbox = quickReplyEnvelope(groupToPersonal, [me, team], undefined, undefined, ['org-team@example.org']);
    expect(inPersonalInbox.sendingIdentity?.id).toBe('id-me');
    expect(inPersonalInbox.recipients).toEqual(['org-team@example.org']);
  });
});

describe('saving a quick reply as a draft before an automatic sign-out', () => {
  it('saves the typed text as a threaded reply draft', async () => {
    const createDraft = vi.fn().mockResolvedValue('d1');
    const savedId = await saveQuickReplyDraft({ client: { createDraft } as never, email: message, identities: [me, team], body: 'On it.', replyPrefix: 'Re:' });
    // The id, for the notice's Open action.
    expect(savedId).toBe('d1');

    expect(createDraft).toHaveBeenCalledTimes(1);
    const [to, subject, body, , , identityId, fromEmail, draftId, , fromName, htmlBody, inReplyTo, references] = createDraft.mock.calls[0];
    expect(to).toEqual(['desk@example.org']);
    expect(subject).toBe('Re: Quarterly numbers');
    expect(body).toBe('On it.');
    expect(identityId).toBe('id-team');
    expect(fromEmail).toBe('org-team@example.org');
    expect(fromName).toBe('Org Team');
    expect(draftId).toBeUndefined();
    expect(htmlBody).toBeUndefined();
    expect(inReplyTo).toEqual(['abc@example.org']);
    expect(references).toEqual(['root@example.org', 'abc@example.org']);
  });

  it('saves a reply to a group that wrote to the personal inbox as the personal sender (#2699)', async () => {
    const createDraft = vi.fn().mockResolvedValue('d1');
    const groupToPersonal = {
      ...message,
      from: [{ name: 'Org Team', email: 'org-team@example.org' }],
      replyTo: undefined,
      to: [{ name: 'Org Alice', email: 'org-alice@example.org' }],
    } as unknown as Email;
    await saveQuickReplyDraft({
      client: { createDraft } as never, email: groupToPersonal, identities: [me, team], body: 'On it.', replyPrefix: 'Re:',
      groupEmails: ['org-team@example.org'],
    });
    const [to, , , , , identityId, fromEmail, draftId, , fromName] = createDraft.mock.calls[0];
    expect(to).toEqual(['org-team@example.org']);
    expect(identityId).toBe('id-me');
    expect(fromEmail).toBe('org-alice@example.org');
    expect(fromName).toBe('Org Alice');
    expect(draftId).toBeUndefined();
  });

  it('replaces and deletes only drafts it saved itself: ids repeat across accounts', async () => {
    const client = { createDraft: vi.fn().mockResolvedValue('d1'), deleteEmail: vi.fn() };
    await saveQuickReplyDraft({ client: client as never, email: message, identities: [me], body: 'On it.', replyPrefix: 'Re:', draftId: 'of-another-login' });
    expect(client.createDraft.mock.calls[0][7]).toBeUndefined();
    await removeQuickReplyDraft(client as never, 'of-another-login');
    expect(client.deleteEmail).not.toHaveBeenCalled();
  });

  it('touches neither of two drafts that got the same id in two accounts', async () => {
    const account = { 'org-alice@example.org': undefined, 'org-team@example.org': 'team' } as Record<string, string | undefined>;
    const deleteEmail = vi.fn();
    const client = {
      getAccountId: () => 'me', resolveSendAccountId: async (from: string) => account[from], ...draftMethods(deleteEmail),
      createDraft: vi.fn().mockResolvedValueOnce('d1').mockResolvedValueOnce('d1').mockResolvedValueOnce('d2').mockResolvedValue('d1'), deleteEmail,
    };
    const save = (id: string, body: string, draftId?: string) =>
      saveQuickReplyDraft({ client: client as never, email: message, identities: [me, team], body, replyPrefix: 'Re:', pluginIdentityId: id, draftId });
    await save('id-me', 'Mine');
    await save('id-team', "The team's");
    // Which of the two it is, nobody can tell: a new one is saved and both stay.
    await save('id-me', 'Mine, longer', 'd1');
    expect(client.createDraft.mock.calls[2][7]).toBeUndefined();
    await removeQuickReplyDraft(client as never, 'd1');
    await save('id-me', 'Another');
    await removeQuickReplyDraft(client as never, 'd1');
    expect(client.deleteEmail).not.toHaveBeenCalled();
    // The new one is its own.
    await removeQuickReplyDraft(client as never, 'd2');
    expect(client.deleteEmail).toHaveBeenCalledExactlyOnceWith('d2', undefined);
  });

  it('saves it from the identity a plugin picked', async () => {
    const createDraft = vi.fn().mockResolvedValue('d1');
    await saveQuickReplyDraft({ client: { createDraft } as never, email: message, identities: [me, team], body: 'On it.', replyPrefix: 'Re:', pluginIdentityId: 'id-me' });
    const [, , , , , identityId, fromEmail] = createDraft.mock.calls[0];
    expect(identityId).toBe('id-me');
    expect(fromEmail).toBe('org-alice@example.org');
  });
});

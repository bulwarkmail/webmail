import { expect, it, vi } from 'vitest';
import { SubmissionSteps } from '@/lib/jmap/submission';
import type { Email } from '@/lib/jmap/types';
import { emailHooks } from '@/lib/plugin-hooks';
import { flushDrafts } from '@/lib/store/drafts/flush';
import { draftFlushIo } from '@/lib/store/__tests__/helpers/draft-flush';
import { FakeJmapDrafts } from '@/lib/store/__tests__/helpers/fake-drafts';
import { JMAP_ACCOUNT } from '@/lib/store/__tests__/helpers/fake-jmap';
import { InProcessStore } from '@/lib/store/__tests__/helpers/in-process-store';
import { saveQuickReplyDraft } from '../quick-reply-envelope';

it('keeps the prepared reply on the device and syncs that version when back online', async () => {
  const server = new FakeJmapDrafts({ mailboxes: [{ id: 'drafts', role: 'drafts' }] });
  const store = new InProcessStore(server);
  const engine = store.engine('alice');
  const io = draftFlushIo(engine, server, Date.now(), { onRefused: vi.fn(), onConflict: vi.fn(), onSent: vi.fn() });
  const client = new SubmissionSteps({
    accountId: JMAP_ACCOUNT, username: 'alice@example.org', accounts: {}, offlineOnly: true,
    transport: { request: engine.answer.bind(engine) },
  } as never);
  const input = {
    client: client as never, email: { from: [{ email: 'bob@example.org' }] } as Email,
    identities: [], body: 'On it.', replyPrefix: 'Re:',
  };
  const prepare = vi.fn().mockImplementationOnce(draft => ({ ...draft, body: 'Ready' })).mockReturnValue(false);
  const hook = emailHooks.onPrepareDraftSave.register('prepare', prepare);
  try {
    await store.sync('alice');
    const draftId = await saveQuickReplyDraft(input);
    const bodyValues = { '1': { value: 'Ready' } };
    expect((await io.store.read()).rows).toMatchObject([{ localId: draftId, create: { bodyValues } }]);
    await expect(saveQuickReplyDraft({ ...input, draftId, body: 'Later' })).rejects.toThrow();
    await flushDrafts(io);
    expect(server.drafts()).toMatchObject([{ bodyValues }]);
    expect(prepare).toHaveBeenCalledTimes(2);
  } finally {
    hook.dispose();
    await store.remove('alice');
  }
});

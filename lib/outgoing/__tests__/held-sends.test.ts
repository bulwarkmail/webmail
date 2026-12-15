import { beforeEach, describe, expect, it, vi } from 'vitest';
import { markOriginal, replyAnswer } from '../held-sends';
import { composerSendOptions } from '../composer-send-options';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

const client = {} as IJMAPClient;

describe('the answered flag of a reply kept offline (#2130)', () => {
  beforeEach(() => {
    useEmailStore.setState({ markEmailKeyword: vi.fn(async () => {}) });
    useAuthStore.setState({ activeAccountId: 'active' });
  });

  it('is not set when the reply waits in the outbox', async () => {
    await markOriginal(client, 'm1', '$answered', undefined, { scheduled: false, queued: true, outboxId: 1 });
    expect(useEmailStore.getState().markEmailKeyword).not.toHaveBeenCalled();
  });

  it('is set when the reply went', async () => {
    await markOriginal(client, 'm1', '$answered', undefined, { scheduled: false, emailId: 'sent-1' });
    expect(useEmailStore.getState().markEmailKeyword).toHaveBeenCalledWith(client, 'm1', '$answered', undefined);
  });

  it('goes with the send, naming the login and account the message is in', () => {
    expect(replyAnswer('m1', 'replyAll', { clientAccountId: 'work', accountId: 'shared-1' }))
      .toEqual({ emailId: 'm1', keyword: '$answered', login: 'work', accountId: 'shared-1' });
    expect(replyAnswer('m1', 'forward', undefined)).toEqual({ emailId: 'm1', keyword: '$forwarded', login: 'active' });
    expect(replyAnswer('m1', 'compose', undefined)).toBeUndefined();
    expect(replyAnswer(undefined, 'reply', undefined)).toBeUndefined();
    const answer = replyAnswer('m1', 'reply', undefined);
    expect(composerSendOptions({ answers: answer }).answers).toEqual(answer);
  });
});

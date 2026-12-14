import { describe, expect, it } from 'vitest';
import { emailSubmissionChanges, getEmailSubmissions } from '../submission';
import { answering, fakeTransport } from './fake-transport';

const SUBMISSION_USING = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail', 'urn:ietf:params:jmap:submission'];

describe('EmailSubmission calls', () => {
  it('get asks for the ids and properties with the submission capability', async () => {
    const { transport, sent } = fakeTransport(answering('EmailSubmission/get', { list: [{ id: 's1', undoStatus: 'pending' }] }));
    const result = await getEmailSubmissions(transport, 'a1', ['s1'], ['id', 'undoStatus'], { onError: 'empty', empty: null });
    expect(result?.list[0]).toEqual({ id: 's1', undoStatus: 'pending' });
    expect(sent[0].methodCalls).toEqual([['EmailSubmission/get', { accountId: 'a1', ids: ['s1'], properties: ['id', 'undoStatus'] }, '0']]);
    expect(sent[0].using).toEqual(SUBMISSION_USING);
  });

  it('changes follow the policy on a refusal', async () => {
    const { transport, sent } = fakeTransport(answering('error', { type: 'forbidden', description: 'No' }));
    await expect(emailSubmissionChanges(transport, 'a1', 'n', { onError: 'fail', what: 'EmailSubmission/changes' }))
      .rejects.toThrow('EmailSubmission/changes failed: No');
    expect(sent[0].methodCalls).toEqual([['EmailSubmission/changes', { accountId: 'a1', sinceState: 'n' }, '0']]);
  });
});

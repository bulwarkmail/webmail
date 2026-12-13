import { describe, expect, it } from 'vitest';
import { call, invoke, sendBatch } from '../batch';
import { answerFor, methodErrorOf } from '../calls';
import { answering, fakeTransport } from './fake-transport';

describe('typed calls in a request', () => {
  it('keeps reference targets, capabilities, options and individual errors', async () => {
    const { transport, sent } = fakeTransport(() => [
      ['Email/query', { ids: ['one'] }, 'q'],
      ['error', { type: 'forbidden' }, 'g'],
    ]);
    const result = await sendBatch(transport, [
      call('Email/query', { accountId: 'owner', limit: 3 }, 'q'),
      call('Email/get', { accountId: 'owner', '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' } }, 'g'),
    ], ['core', 'mail'], { networkOnly: true });
    expect(sent).toEqual([{
      using: ['core', 'mail'],
      options: { networkOnly: true },
      methodCalls: [
        ['Email/query', { accountId: 'owner', limit: 3 }, 'q'],
        ['Email/get', { accountId: 'owner', '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' } }, 'g'],
      ],
    }]);
    expect(answerFor(result, 'q')?.[1].ids).toEqual(['one']);
    expect(methodErrorOf(answerFor(result, 'g'))?.type).toBe('forbidden');
  });

  it('looks up a failing call by its own id, even with an implicit answer before it', async () => {
    const { transport } = fakeTransport(() => [
      ['Email/set', {}, '0'],
      ['error', { type: 'forbidden' }, 'fn0'],
    ]);
    await expect(invoke(transport,
      call('FileNode/get', { accountId: 'owner' }, 'fn0'),
      {
      onError: 'fail', what: 'files',
    },
    )).rejects.toMatchObject({ message: 'files failed: forbidden', jmapType: 'forbidden' });
  });

  it('keeps the JMAP type while using the local message without a description', async () => {
    const { transport } = fakeTransport(answering('error', { type: 'overQuota' }));
    await expect(invoke(transport,
      call('FileNode/set', { accountId: 'a1' }),
      {
      onError: 'throw', message: 'create failed', serverReason: 'description', jmap: true,
    },
    )).rejects.toMatchObject({ message: 'create failed', jmapType: 'overQuota' });
  });

  it('returns the fallback for an unanswered optional read', async () => {
    const { transport } = fakeTransport(() => []);
    await expect(invoke(transport,
      call('Identity/get', { accountId: 'a1' }),
      {
      onError: 'empty', empty: null,
    },
    )).resolves.toBeNull();
  });
});

// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { call, invoke, sendBatch } from '../batch';
import { answerFor, assertQuerySucceeded, assertSetSucceeded, expectResult, methodErrorMessage, methodErrorOf, methodResult, requireResult } from '../calls';
import { isJmapSetError, jmapErrorType } from '../errors';
import { changesOf, getObjects, setObjects } from '../methods';
import { setVacationResponse } from '../identities';
import type { JmapResponse } from '../protocol';
import { createSieveScript, getSieveScripts } from '../sieve';
import { emailSubmissionChanges, getEmailSubmissions } from '../submission';
import { answering, fakeTransport } from './fake-transport';

const USING = ['urn:ietf:params:jmap:core', 'urn:example:things'];

describe('the standard methods', () => {
  it('send one call named by type, with the arguments and using as given', async () => {
    const { transport, sent } = fakeTransport(answering('Thing/get', { list: [{ id: 'x' }], notFound: [] }));
    const result = await getObjects<{ id: string }>(transport, 'Thing', { accountId: 'a1', ids: ['x'] }, USING, { onError: 'throw', message: 'm' });
    expect(result.list).toEqual([{ id: 'x' }]);
    expect(sent).toEqual([{ methodCalls: [['Thing/get', { accountId: 'a1', ids: ['x'] }, '0']], using: USING, options: undefined }]);
  });

  it('read set and changes answers as their typed results', async () => {
    const s = fakeTransport(answering('Thing/set', { created: { n: { id: 'new' } }, notUpdated: { o: { type: 'notFound' } } }));
    const set = await setObjects(s.transport, 'Thing', { accountId: 'a1', create: { n: {} } }, USING, { onError: 'throw', message: 'm' });
    expect(set.created?.n.id).toBe('new');
    expect(set.notUpdated?.o.type).toBe('notFound');
    expect(s.sent[0].methodCalls[0][0]).toBe('Thing/set');

    const c = fakeTransport(answering('Thing/changes', { created: ['a'], destroyed: ['b'], newState: 's2', hasMoreChanges: false }));
    const changes = await changesOf(c.transport, 'Thing', { accountId: 'a1', sinceState: 's1' }, USING, { onError: 'fail', what: 'Thing/changes' });
    expect(changes).toMatchObject({ created: ['a'], destroyed: ['b'], newState: 's2' });
  });

  it('apply the error policy to a refused call', async () => {
    const { transport } = fakeTransport(answering('error', { type: 'cannotCalculateChanges' }));
    await expect(changesOf(transport, 'Thing', { accountId: 'a1', sinceState: 's1' }, USING, { onError: 'empty', empty: null })).resolves.toBeNull();
    await expect(setObjects(transport, 'Thing', { accountId: 'a1' }, USING, { onError: 'fail', what: 'Save thing' })).rejects.toThrow('Save thing failed: cannotCalculateChanges');
  });
});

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

  it('rejects another method with the right call id, but permits implicit replies', async () => {
    const query = call('Email/query', { accountId: 'owner' });
    const policy = { onError: 'fail' as const, what: 'query' };
    const wrong = fakeTransport(answering('Email/get', { list: [] }));
    await expect(invoke(wrong.transport, query, policy)).rejects.toThrow('query failed: no response');
    const extra = fakeTransport(() => [['Email/set', {}, '0'], ['Email/query', { ids: ['one'] }, '0']]);
    await expect(invoke(extra.transport, query, policy)).resolves.toEqual({ ids: ['one'] });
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

const ok: JmapResponse = { methodResponses: [['Thing/get', { list: [1] }, '0']] };
const refused: JmapResponse = { methodResponses: [['error', { type: 'forbidden', description: 'Not yours' }, '0']] };
const bare: JmapResponse = { methodResponses: [['error', { type: 'serverFail' }, '0']] };
const unanswered: JmapResponse = { methodResponses: [] };

describe('expectResult', () => {
  it('returns the result of the method asked for, whatever the policy', () => {
    expect(expectResult(ok, 'Thing/get', { onError: 'throw', message: 'm' })).toEqual({ list: [1] });
    expect(expectResult(ok, 'Thing/get', { onError: 'empty', empty: null })).toEqual({ list: [1] });
    expect(expectResult(ok, 'Thing/get', { onError: 'fail', what: 'Thing/get' })).toEqual({ list: [1] });
  });

  it('throws the caller\'s message, or the server\'s reason when asked to', () => {
    expect(() => expectResult(refused, 'Thing/get', { onError: 'throw', message: 'Could not read' })).toThrow('Could not read');
    expect(() => expectResult(refused, 'Thing/get', { onError: 'throw', message: 'Could not read', serverReason: true })).toThrow('Not yours');
    expect(() => expectResult(bare, 'Thing/get', { onError: 'throw', message: 'Could not read', serverReason: true })).toThrow('serverFail');
  });

  it('gives ifUnanswered only when no answer came, never for a refusal', () => {
    expect(expectResult(unanswered, 'Thing/get', { onError: 'throw', message: 'm', ifUnanswered: null })).toBeNull();
    expect(() => expectResult(refused, 'Thing/get', { onError: 'throw', message: 'm', ifUnanswered: null })).toThrow('m');
  });

  it('reads a refusal as the empty value', () => {
    expect(expectResult(refused, 'Thing/get', { onError: 'empty', empty: [] })).toEqual([]);
    expect(expectResult(unanswered, 'Thing/get', { onError: 'empty', empty: [] })).toEqual([]);
  });

  it('fails with the error type kept, and picks the answer by call id', () => {
    let thrown: unknown;
    try { expectResult(refused, 'Thing/get', { onError: 'fail', what: 'Read things' }); } catch (error) { thrown = error; }
    expect((thrown as Error).message).toBe('Read things failed: Not yours');
    expect(jmapErrorType(thrown)).toBe('forbidden');
    expect(() => expectResult(unanswered, 'Thing/get', { onError: 'fail', what: 'Read things' })).toThrow('Read things failed: no response');
    const reordered: JmapResponse = { methodResponses: [['Other/get', {}, '1'], ['Thing/get', { list: [2] }, '0']] };
    expect(expectResult(reordered, 'Thing/get', { onError: 'fail', what: 'Read things' })).toEqual({ list: [2] });
  });
});

describe('the other readers', () => {
  it('methodResult and requireResult report refusals', () => {
    expect(() => methodResult(refused, '0', 'Read things')).toThrow('Read things failed: Not yours');
    expect(() => requireResult(refused, 'Thing/get', 'fallback')).toThrow('Not yours');
    expect(methodErrorMessage(bare, 'fallback')).toBe('serverFail');
  });

  it('assertSetSucceeded throws a SetError for a refused object and a plain error for a refused call', () => {
    const notCreated: JmapResponse = { methodResponses: [['Thing/set', { notCreated: { a: { type: 'overQuota', description: 'Full' } } }, '0']] };
    let setError: unknown;
    try { assertSetSucceeded(notCreated, 'fallback'); } catch (error) { setError = error; }
    expect((setError as Error).message).toBe('Full');
    expect(isJmapSetError(setError)).toBe(true);
    let callError: unknown;
    try { assertSetSucceeded(refused, 'fallback'); } catch (error) { callError = error; }
    expect(jmapErrorType(callError)).toBe('forbidden');
    expect(isJmapSetError(callError)).toBe(false);
    expect(() => assertSetSucceeded(ok, 'fallback')).not.toThrow();
  });

  it('assertQuerySucceeded names what failed', () => {
    expect(() => assertQuerySucceeded(refused, 'Thing/query')).toThrow('Thing/query failed: Not yours');
    expect(() => assertQuerySucceeded(ok, 'Thing/query')).not.toThrow();
  });
});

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

describe('Sieve scripts', () => {
  it('finds a new script although the list was read while its text was uploaded', async () => {
    let list = [{ id: 'old', name: 'old', blobId: 'b0', isActive: true }];
    const { transport } = fakeTransport((calls) => calls.map(([method, , id]) => {
      if (method === 'SieveScript/get') return [method, { list }, id];
      list = [...list, { id: 'new', name: 'filters', blobId: 'b1', isActive: false }];
      return [method, { created: { 'new-script': { id: 'new' } } }, id];
    }));
    transport.upload = async () => {
      await getSieveScripts(transport);
      return new Response(JSON.stringify({ blobId: 'b1' }));
    };
    await expect(createSieveScript(transport, 'filters', 'keep;')).resolves.toMatchObject({ id: 'new' });
  });

  it('reads the list again after the auto-reply was saved, which can make another script the active one', async () => {
    let active = 'filters';
    const { transport } = fakeTransport((calls) => calls.map(([method, , id]) => {
      if (method === 'SieveScript/get') return [method, { list: ['filters', 'vacation'].map((name) => ({ id: name, name, blobId: name, isActive: name === active })) }, id];
      active = 'vacation';
      return [method, { updated: { singleton: null } }, id];
    }));
    await getSieveScripts(transport);
    await setVacationResponse(transport, 'a1', { isEnabled: true }, { onError: 'throw', message: 'm' });
    expect((await getSieveScripts(transport)).find((s) => s.isActive)?.name).toBe('vacation');
  });

  it('asks the server for the list a write goes by, also right after another read', async () => {
    let blobId = 'before';
    const { transport } = fakeTransport((calls) => calls.map(([method, , id]) => [method, { list: [{ id: 's', name: 'filters', blobId, isActive: true }] }, id]));
    await getSieveScripts(transport);
    blobId = 'after';
    await expect(getSieveScripts(transport, undefined, { fresh: true })).resolves.toMatchObject([{ blobId: 'after' }]);
  });
});

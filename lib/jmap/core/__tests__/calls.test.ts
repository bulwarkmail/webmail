import { describe, expect, it } from 'vitest';
import { assertQuerySucceeded, assertSetSucceeded, expectResult, methodErrorMessage, methodResult, requireResult } from '../calls';
import { isJmapSetError, jmapErrorType } from '../errors';
import type { JmapResponse } from '../protocol';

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

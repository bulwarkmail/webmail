import { beforeAll, describe, expect, it, vi } from 'vitest';
import { answerMethodCalls } from '../../app/api/dev-jmap/_mock/dispatch';

beforeAll(() => {
  vi.stubEnv('DEV_MOCK_JMAP', 'true');
});

describe('development JMAP server method names', () => {
  it('answers names of object members as unknown methods', async () => {
    const names = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'];
    const responses = await answerMethodCalls(names.map((name, i) => [name, {}, `c${i}`]));
    expect(responses).toEqual(names.map((name, i) => [
      'error',
      { type: 'unknownMethod', description: `Mock server does not implement ${name}` },
      `c${i}`,
    ]));
  });
});

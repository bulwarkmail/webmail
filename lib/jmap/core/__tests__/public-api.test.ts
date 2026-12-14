import { expect, it } from 'vitest';
import * as core from '../index';

it('offers dismissal confirmation and custom push budgets at the package entry', () => {
  expect(core.confirmDismissal).toBeTypeOf('function');
  expect(new core.PushStreamBudget(3).maxStreams).toBe(3);
});

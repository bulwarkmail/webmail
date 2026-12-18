/**
 * transformInTime: the transform chain for something the user waits for.
 * Done in time, its result; else what the handlers done so far made, and the
 * whole chain's result to come, in the chain's order.
 */
import { describe, expect, it } from 'vitest';
import { HookBus } from '../plugin-hook-bus';

describe('HookBus.transformInTime', () => {
  it('gives the whole result when the chain is done in time', async () => {
    const bus = new HookBus();
    bus.register('a', ((v: number) => v + 1) as never);
    bus.register('b', ((v: number) => v * 10) as never);
    await expect(bus.transformInTime(1, 100)).resolves.toEqual({ value: 20, late: null });
  });

  it('gives what the handlers done so far made, then the rest of the chain', async () => {
    const bus = new HookBus();
    let release!: () => void;
    bus.register('a', ((v: number) => v + 1) as never);
    bus.register('slow', ((v: number) => new Promise((resolve) => { release = () => resolve(v * 10); })) as never);
    bus.register('c', ((v: number) => v + 3) as never);
    const { value, late } = await bus.transformInTime(1, 30);
    expect(value).toBe(2);
    expect(late).not.toBeNull();
    release();
    await expect(late).resolves.toBe(23);
  });
});

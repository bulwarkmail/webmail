import { expect, it, vi } from 'vitest';
import { expectLinear } from './helpers/linear-time';

it('ignores time off the CPU but rejects quadratic work', () => {
  let elapsed = 0;
  let cpu = 0;
  const wall = vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
  const clock = typeof process.threadCpuUsage === 'function' ? 'threadCpuUsage' : 'cpuUsage';
  const usage = vi.spyOn(process, clock).mockImplementation(() => ({ user: cpu, system: 0 }));
  try {
    expectLinear('linear', (n) => {
      cpu += n * 10_000;
      elapsed += n === 1 ? 10 : 84;
    }, 1);
    expect(() => expectLinear('quadratic', (n) => {
      cpu += n * n * 10_000;
      elapsed += n * 10;
    }, 1)).toThrow(/quadratic/);
  } finally {
    usage.mockRestore();
    wall.mockRestore();
  }
});

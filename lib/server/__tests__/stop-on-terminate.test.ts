// @vitest-environment node
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { stopOnTerminate, type SignalTarget } from '../stop-on-terminate';

// The draining old container stops its scheduled jobs on SIGTERM, and the
// process still exits the way it would have without this handler.

function fakeProcess() {
  const kill = vi.fn((_pid: number, _signal: 'SIGTERM') => true);
  const emitter = Object.assign(new EventEmitter(), { pid: 42, kill });
  return emitter satisfies SignalTarget;
}

describe('stopOnTerminate', () => {
  it('stops the jobs next to an existing handler and leaves the exit to it', () => {
    const proc = fakeProcess();
    const nextHandler = vi.fn();
    proc.on('SIGTERM', nextHandler);
    const stop = vi.fn(async () => {});
    stopOnTerminate(stop, proc);

    proc.emit('SIGTERM');
    expect(stop).toHaveBeenCalledOnce();
    expect(nextHandler).toHaveBeenCalledOnce();
    expect(proc.kill).not.toHaveBeenCalled();
    expect(proc.listenerCount('SIGTERM')).toBe(1);
  });

  it('sends the signal again when nothing else handles it, so the process still ends', () => {
    const proc = fakeProcess();
    const stop = vi.fn(() => { throw new Error('already stopped'); });
    stopOnTerminate(stop, proc);
    proc.emit('SIGTERM');
    expect(stop).toHaveBeenCalledOnce();
    expect(proc.kill).toHaveBeenCalledWith(42, 'SIGTERM');
  });
});

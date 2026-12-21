/**
 * Runs `stop` when the process gets SIGTERM, next to Next's own handler
 * (which exits). During an update the old container drains for a while next
 * to the new one; its scheduled jobs (telemetry heartbeat, update check,
 * licence sync) stop at once, so they don't run twice.
 *
 * Next's handler stays in charge of exiting. Without one (a custom server
 * with NEXT_MANUAL_SIG_HANDLE and no handler of its own) the signal is sent
 * again once ours is removed, so the process still ends as it would have.
 */
export interface SignalTarget {
  on(event: 'SIGTERM', listener: () => void): unknown;
  removeListener(event: 'SIGTERM', listener: () => void): unknown;
  listenerCount(event: 'SIGTERM'): number;
  kill(pid: number, signal: 'SIGTERM'): unknown;
  pid: number;
}

export function stopOnTerminate(stop: () => unknown, target: SignalTarget = process): void {
  const onSignal = () => {
    target.removeListener('SIGTERM', onSignal);
    try {
      void Promise.resolve(stop()).catch(() => {});
    } catch {
      // Shutting down either way.
    }
    if (target.listenerCount('SIGTERM') === 0) target.kill(target.pid, 'SIGTERM');
  };
  target.on('SIGTERM', onSignal);
}

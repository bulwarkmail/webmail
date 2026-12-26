import type { InstalledPlugin } from '../plugin-types';

/** Takes down what is drawn from a plugin's last page load when it doesn't run, or hasn't declared it again within `ms`. */
export function graceTimers(ms: number) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** The plugin declared it. */
  const cancel = (id: string) => {
    clearTimeout(timers.get(id));
    timers.delete(id);
  };
  /** Called once the plugins have started. */
  const settle = (plugins: readonly Pick<InstalledPlugin, 'id' | 'status'>[], isRemembered: (id: string) => boolean, drop: (id: string) => void) => {
    for (const { id, status } of plugins) {
      cancel(id);
      const dropRemembered = () => { if (isRemembered(id)) drop(id); };
      if (status !== 'running') dropRemembered();
      else timers.set(id, setTimeout(dropRemembered, ms));
    }
  };
  return { cancel, settle, reset: () => [...timers.keys()].forEach(cancel) };
}

// Asking the plugins about one message, for the surfaces the host draws per
// message (reader notices, detail rows). One round per message at a time: the
// reader asks again whenever a plugin starts, and plugins start one after the
// other, so asks pile up while slow plugins answer. A plugin that started
// after the running round began is asked in one more round once it is over;
// the others aren't asked twice.

import type { HookBus } from '../plugin-hook-bus';
import type { EmailReadView } from '../plugin-types';

type Answer = { value: unknown } | null;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyBus = HookBus<(...args: any[]) => any>;

export class AskRounds {
  /** message key → the plugins the running round asked. */
  private readonly running = new Map<string, Set<string>>();
  /** message key → the view for the round after it. */
  private readonly again = new Map<string, () => EmailReadView>();

  constructor(private readonly bus: AnyBus, private readonly take: (key: string, pluginId: string, given: Answer) => void) {}

  ask(key: string, view: () => EmailReadView): void {
    if (this.bus.size === 0) return;
    const asked = this.running.get(key);
    if (asked) {
      if (this.bus.pluginIds().some((id) => !asked.has(id))) this.again.set(key, view);
      return;
    }
    const round = this.bus.collect([] as unknown[], { email: view() });
    let left = round.length;
    if (left === 0) return;
    this.running.set(key, new Set(round.map((a) => a.pluginId)));
    for (const { pluginId, answer } of round) {
      void answer.then((given) => this.take(key, pluginId, given)).finally(() => {
        left -= 1;
        if (left > 0) return;
        this.running.delete(key);
        const next = this.again.get(key);
        if (next) {
          this.again.delete(key);
          this.ask(key, next);
        }
      });
    }
  }

  clear(): void {
    this.running.clear();
    this.again.clear();
  }
}

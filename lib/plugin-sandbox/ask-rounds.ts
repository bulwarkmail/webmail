// Asking the plugins about one message, for the surfaces the host draws per
// message (reader notices, detail rows). One round per message at a time: the
// reader asks again whenever a plugin starts, and plugins start one after the
// other, so asks pile up while slow plugins answer. Asks that come while a
// round runs make one more round once it is over, however many they were.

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

  /**
   * `extra`: more of the hook's context, read when a round starts
   * (onReaderNotices gets the device type the reader is laid out for).
   */
  constructor(
    private readonly bus: AnyBus,
    private readonly take: (key: string, pluginId: string, given: Answer) => void,
    private readonly extra?: () => Record<string, unknown>,
  ) {}

  ask(key: string, view: () => EmailReadView): void {
    if (this.bus.size === 0) return;
    const asked = this.running.get(key);
    if (asked) {
      // One more round after this one, with the message as it is then: a
      // plugin may have started since, or the reader has the headers and
      // body now (on a phone it asks first with the list's copy).
      this.again.set(key, view);
      return;
    }
    const round = this.bus.collect([] as unknown[], { ...this.extra?.(), email: view() });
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

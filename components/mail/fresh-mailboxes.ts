import type { Mailbox } from "@/lib/jmap/types";
import { useEmailStore } from "@/stores/email-store";

/**
 * The folder list once it has been reloaded after an account switch. Until
 * then the store holds the previous mailbox's folders, or none, and resolving
 * a folder link against them reports a folder that is merely not loaded yet
 * as gone - or, worse, finds the previous mailbox's folder of that name.
 */
export function freshMailboxes(previous: Mailbox[], timeoutMs = 10_000): Promise<Mailbox[]> {
  const ready = (mailboxes: Mailbox[]) => mailboxes !== previous && mailboxes.length > 0;
  const now = useEmailStore.getState().mailboxes;
  if (ready(now)) return Promise.resolve(now);
  return new Promise((resolve) => {
    const finish = (mailboxes: Mailbox[]) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(mailboxes);
    };
    const timer = setTimeout(() => finish(useEmailStore.getState().mailboxes), timeoutMs);
    const unsubscribe = useEmailStore.subscribe((state) => {
      if (ready(state.mailboxes)) finish(state.mailboxes);
    });
  });
}

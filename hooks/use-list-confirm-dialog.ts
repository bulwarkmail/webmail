import { useCallback, useEffect, useState } from "react";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";

/** The login, and the folder, tag, merged view or search its list shows. */
export function shownList(): string {
  const s = useEmailStore.getState();
  return JSON.stringify([
    useAuthStore.getState().activeAccountId, s.viewingAccountId, s.selectedMailbox, s.selectedKeyword,
    s.selectedKeywordAccountId, s.isUnifiedView, s.unifiedRole, s.crossView, s.searchQuery, s.searchFilters, s.searchMailboxId,
  ]);
}

/**
 * Calls `close` once another list is shown than `askedIn`, the one an open question
 * was asked in; null while none is open. Ids repeat from account to account: with
 * another folder or login open behind the question (a clicked notification, a link),
 * the same row is another message.
 */
export function useCloseWithList(askedIn: string | null, close: () => void): void {
  const isOver = () => askedIn !== null && askedIn !== shownList();
  const loginChanged = useAuthStore(isOver);
  const listChanged = useEmailStore(isOver);
  const over = loginChanged || listChanged;
  useEffect(() => { if (over) close(); }, [over, close]);
}

/**
 * useConfirmDialog for a question about what the mail list shows. It goes with its
 * list, and a yes given in the same moment counts for nothing.
 */
export function useListConfirmDialog(): ReturnType<typeof useConfirmDialog> {
  const { dialogProps, confirm: ask } = useConfirmDialog();
  const [askedIn, setAskedIn] = useState("");
  useCloseWithList(dialogProps.isOpen ? askedIn : null, dialogProps.onClose);

  const confirm = useCallback<typeof ask>(async (options) => {
    const before = shownList();
    setAskedIn(before);
    return (await ask(options)) && shownList() === before;
  }, [ask]);

  return { dialogProps, confirm };
}

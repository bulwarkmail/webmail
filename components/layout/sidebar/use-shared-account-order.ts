"use client";

import { useSettingsStore } from "@/stores/settings-store";
import { moveSharedMailAccount, SHARED_ACCOUNT_DRAG_MIME } from "@/lib/shared-mail-order";
import { useState } from "react";
import { cn } from "@/lib/cn";
import { type MailboxNode } from "@/lib/mailbox-tree";

export interface SharedAccountOrderInput {
  activeAccountId: string | null;
  allSharedAccounts: MailboxNode[];
  sharedAccountMenuId: (accountId?: string | undefined) => string | undefined;
  sharedAccounts: MailboxNode[];
}

/**
 * Reordering the active login's shared accounts: dragging one onto another in
 * its Shared section, or Move up / Move down in its menu.
 */
export function useSharedAccountOrder({
  activeAccountId, allSharedAccounts, sharedAccountMenuId, sharedAccounts,
}: SharedAccountOrderInput) {
  // Reordering the active login's shared accounts: dragging one onto another
  // in its Shared section, or Move up / Move down in its menu. The order
  // covers the hidden ones too, so they keep their place.
  const moveSharedAccount = (draggedId: string, targetId: string) => {
    if (!activeAccountId) return;
    const { sharedMailAccountOrder: order, updateSetting } = useSettingsStore.getState();
    const currentIds = allSharedAccounts.flatMap((n) => sharedAccountMenuId(n.accountId) ?? []);
    const next = moveSharedMailAccount(order, activeAccountId, currentIds, draggedId, targetId);
    if (next !== order) updateSetting('sharedMailAccountOrder', next);
  };
  const visibleSharedIds = sharedAccounts.flatMap((n) => sharedAccountMenuId(n.accountId) ?? []);
  const sharedNeighbour = (accountId: string, direction: 'up' | 'down') => {
    const index = visibleSharedIds.indexOf(accountId);
    return index < 0 ? undefined : visibleSharedIds[index + (direction === 'up' ? -1 : 1)];
  };
  const sharedAccountOrder = {
    canMove: (accountId: string, direction: 'up' | 'down') => !!sharedNeighbour(accountId, direction),
    move: (accountId: string, direction: 'up' | 'down') => {
      const other = sharedNeighbour(accountId, direction);
      if (other) moveSharedAccount(accountId, other);
    },
  };

  const [sharedDragId, setSharedDragId] = useState<string | null>(null);
  const [sharedDragOverId, setSharedDragOverId] = useState<string | null>(null);
  const endSharedAccountDrag = () => { setSharedDragId(null); setSharedDragOverId(null); };
  const startSharedAccountDrag = (e: React.DragEvent, accountId: string) => {
    e.dataTransfer.setData(SHARED_ACCOUNT_DRAG_MIME, accountId);
    // The compact row is also a folder-to-tab drag source ('copy').
    e.dataTransfer.effectAllowed = 'copyMove';
    setSharedDragId(accountId);
  };
  const carriesSharedAccount = (e: React.DragEvent) =>
    Array.from(e.dataTransfer?.types ?? []).includes(SHARED_ACCOUNT_DRAG_MIME);
  // The line goes on the side the account lands on: above when it moves up,
  // below when it moves down.
  const sharedAccountDropTarget = (accountId: string, index: number, ids: (string | undefined)[]) => {
    const fromIndex = sharedDragId ? ids.indexOf(sharedDragId) : -1;
    const over = sharedDragOverId === accountId && fromIndex >= 0 && sharedDragId !== accountId;
    return {
      className: cn(
        sharedDragId === accountId && "opacity-50",
        over && (fromIndex < index ? "border-b-2 border-primary" : "border-t-2 border-primary"),
      ) || undefined,
      handlers: {
        onDragOver: (e: React.DragEvent) => {
          if (!carriesSharedAccount(e) || !sharedDragId || !ids.includes(sharedDragId)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          if (sharedDragOverId !== accountId) setSharedDragOverId(accountId);
        },
        onDragLeave: (e: React.DragEvent) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          if (sharedDragOverId === accountId) setSharedDragOverId(null);
        },
        onDrop: (e: React.DragEvent) => {
          if (!carriesSharedAccount(e)) return;
          e.preventDefault();
          const draggedId = e.dataTransfer.getData(SHARED_ACCOUNT_DRAG_MIME);
          if (draggedId && draggedId !== accountId && ids.includes(draggedId)) moveSharedAccount(draggedId, accountId);
          endSharedAccountDrag();
        },
      },
    };
  };
  return { sharedAccountOrder, endSharedAccountDrag, startSharedAccountDrag, sharedAccountDropTarget };
}

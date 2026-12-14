"use client";

import { useEffect } from "react";
import { isAppShortcutBlocked, isEventInside } from "@/lib/keyboard";

import type { MailboxNode } from "@/lib/mailbox-tree";

/**
 * Arrow Right and Arrow Left in the folder list open and fold the selected
 * folder's subfolders, as a tree does.
 */
export function useFolderArrowKeys({ selectedMailbox, isCollapsed, expandedFolders, mailboxTree, handleToggleExpand }: {
  selectedMailbox: string;
  /** The folded column: no tree to open or fold. */
  isCollapsed: boolean;
  expandedFolders: Set<string>;
  mailboxTree: MailboxNode[];
  handleToggleExpand: (mailboxId: string) => void;
}) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't hijack Arrow keys while the user is typing. This is a global
      // window listener, so without this guard typing in a new email (the
      // contentEditable composer, the subject field, search, etc.) toggled the
      // selected mailbox's subfolders open/closed on ArrowLeft/ArrowRight.
      // composedPath-based so it also sees the QuotedHtml shadow island (#654).
      if (isAppShortcutBlocked(e)) return;
      // Only in the folder list: elsewhere the arrows belong to the message
      // list, the reading pane or whatever has the focus.
      if (!isEventInside(e, "[data-folder-nav]")) return;
      if (!selectedMailbox || isCollapsed) return;

      const findNode = (nodes: MailboxNode[]): MailboxNode | null => {
        for (const node of nodes) {
          if (node.id === selectedMailbox) return node;
          const found = findNode(node.children);
          if (found) return found;
        }
        return null;
      };

      const selectedNode = findNode(mailboxTree);
      if (!selectedNode) return;

      if (e.key === 'ArrowRight' && selectedNode.children.length > 0) {
        if (!expandedFolders.has(selectedMailbox)) {
          handleToggleExpand(selectedMailbox);
        }
      } else if (e.key === 'ArrowLeft' && selectedNode.children.length > 0) {
        if (expandedFolders.has(selectedMailbox)) {
          handleToggleExpand(selectedMailbox);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedMailbox, isCollapsed, expandedFolders, mailboxTree, handleToggleExpand]);
}

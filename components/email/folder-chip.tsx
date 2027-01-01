"use client";

import { Folder } from "@/components/icons";
import { cn } from "@/lib/cn";

/**
 * Small chip naming the folder a message lives in, shared between aggregate
 * list rows and each message of a conversation.
 */
export function FolderChip({
  name,
  title = name,
  className,
  folderId,
}: {
  name: string;
  title?: string;
  className?: string;
  folderId?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex min-w-0 max-w-full shrink-0 items-center gap-1 truncate rounded-full border border-border bg-muted/40 px-1.5 py-0.5 text-2xs text-muted-foreground",
        className,
      )}
      title={title}
      data-conversation-folder={folderId}
    >
      <Folder className="h-3 w-3 shrink-0" />
      <span className="truncate">{name}</span>
    </span>
  );
}

"use client";

import { useFilesShell } from "./use-files-shell";
import { useFilesLinks } from "./use-files-links";
import { useFilesUploads } from "./use-files-uploads";
import { useFilesActions } from "./use-files-actions";
import { useFilesNodeActions } from "./use-files-node-actions";
import { useFilesSharing } from "./use-files-sharing";
import type { FilesAppProps } from "./use-files-shell";

/** Everything the page holds, in the order its hooks (and their effects) run. */
export function useFilesPage(props: FilesAppProps) {
  const shell = useFilesShell(props);
  const links = useFilesLinks(shell);
  const uploads = useFilesUploads(shell);
  const actions = useFilesActions(shell, uploads);
  const nodeActions = useFilesNodeActions(shell, links, uploads, actions);
  const sharing = useFilesSharing(shell, links, uploads);
  return { shell, links, uploads, actions, nodeActions, sharing };
}

export type FilesPage = ReturnType<typeof useFilesPage>;

"use client";

import { useContactsShell } from "./use-contacts-shell";
import { useContactsEditorGuard } from "./use-contacts-editor-guard";
import { useContactsLinks } from "./use-contacts-links";
import { useContactsData } from "./use-contacts-data";
import { useContactsCategories } from "./use-contacts-categories";
import { useContactsContactActions } from "./use-contacts-contact-actions";
import { useContactsGroupActions } from "./use-contacts-group-actions";
import type { ContactsAppProps } from "./use-contacts-shell";

/** Everything the page holds, in the order its hooks (and their effects) run. */
export function useContactsPage(props: ContactsAppProps) {
  const shell = useContactsShell(props);
  const editorGuard = useContactsEditorGuard(shell);
  const links = useContactsLinks(shell);
  const data = useContactsData(shell);
  const categories = useContactsCategories(shell, links);
  const contactActions = useContactsContactActions(shell, editorGuard, data, categories);
  const groupActions = useContactsGroupActions(shell, editorGuard, links, data, contactActions);
  return { shell, editorGuard, links, data, categories, contactActions, groupActions };
}

export type ContactsPage = ReturnType<typeof useContactsPage>;

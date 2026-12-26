"use client";

import { Fragment, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { MoreVertical } from "@/components/icons";
import { ContextMenuSeparator, ContextMenuSubMenu } from "@/components/ui/context-menu";

/** Entries in groups: a line between two groups, none around a group that has nothing to show. */
export function MenuGroups({ groups }: { groups: ReactNode[][] }) {
  const shown = groups
    .map((group) => group.filter((entry) => entry !== null && entry !== undefined && entry !== false))
    .filter((group) => group.length > 0);
  return shown.map((group, index) => (
    <Fragment key={index}>
      {index > 0 && <ContextMenuSeparator />}
      {group.map((entry, at) => <Fragment key={at}>{entry}</Fragment>)}
    </Fragment>
  ));
}

/**
 * "More actions", what a right-click menu has beyond the daily few: between lines, right
 * before the closing group of destructive entries, else at the menu's end. The host leaves
 * it out when there is nothing in it.
 */
export function MoreActionsSubMenu({ children }: { children: ReactNode }) {
  const t = useTranslations("email_viewer");
  return (
    <ContextMenuSubMenu icon={MoreVertical} label={t("more_actions")} testId="ctx-more">
      {children}
    </ContextMenuSubMenu>
  );
}

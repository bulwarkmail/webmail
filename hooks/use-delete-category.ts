"use client";

import { useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useAuthStore } from "@/stores/auth-store";
import { getContactDisplayName, useContactStore } from "@/stores/contact-store";
import { toast } from "@/stores/toast-store";

/** The contacts a toast names before it breaks off. */
const NAMES_SHOWN = 5;

/**
 * Deletes a contact category, the same way from the Contacts sidebar and
 * from Settings. It only takes the label off contacts, so there is no
 * question: the toast has an Undo that puts it back on the same contacts (R3).
 * Contacts that could not be changed keep it, and the toast names them.
 * Resolves true once the category is gone.
 */
export function useDeleteCategory(): (keyword: string) => Promise<boolean> {
  const t = useTranslations("contacts");
  const locale = useLocale();

  return useCallback(async (keyword: string) => {
    const { client } = useAuthStore.getState();
    const { supportsSync, removeKeyword, addKeyword } = useContactStore.getState();
    const jmapClient = supportsSync && client ? client : null;
    const { removed, failed } = await removeKeyword(jmapClient, keyword);
    if (failed.length > 0 && removed.length === 0) {
      toast.error(t("category_delete_failed"));
      return false;
    }
    const undo = {
      action: {
        label: t("undo"),
        onClick: () => {
          void addKeyword(jmapClient, keyword, removed).catch(() => toast.error(t("toast.error_update")));
        },
      },
    };
    if (failed.length > 0) {
      const names = useContactStore.getState().contacts.filter((c) => failed.includes(c.id)).map((c) => getContactDisplayName(c));
      const shown = names.length > NAMES_SHOWN ? [...names.slice(0, NAMES_SHOWN), "…"] : names;
      toast.error(t("category_delete_partial", { name: keyword, contacts: new Intl.ListFormat(locale, { type: "unit" }).format(shown) }), undo);
      return false;
    }
    toast.success(t("category_deleted", { name: keyword }), undo);
    return true;
  }, [t, locale]);
}

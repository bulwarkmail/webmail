"use client";

import { BookOpen } from "@/components/icons";
import { useTranslations } from "next-intl";

export function NewsletterEmptyPane() {
  const t = useTranslations("newsletters");
  return (
    <div className="m-auto max-w-sm px-8 py-12 text-center">
      <BookOpen
        className="mx-auto mb-4 size-8 text-muted-foreground/60"
        aria-hidden="true"
      />
      <h2 className="text-base font-medium text-foreground">
        {t("select_issue")}
      </h2>
      <p className="mt-2 text-sm leading-6 text-muted-foreground">
        {t("select_issue_hint")}
      </p>
    </div>
  );
}

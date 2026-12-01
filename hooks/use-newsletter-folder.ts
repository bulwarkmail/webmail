"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "@/stores/toast-store";
import { subscribePushStateChanges } from "@/lib/push-events";
import { withBasePath } from "@/lib/browser-navigation";
import { openExternalLink } from "@/lib/plugin-hook-result";
import { parseUnsubscribeMailto } from "@/lib/validation";
import { keywordPointer } from "@/lib/jmap/patch-pointer";
import { IS_LITE } from "@/lib/lite";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { Email } from "@/lib/jmap/types";
import {
  ensureNewsletterRouting,
  loadNewsletterIssues,
  groupNewsletters,
  newsletterUnsubscribe,
  UNSUBSCRIBE_REQUESTED,
  type Newsletter,
} from "@/lib/newsletters";

interface NewsletterFolderOptions {
  client: IJMAPClient | null;
  localAccountId?: string;
  onOpenIssue: (email: Email) => Promise<unknown>;
}

export function useNewsletterFolder({
  client,
  localAccountId,
  onOpenIssue,
}: NewsletterFolderOptions) {
  const t = useTranslations("newsletters");
  const currentClient = useRef(client);
  currentClient.current = client;
  const [issues, setIssues] = useState<Email[]>([]);
  const [loading, setLoading] = useState(true);
  const [routingError, setRoutingError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [view, setView] = useState<"issues" | "subscriptions">("issues");
  const [publication, setPublication] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [confirm, setConfirm] = useState<{
    group: Newsletter;
    email: Email;
    method: NonNullable<ReturnType<typeof newsletterUnsubscribe>>;
  } | null>(null);
  const [processing, setProcessing] = useState(false);
  const generation = useRef(0);
  const readGeneration = useRef(0);
  const actionGeneration = useRef(0);

  const refresh = useCallback(async () => {
    if (!client) return;
    const token = ++generation.current;
    setLoading(true);
    setLoadError(false);
    try {
      const next = await loadNewsletterIssues(client);
      if (token === generation.current)
        setIssues(
          localAccountId
            ? next.map((email) => ({
                ...email,
                sourceClientAccountId: localAccountId,
                sourceAccountId: client.getAccountId(),
              }))
            : next,
        );
    } catch {
      if (token === generation.current) setLoadError(true);
    } finally {
      if (token === generation.current) setLoading(false);
    }
  }, [client, localAccountId]);

  const invalidateRequests = useCallback(() => {
    generation.current++;
    readGeneration.current++;
    actionGeneration.current++;
  }, []);

  useEffect(() => {
    setIssues([]);
    setConfirm(null);
    setPublication("all");
    setRoutingError(null);
    setProcessing(false);
    setQuery("");
    setView("issues");
    invalidateRequests();
    void refresh();
    return () => {
      invalidateRequests();
    };
  }, [refresh, invalidateRequests]);

  const setup = useCallback(async () => {
    if (!client) return;
    try {
      await ensureNewsletterRouting(client);
      if (currentClient.current === client) {
        setRoutingError(null);
        await refresh();
      }
    } catch (error) {
      if (currentClient.current === client)
        setRoutingError(
          error instanceof Error ? error.message : t("routing_error"),
        );
    }
  }, [client, refresh, t]);

  useEffect(() => {
    void setup();
  }, [setup]);
  useEffect(() => {
    if (!client) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribePushStateChanges((change, source) => {
      if (
        source !== client ||
        !Object.values(change.changed).some((types) => types.Email)
      )
        return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        void refresh();
      }, 500);
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [client, refresh]);

  const groups = useMemo(() => groupNewsletters(issues), [issues]);
  const current = groups.find((group) => group.id === publication);
  const needle = query.trim().toLowerCase();
  const matchingGroups = groups.filter((group) =>
    `${group.name} ${group.address}`.toLowerCase().includes(needle),
  );
  const shownIssues = (current ? current.issues : issues).filter((email) =>
    `${email.subject ?? ""} ${email.from?.[0]?.name ?? ""} ${email.from?.[0]?.email ?? ""}`
      .toLowerCase()
      .includes(needle),
  );

  const openIssue = async (email: Email) => {
    const token = ++readGeneration.current;
    try {
      const opened = await onOpenIssue(email);
      if (token !== readGeneration.current || opened !== "opened") return;
      setIssues((rows) =>
        rows.map((row) =>
          row.id === email.id
            ? { ...row, keywords: { ...row.keywords, $seen: true } }
            : row,
        ),
      );
    } catch {
      if (token === readGeneration.current) toast.error(t("read_error"));
    }
  };

  const prepareUnsubscribe = async (group: Newsletter) => {
    if (!client || processing) return;
    const token = ++actionGeneration.current;
    setProcessing(true);
    try {
      const email = await client.getEmail(
        group.issues[0].id,
        client.getAccountId(),
      );
      if (token !== actionGeneration.current) return;
      const method = email ? newsletterUnsubscribe(email) : null;
      if (!email || !method) {
        toast.error(t("no_unsubscribe"));
        return;
      }
      setConfirm({
        group,
        email,
        method:
          IS_LITE && method.kind === "one-click"
            ? { ...method, kind: "website" }
            : method,
      });
    } catch {
      if (token === actionGeneration.current)
        toast.error(t("unsubscribe_error"));
    } finally {
      if (token === actionGeneration.current) setProcessing(false);
    }
  };

  const unsubscribe = async () => {
    if (!client || !confirm || processing) return;
    const token = ++actionGeneration.current;
    const { group, email, method } = confirm;
    setProcessing(true);
    try {
      if (method.kind === "website") {
        await openExternalLink({ href: method.url, target: "_blank" });
        return;
      }
      if (method.kind === "mailto") {
        const fields = parseUnsubscribeMailto(method.url);
        if (!fields) throw new Error("Invalid unsubscribe address");
        const recipients = [...(email.to ?? []), ...(email.cc ?? [])].map(
          (address) => address.email.toLowerCase(),
        );
        const identities = await client.getIdentities();
        if (token !== actionGeneration.current) return;
        const identity = identities.find((i) =>
          recipients.includes(i.email.toLowerCase()),
        );
        await client.sendEmail(
          fields.to,
          fields.subject ?? "",
          fields.body ?? "",
          undefined,
          undefined,
          identity?.id,
          identity?.email,
          undefined,
          identity?.name,
        );
      } else {
        const response = await fetch(
          withBasePath("/api/newsletters/unsubscribe"),
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url: method.url }),
          },
        );
        if (!response.ok) throw new Error("Unsubscribe failed");
      }
      if (token !== actionGeneration.current) return;
      toast.success(t("requested"));
      // Publisher acceptance is a request, not proof of a cancelled subscription.
      const groupIds = new Set(group.issues.map((issue) => issue.id));
      setIssues((rows) =>
        rows.map((row) =>
          groupIds.has(row.id)
            ? {
                ...row,
                keywords: { ...row.keywords, [UNSUBSCRIBE_REQUESTED]: true },
              }
            : row,
        ),
      );
      try {
        for (let i = 0; i < group.issues.length; i += 100) {
          await client.batchUpdateKeywords(
            group.issues.slice(i, i + 100).map((issue) => issue.id),
            { [keywordPointer(UNSUBSCRIBE_REQUESTED)]: true },
            client.getAccountId(),
          );
        }
      } catch {
        toast.error(t("status_save_error"));
      }
    } catch {
      if (token === actionGeneration.current)
        toast.error(t("unsubscribe_error"));
    } finally {
      if (token === actionGeneration.current) {
        setProcessing(false);
        setConfirm(null);
      }
    }
  };

  const choosePublication = (id: string) => {
    readGeneration.current++;
    setPublication(id);
    setView("issues");
  };
  const showSubscriptions = () => {
    readGeneration.current++;
    setView("subscriptions");
  };
  return {
    issues,
    loading,
    routingError,
    loadError,
    view,
    publication,
    query,
    setQuery,
    current,
    groups,
    matchingGroups,
    shownIssues,
    processing,
    confirm,
    setConfirm,
    setup,
    refresh,
    openIssue,
    prepareUnsubscribe,
    unsubscribe,
    choosePublication,
    showSubscriptions,
    setView,
  };
}

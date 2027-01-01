"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { ComposerDraftData } from "@/components/email/email-composer";
import { stripCrossAccountIdentityPrefix, useProMultiAccountIdentities } from "@/hooks/use-pro-multi-account-identities";
import { debug } from "@/lib/debug";
import type { OpenDraft } from "@/lib/desktop/window-restore";
import { composerDataFromDraft, isRestorableDraft } from "@/lib/draft-composer-data";
import type { Email } from "@/lib/jmap/types";
import { findDraftIdentityId } from "@/lib/reply-identity";
import { emailHooks } from "@/lib/plugin-hooks";
import { useAuthStore } from "@/stores/auth-store";
import { useIdentityStore } from "@/stores/identity-store";

/** How long a restored draft waits for the identity that wrote it to load. */
const IDENTITY_WAIT_MS = 4000;

/**
 * Reads a draft that was open before a restart or a reload, for its composer to go on
 * with. A draft that has gone since (sent or deleted elsewhere) means there's nothing
 * to show: `onGone`. A server that doesn't answer says nothing about it: `failed`, with
 * `retry`, and it tries by itself once back online.
 *
 * Only through the login the draft names, and never without one: ids repeat across
 * accounts, so another login could hold someone else's message under this id.
 *
 * The From stays what it was. With several accounts the other accounts' identities
 * load later, and the composer would otherwise start on the default and save that. An
 * identity of another login never stands in: the draft would move to that account.
 */
export function useSavedDraft(
  { draftId, localAccountId, ownerAccountId }: OpenDraft,
  { onReady, onGone }: { onReady: (data: ComposerDraftData) => void; onGone: () => void },
): { failed: boolean; retry: () => void } {
  const t = useTranslations("email_composer");
  const login = localAccountId ?? undefined;
  const owner = ownerAccountId ?? undefined;
  const client = useAuthStore((s) => (login ? s.getClientForAccount(login) : undefined));
  const ownIdentities = useIdentityStore((s) => s.identities);
  const multi = useProMultiAccountIdentities();
  const identities = useMemo(
    () => (multi.enabled
      ? multi.allIdentities.filter((identity) => stripCrossAccountIdentityPrefix(identity.id).localAccountId === login)
      : ownIdentities),
    [multi.enabled, multi.allIdentities, ownIdentities, login],
  );
  const [draft, setDraft] = useState<Email | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [waitOver, setWaitOver] = useState(false);
  const callbacks = useRef({ onReady, onGone });
  callbacks.current = { onReady, onGone };

  useEffect(() => {
    if (!login) {
      callbacks.current.onGone();
      return;
    }
    if (!client) return;
    let cancelled = false;
    setFailed(false);
    void Promise.all([client.getEmail(draftId, owner), client.getMailboxes(owner)]).then(async ([found, mailboxes]) => {
      if (cancelled) return;
      if (!found || !isRestorableDraft(found, mailboxes)) {
        callbacks.current.onGone();
        return;
      }
      const transformed = await emailHooks.onBeforeEditDraft.transform(found);
      // The version the composer replaces, as it was read, not as a plugin hands it back.
      if (!cancelled) setDraft({ ...transformed, id: found.id, blobId: found.blobId });
    }).catch((error) => {
      debug.error("Failed to reopen a draft:", error);
      if (!cancelled) setFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [client, login, draftId, owner, attempt]);

  // Back online: try by itself.
  useEffect(() => {
    if (!failed) return;
    const retry = () => setAttempt((n) => n + 1);
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [failed]);

  useEffect(() => {
    const timer = setTimeout(() => setWaitOver(true), IDENTITY_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!draft) return;
    const from = draft.from?.[0];
    const matched = findDraftIdentityId(identities, from);
    // The identity may still be on its way: wait for it, then keep the address as it was.
    if (!matched && from && !waitOver) return;
    const data = composerDataFromDraft(draft, {
      accountId: owner ?? client?.getAccountId?.(),
      localAccountId: login,
      identities,
      noSubject: t("no_subject"),
    });
    callbacks.current.onReady(!matched && from?.email
      ? { ...data, fromOverrideEnabled: true, fromOverrideEmail: from.email, fromOverrideName: from.name ?? "" }
      : data);
    // Once it is handed over the host shows the composer; `t` changes nothing here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, identities, waitOver]);

  return { failed, retry: () => setAttempt((n) => n + 1) };
}

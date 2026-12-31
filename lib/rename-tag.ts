import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { Email } from "@/lib/jmap/types";
import { chooseKeywordId, getParentKeywordId } from "@/lib/keyword-nesting";
import { KEYWORD_PREFIX } from "@/lib/thread-utils";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { listRowSource } from "@/stores/email/routing";
import { withCachedKeywords, withRowKeywords } from "@/stores/email/row-patches";
import { useFilterStore } from "@/stores/filter-store";
import type { KeywordDefinition } from "@/stores/settings-keywords";
import { hasRoomForTags, updateOwnTag, withTag } from "@/stores/own-tags";
import { tagPolicy } from "@/stores/tag-policy";

function replaceKeywordOnLoadedMail(
  client: IJMAPClient,
  login: string | undefined,
  oldJmapKeyword: string,
  newJmapKeyword: string,
) {
  if ((useAuthStore.getState().activeAccountId ?? undefined) !== login) return;
  const ownAccountId = client.getAccountId?.();
  const oldLower = oldJmapKeyword.toLowerCase();
  const hasOld = (email: Email) =>
    Object.entries(email.keywords ?? {}).some(([key, on]) => on && key.toLowerCase() === oldLower);
  const retag = (keywords: Record<string, boolean> | undefined): Record<string, boolean> => {
    const next: Record<string, boolean> = {};
    let had = false;
    for (const [key, on] of Object.entries(keywords ?? {})) {
      if (key.toLowerCase() === oldLower) {
        if (on) had = true;
      } else {
        next[key] = on;
      }
    }
    if (had) next[newJmapKeyword] = true;
    return next;
  };
  useEmailStore.setState((state) => {
    const sourceOf = listRowSource(state);
    const isTarget = (email: Email) => {
      if (!hasOld(email)) return false;
      const source = sourceOf(email);
      return source.login === login && (!ownAccountId || !source.account || source.account === ownAccountId);
    };
    const anyEmail = state.emails.some(isTarget);
    const selectedHit = !!state.selectedEmail && isTarget(state.selectedEmail);
    const nextCache = withCachedKeywords(state.threadEmailsCache, isTarget, retag);
    if (!anyEmail && !selectedHit && nextCache === state.threadEmailsCache) return state;
    return {
      ...(anyEmail || selectedHit ? withRowKeywords(state, isTarget, retag) : {}),
      threadEmailsCache: nextCache,
    };
  });
}

/**
 * A personal tag also lists mail from shared accounts. Changing the keyword
 * there would retag messages for everyone, so keep it when only the name
 * changes. Moving a tag still needs a new id because it contains the parent.
 */
export function personalTagId(
  client: IJMAPClient | null,
  parentId: string | null,
  name: string,
  taken: string[],
  current?: KeywordDefinition,
): string {
  if (current && getParentKeywordId(current.id) === parentId
    && client?.getSharedAccounts?.().some((a) => a.capabilities.mail && a.id !== client.getAccountId())) {
    return current.id;
  }
  return chooseKeywordId(parentId, name, taken, current?.id, current?.label);
}

export interface RenameTagOutcome {
  ok: boolean;
  migrationFailed?: boolean;
  partialMigration?: boolean;
  filtersFailed?: boolean;
  sweepFailed?: boolean;
}

/**
 * Updates a tag definition. When its JMAP keyword id changes, migrates existing
 * messages, updates the open tag view if it points at the old id, rewrites
 * filter rules that reference the tag, and sweeps once more for mail delivered
 * in between.
 */
export async function saveTagEdit(
  client: IJMAPClient | null,
  oldId: string,
  next: KeywordDefinition,
): Promise<RenameTagOutcome> {
  const { fetchTagCounts } = useEmailStore.getState();
  const idChanged = oldId !== next.id;

  if (!idChanged || !client) {
    return { ok: updateOwnTag(oldId, { label: next.label, color: next.color }) };
  }

  const oldJmapKeyword = `${KEYWORD_PREFIX}${oldId}`;
  const newJmapKeyword = `${KEYWORD_PREFIX}${next.id}`;
  const login = useAuthStore.getState().activeAccountId ?? undefined;
  const outcome: RenameTagOutcome = { ok: true };

  // Before a message changes: afterwards the tag would have no name, and as long as
  // the organisation's word isn't there nobody knows whether this one can be saved.
  if (!tagPolicy(login).settled) return { ok: false, migrationFailed: true };
  if (!hasRoomForTags(withTag(oldId, next), login)) return { ok: false };

  try {
    const migration = await client.migrateKeyword(oldJmapKeyword, newJmapKeyword);
    updateOwnTag(oldId, next, login);
    const emailState = useEmailStore.getState();
    if (emailState.selectedKeyword === oldId && !emailState.selectedKeywordAccountId) {
      useEmailStore.setState({ selectedKeyword: next.id });
    }
    if (migration.refused === 0) {
      replaceKeywordOnLoadedMail(client, login, oldJmapKeyword, newJmapKeyword);
    } else {
      outcome.partialMigration = true;
      if ((useAuthStore.getState().activeAccountId ?? undefined) === login) {
        void useEmailStore.getState().refreshCurrentMailbox?.(client);
      }
    }
    fetchTagCounts(client);
  } catch (error) {
    console.error("Failed to migrate keyword:", error);
    return { ok: false, migrationFailed: true };
  }

  let rewroteFilters = false;
  try {
    const result = await useFilterStore.getState().renameKeywordInFilters(client, oldId, next.id);
    rewroteFilters = result.changed > 0;
    if (result.unhandled > 0) outcome.filtersFailed = true;
  } catch (error) {
    console.error("Failed to migrate keyword in filters:", error);
    outcome.filtersFailed = true;
  }

  if (rewroteFilters) {
    try {
      const sweep = await client.migrateKeyword(oldJmapKeyword, newJmapKeyword);
      if (sweep && sweep.refused === 0) {
        replaceKeywordOnLoadedMail(client, login, oldJmapKeyword, newJmapKeyword);
      } else if (sweep && sweep.refused > 0) {
        outcome.partialMigration = true;
        if ((useAuthStore.getState().activeAccountId ?? undefined) === login) {
          void useEmailStore.getState().refreshCurrentMailbox?.(client);
        }
      }
      fetchTagCounts(client);
    } catch (error) {
      console.error("Failed to sweep up mail tagged during the rename:", error);
      outcome.sweepFailed = true;
    }
  }

  return outcome;
}

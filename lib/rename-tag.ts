import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { KEYWORD_PREFIX } from "@/lib/thread-utils";
import { useEmailStore } from "@/stores/email-store";
import { useFilterStore } from "@/stores/filter-store";
import type { KeywordDefinition } from "@/stores/settings-keywords";
import { useSettingsStore } from "@/stores/settings-store";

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
  const { updateKeyword, renameKeyword } = useSettingsStore.getState();
  const { fetchTagCounts } = useEmailStore.getState();
  const idChanged = oldId !== next.id;

  if (!idChanged || !client) {
    updateKeyword(oldId, { label: next.label, color: next.color });
    return { ok: true };
  }

  const oldJmapKeyword = `${KEYWORD_PREFIX}${oldId}`;
  const newJmapKeyword = `${KEYWORD_PREFIX}${next.id}`;
  const outcome: RenameTagOutcome = { ok: true };

  try {
    const migration = await client.migrateKeyword(oldJmapKeyword, newJmapKeyword);
    renameKeyword(oldId, next);
    const emailState = useEmailStore.getState();
    if (emailState.selectedKeyword === oldId && !emailState.selectedKeywordAccountId) {
      useEmailStore.setState({ selectedKeyword: next.id });
    }
    fetchTagCounts(client);
    if (migration.refused > 0) outcome.partialMigration = true;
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
      fetchTagCounts(client);
      if (sweep && sweep.refused > 0) outcome.partialMigration = true;
    } catch (error) {
      console.error("Failed to sweep up mail tagged during the rename:", error);
      outcome.sweepFailed = true;
    }
  }

  return outcome;
}

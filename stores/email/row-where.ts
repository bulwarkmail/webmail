import type { Email } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { isFilterEmpty } from "@/lib/jmap/search-utils";
import { listFolderRole, rowSelection, type RowAction, type RowWhere } from "@/lib/conversation-row";
import { useSettingsStore } from "@/stores/settings-store";
import { viewedFolder } from "@/stores/email/deletes";
import { inAccountFolder, resolveActionMailboxes, resolveEmailActionContext } from "@/stores/email/routing";
import { resolveSelectedEmails } from "@/stores/email/source-batches";
import { emailKeyFor, threadKeyFor } from "@/lib/thread-utils";
import type { StoreGet } from "@/stores/email/types";

/**
 * Where the list's rows are, as rowMessages takes it: the folder the list
 * shows (none for a tag view or a search across folders, listFolderRole),
 * and whether a message is in its own account's Sent or Drafts.
 */
export function listRowWhere(get: StoreGet, client: IJMAPClient | null): RowWhere {
  const state = get();
  const mailboxes = resolveActionMailboxes(get);
  const viewed = viewedFolder(mailboxes, state);
  const searching = !!state.searchQuery?.trim() || (!!state.searchFilters && !isFilterEmpty(state.searchFilters));
  const inRole = (email: Email, role: string): boolean => {
    if (!client) return false;
    try {
      return resolveEmailActionContext(get, email, client).mailboxes.some((folder) => folder.role === role && inAccountFolder(email, folder));
    } catch {
      return false;
    }
  };
  return {
    folderRole: state.selectedKeyword ? null : listFolderRole({
      viewedRole: viewed?.role, searching, searchMailboxId: state.searchMailboxId,
      roleOf: (id) => mailboxes.find((m) => m.id === id)?.role,
    }),
    inSent: (email) => inRole(email, 'sent'),
    inDrafts: (email) => inRole(email, 'drafts'),
  };
}

/**
 * The ticked messages a selection-bar action (or a drag of the selection)
 * takes: ticked conversation rows as their row's own action would
 * (rowSelection). A list without conversation rows takes every tick.
 */
export function listSelectionFor(get: StoreGet, client: IJMAPClient | null, action: RowAction, selected?: ReadonlySet<string>): Set<string> {
  const state = get();
  const ticks = selected ?? state.selectedEmailKeys;
  if (useSettingsStore.getState().disableThreading || state.isScheduledView) return new Set(ticks);
  return rowSelection(ticks, state.emails, action, listRowWhere(get, client));
}

/** Whether the ticks hold a whole conversation row of the list (listSelectionFor may take less of it). */
export function ticksConversation(get: StoreGet, selected: ReadonlySet<string>): boolean {
  const state = get();
  if (useSettingsStore.getState().disableThreading || state.isScheduledView) return false;
  const rows = new Map<string, string[]>();
  for (const email of state.emails) {
    const key = threadKeyFor(email);
    rows.set(key, [...(rows.get(key) ?? []), emailKeyFor(email)]);
  }
  return [...rows.values()].some((keys) => keys.length > 1 && keys.every((key) => selected.has(key)));
}

/**
 * For a store action on the ticks: the keys it may take when the conversation
 * rule leaves some ticked messages out (listSelectionFor), else undefined
 * (all of them).
 */
export function ruleKeys(get: StoreGet, client: IJMAPClient | null, action: RowAction): Set<string> | undefined {
  const ticks = get().selectedEmailKeys;
  const keys = listSelectionFor(get, client, action, ticks);
  return keys.size === ticks.size ? undefined : keys;
}

/** The ticked messages `action` takes (listSelectionFor), as messages. */
export function ruleSelection(get: StoreGet, client: IJMAPClient | null, action: RowAction): Email[] {
  return resolveSelectedEmails({ ...get(), selectedEmailKeys: listSelectionFor(get, client, action) });
}

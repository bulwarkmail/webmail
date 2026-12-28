import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useAuthStore } from '@/stores/auth-store';
import { useFilterStore } from '@/stores/filter-store';

/** Lets an open Settings > Filters page show a change when it holds this account. */
export function refreshFilterStore(client: IJMAPClient, accountId: string): void {
  const filters = useFilterStore.getState();
  if (useAuthStore.getState().client === client && filters.selectedAccountId === accountId) {
    void filters.fetchFilters(client, accountId);
  }
}

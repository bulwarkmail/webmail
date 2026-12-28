import type { SearchFilters } from '@/lib/jmap/search-utils';
import { useAuthStore } from '@/stores/auth-store';
import type { StoreGet } from '@/stores/email/types';

/**
 * The filters as they may go to the server that is asked. "Contact" of the quick filter
 * holds the addresses of one login's contacts: they go to that login's server and to no
 * other, also when the filter is pinned and another account or all of them are opened.
 */
export function askedFilters(get: StoreGet, filters: SearchFilters): SearchFilters {
  const { quick } = filters;
  if (!quick?.contacts) return filters;
  const { isUnifiedView, crossView, viewingAccountId } = get();
  const login = isUnifiedView || crossView ? null : viewingAccountId ?? useAuthStore.getState().activeAccountId;
  return login !== null && quick.contactsLogin === login ? filters : { ...filters, quick: { ...quick, contacts: undefined, contactsLogin: undefined } };
}

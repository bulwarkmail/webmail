import type { SearchFilters } from '@/lib/jmap/search-utils';
import { pickedTagsOf } from '@/lib/known-tag-ids';
import { useAuthStore } from '@/stores/auth-store';
import type { StoreGet } from '@/stores/email/types';

/**
 * The filters as they may go to the server that is asked. "Contact" of the quick filter
 * holds the addresses of one login's contacts: they go to that login's server and to no
 * other, also when the filter is pinned and another account or all of them are opened.
 * Of the picked tags only the ones of the login in view count; a list over several
 * accounts asks all of them for each, as for a word.
 */
export function askedFilters(get: StoreGet, filters: SearchFilters): SearchFilters {
  const { quick } = filters;
  if (!quick?.contacts && !quick?.tags?.ids) return filters;
  const { isUnifiedView, crossView, viewingAccountId } = get();
  const login = isUnifiedView || crossView ? null : viewingAccountId ?? useAuthStore.getState().activeAccountId;
  let asked = quick;
  if (asked.contacts && (login === null || asked.contactsLogin !== login)) asked = { ...asked, contacts: undefined, contactsLogin: undefined };
  if (asked.tags && !isUnifiedView && !crossView) {
    const ids = pickedTagsOf(asked.tags.ids, login);
    if (ids !== asked.tags.ids) asked = { ...asked, tags: { ...asked.tags, ids } };
  }
  return asked === quick ? filters : { ...filters, quick: asked };
}

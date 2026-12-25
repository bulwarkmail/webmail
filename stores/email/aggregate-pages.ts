import type { CrossView, UnifiedMailboxRole } from "@/lib/jmap/types";
import { buildJMAPFilter, isFilterEmpty, type SearchFilters } from "@/lib/jmap/search-utils";
import { knownTagIds } from "@/lib/known-tag-ids";
import {
  advancedSearchCrossViewEmails, advancedSearchUnifiedEmails, fetchCrossViewEmails, fetchUnifiedEmails,
  searchCrossViewEmails, searchUnifiedEmails,
  type FanOutPosition, type UnifiedAccountClient, type UnifiedFetchResult,
} from "@/lib/unified-mailbox";
import { getMessageListOrderFor } from "@/stores/settings-store";
import { unifiedTeamFilterFor } from "@/stores/email/folder-list";
import { getEffectiveTimeZone } from "@/lib/timezone";

/** The unified or cross view on screen and the search running in it. */
interface AggregateView {
  crossView: CrossView | null;
  unifiedRole: UnifiedMailboxRole | null;
  searchQuery: string;
  searchFilters: SearchFilters;
}

/**
 * A page of the unified view (`unifiedRole`) or cross view (`crossView`, which
 * wins when both are set) over `accounts`: the advanced search when filters
 * are set, else the quick search, else the view's own mail in its list order.
 */
export function loadAggregatePage(
  accounts: UnifiedAccountClient[],
  view: AggregateView,
  emailsPerPage: number,
  position: FanOutPosition,
): Promise<UnifiedFetchResult> {
  const { crossView, unifiedRole, searchQuery, searchFilters } = view;
  const hasFilters = !isFilterEmpty(searchFilters);
  const teamFilter = unifiedTeamFilterFor();
  if (crossView) {
    if (hasFilters) {
      return advancedSearchCrossViewEmails(accounts, crossView, buildJMAPFilter(searchQuery, searchFilters, undefined, knownTagIds(), getEffectiveTimeZone()), emailsPerPage, position);
    }
    if (searchQuery) {
      return searchCrossViewEmails(accounts, crossView, searchQuery, emailsPerPage, position);
    }
    return teamFilter
      ? fetchCrossViewEmails(accounts, crossView, emailsPerPage, position, teamFilter)
      : fetchCrossViewEmails(accounts, crossView, emailsPerPage, position);
  }
  const role = unifiedRole!;
  if (hasFilters) {
    return advancedSearchUnifiedEmails(
      accounts,
      role,
      (mailboxId) => buildJMAPFilter(searchQuery, searchFilters, mailboxId, knownTagIds(), getEffectiveTimeZone()),
      emailsPerPage,
      position,
    );
  }
  if (searchQuery) {
    return searchUnifiedEmails(accounts, role, searchQuery, emailsPerPage, position);
  }
  const order = getMessageListOrderFor(role);
  return teamFilter
    ? fetchUnifiedEmails(accounts, role, emailsPerPage, position, order, teamFilter)
    : fetchUnifiedEmails(accounts, role, emailsPerPage, position, order);
}

import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SEARCH_FILTERS, type SearchFilters } from '@/lib/jmap/search-utils';
import { useAuthStore } from '../auth-store';
import { useEmailStore } from '../email-store';
import { askedFilters } from '../email/asked-filters';

// The quick filter's "Contact" sends addresses to the server as conditions: one login's
// address book must not reach another login's server.
describe('the contacts in a search', () => {
  const filters: SearchFilters = { ...DEFAULT_SEARCH_FILTERS, quick: { unread: true, pinned: true, contacts: ['ann@a.example'], contactsLogin: 'login-a' } };
  const asked = () => askedFilters(useEmailStore.getState, filters).quick;

  beforeEach(() => {
    useAuthStore.setState({ activeAccountId: 'login-a' });
    useEmailStore.setState({ viewingAccountId: null, isUnifiedView: false, crossView: null });
  });

  it('go to the server of the login they belong to', () => {
    expect(asked()?.contacts).toEqual(['ann@a.example']);
  });

  it('go to no other, and the rest of the filter stays', () => {
    useEmailStore.setState({ viewingAccountId: 'login-b' });
    expect(asked()).toMatchObject({ unread: true, contacts: undefined });
    useEmailStore.setState({ viewingAccountId: null });
    useAuthStore.setState({ activeAccountId: 'login-b' });
    expect(asked()?.contacts).toBeUndefined();
  });

  it('stay out of a list over several accounts', () => {
    useEmailStore.setState({ isUnifiedView: true });
    expect(asked()?.contacts).toBeUndefined();
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SEARCH_FILTERS, type SearchFilters } from '@/lib/jmap/search-utils';
import { useAuthStore } from '../auth-store';
import { useEmailStore } from '../email-store';
import { resetSharedTags, useSharedTagsStore } from '../shared-tags-store';
import { askedFilters } from '../email/asked-filters';

// The quick filter's "Contact" sends addresses to the server as conditions: one login's
// address book must not reach another login's server.
describe('the picked tags in a search', () => {
  const asked = (ids: string[]) => askedFilters(useEmailStore.getState, { ...DEFAULT_SEARCH_FILTERS, quick: { pinned: true, tags: { ids, match: 'any' } } }).quick?.tags;
  const own = (id: string) => ({
    status: 'ready' as const, tags: [{ id, label: id, color: 'red' }], stored: { entries: {}, extra: {}, patchable: true },
    pending: [], discovered: {}, loadedAt: 1, discoveredAt: 1, readFailedAt: null,
  });
  beforeEach(() => {
    useAuthStore.setState({ activeAccountId: 'login-a' });
    useEmailStore.setState({ viewingAccountId: null, isUnifiedView: false, crossView: null });
    useSharedTagsStore.setState({ entries: { 'login-a|': own('secret'), 'login-b|': own('club') } });
  });
  afterEach(() => resetSharedTags());

  it('are the ones the login in view has, and any of its own when it has none of them', () => {
    expect(asked(['secret'])).toEqual({ ids: ['secret'], match: 'any' });
    useEmailStore.setState({ viewingAccountId: 'login-b' });
    expect(asked(['secret', 'Club'])).toEqual({ ids: ['Club'], match: 'any' });
    expect(asked(['secret'])).toEqual({ ids: undefined, match: 'any' });
  });

  it('are all of them in a list over several accounts', () => {
    useEmailStore.setState({ isUnifiedView: true });
    expect(asked(['secret', 'club'])?.ids).toEqual(['secret', 'club']);
  });
});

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

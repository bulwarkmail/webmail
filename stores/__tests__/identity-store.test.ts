import { describe, it, expect, beforeEach } from 'vitest';
import { useIdentityStore } from '../identity-store';
import type { Identity } from '@/lib/jmap/types';

const makeIdentity = (overrides: Partial<Identity> = {}): Identity => ({
  id: 'id-1',
  name: 'Test User',
  email: 'test@example.com',
  mayDelete: true,
  ...overrides,
});

const store = () => useIdentityStore.getState();

describe('identity-store', () => {
  beforeEach(() => {
    useIdentityStore.setState({
      identities: [],
      selectedIdentityId: null,
      isLoading: false,
      error: null,
      subAddress: { recentTags: [], tagSuggestions: {} },
    });
  });

  it('updates only the matching identity', () => {
    store().setIdentities([makeIdentity({ id: 'id-1', name: 'First' }), makeIdentity({ id: 'id-2', name: 'Second' })]);
    store().updateIdentityLocal('id-1', { name: 'Updated' });
    expect(store().identities.map((i) => i.name)).toEqual(['Updated', 'Second']);
  });

  describe('removeIdentity', () => {
    it('removes the identity and keeps the selection of another one', () => {
      store().setIdentities([makeIdentity({ id: 'id-1' }), makeIdentity({ id: 'id-2' })]);
      store().selectIdentity('id-1');
      store().removeIdentity('id-2');
      expect(store().identities.map((i) => i.id)).toEqual(['id-1']);
      expect(store().selectedIdentityId).toBe('id-1');
    });

    it('clears the selection when the selected identity goes', () => {
      store().setIdentities([makeIdentity({ id: 'id-1' })]);
      store().selectIdentity('id-1');
      store().removeIdentity('id-1');
      expect(store().selectedIdentityId).toBeNull();
    });
  });

  it('keeps the sub-address tags when the identities are cleared', () => {
    store().addRecentTag('shopping');
    store().clearIdentities();
    expect(store().subAddress.recentTags).toContain('shopping');
  });

  describe('recent sub-address tags', () => {
    it('moves a tag used again to the front instead of listing it twice', () => {
      store().addRecentTag('a');
      store().addRecentTag('b');
      store().addRecentTag('a');
      expect(store().subAddress.recentTags).toEqual(['a', 'b']);
    });

    it('keeps the 10 newest, newest first', () => {
      for (let i = 0; i < 15; i++) store().addRecentTag(`tag-${i}`);
      expect(store().subAddress.recentTags).toHaveLength(10);
      expect(store().subAddress.recentTags[0]).toBe('tag-14');
    });
  });

  describe('tag suggestions', () => {
    it('does not repeat a suggestion', () => {
      store().addTagSuggestion('example.com', 'promo');
      store().addTagSuggestion('example.com', 'promo');
      expect(store().getTagSuggestionsForDomain('example.com')).toEqual(['promo']);
    });

    it('keeps at most 5 per domain', () => {
      for (let i = 0; i < 8; i++) store().addTagSuggestion('example.com', `tag-${i}`);
      expect(store().subAddress.tagSuggestions['example.com']).toHaveLength(5);
    });

    it('keeps them per domain, and has none for an unknown one', () => {
      store().addTagSuggestion('a.com', 'tag-a');
      store().addTagSuggestion('b.com', 'tag-b');
      expect(store().subAddress.tagSuggestions['a.com']).toEqual(['tag-a']);
      expect(store().subAddress.tagSuggestions['b.com']).toEqual(['tag-b']);
      expect(store().getTagSuggestionsForDomain('unknown.com')).toEqual([]);
    });
  });

  it('persists only the sub-address state', () => {
    const { partialize } = (useIdentityStore as unknown as { persist: { getOptions: () => { partialize: (state: Record<string, unknown>) => Record<string, unknown> } } }).persist.getOptions();
    const persisted = partialize({
      identities: [makeIdentity()],
      selectedIdentityId: 'id-1',
      isLoading: true,
      error: 'err',
      subAddress: { recentTags: ['a'], tagSuggestions: {} },
    });
    expect(persisted).toEqual({ subAddress: { recentTags: ['a'], tagSuggestions: {} } });
  });
});

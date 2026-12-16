/**
 * Keyword badges a plugin declared last time are kept for the account signed
 * in: another account gets none of them, and signing out removes them.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { rememberedKeywordBadgesOf, setKeywordBadges } from '../plugin-sandbox/keyword-badges';
import { clearPluginStorageForAccount } from '../plugin-sandbox/storage-scope';
import { KEYWORD_BADGES_PREFIX } from '../plugin-sandbox/host-keys';
import { useAccountStore } from '@/stores/account-store';

const plugin = { id: 'tags', version: '1.0.0', bundleHash: 'h1' };
const BADGE = { keyword: '$project-apollo', label: 'Apollo (Anna)', tone: 'neutral' as const };

beforeEach(() => {
  localStorage.clear();
  useAccountStore.setState({ activeAccountId: 'acc-1' });
});

describe('remembered keyword badges', () => {
  it('are drawn again for the same account', () => {
    setKeywordBadges(plugin, [BADGE]);
    expect(rememberedKeywordBadgesOf(plugin).map((b) => b.label)).toEqual(['Apollo (Anna)']);
  });

  it('are not shown to another account at this browser', () => {
    setKeywordBadges(plugin, [BADGE]);
    useAccountStore.setState({ activeAccountId: 'acc-2' });
    expect(rememberedKeywordBadgesOf(plugin)).toEqual([]);
  });

  it('go when the account signs out', () => {
    setKeywordBadges(plugin, [BADGE]);
    clearPluginStorageForAccount('acc-1');
    expect(rememberedKeywordBadgesOf(plugin)).toEqual([]);
    expect(Object.keys(localStorage).filter((k) => k.includes('tags'))).toEqual([]);
  });

  it('drop the record kept for everyone before', () => {
    localStorage.setItem(KEYWORD_BADGES_PREFIX + 'tags', JSON.stringify({ hash: 'h1', badges: [BADGE] }));
    expect(rememberedKeywordBadgesOf(plugin)).toEqual([]);
    expect(localStorage.getItem(KEYWORD_BADGES_PREFIX + 'tags')).toBeNull();
  });
});

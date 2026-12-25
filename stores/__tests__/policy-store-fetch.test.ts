import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', () => ({ apiFetch: fetchMock }));

import { POLICY_CACHE_KEY, usePolicyStore, whenPolicySettled } from '@/stores/policy-store';
import { useSettingsStore } from '@/stores/settings-store';
import { adminPolicyReleasePatch } from '@/stores/settings-policy';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { policySubjectForClient } from '@/lib/admin/policy-subject';

// What one block leaves behind (the cached policy, a signed-in marker) must
// not reach the next.
beforeEach(() => {
  localStorage.clear();
});

describe('when the policy fetch fails', () => {
  // A failed policy fetch must not lift the organisation's locks: a refetch
  // keeps what the server sent, and a fresh start without the server uses the
  // last policy this browser saw instead of the defaults.

  const LOCKED = {
    ...DEFAULT_POLICY,
    restrictions: { externalContentPolicy: { locked: true, value: 'block' } },
  };

  const ok = (policy: object) => new Response(JSON.stringify(policy));
  const locked = () => usePolicyStore.getState().isSettingLocked('externalContentPolicy');

  beforeEach(() => {
    fetchMock.mockReset();
    localStorage.clear();
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY }, rawPolicy: { ...DEFAULT_POLICY }, loaded: false, fetching: false, source: 'none', partial: false });
  });

  describe('policy fetch failures', () => {
    it('keeps the server policy when a later fetch fails', async () => {
      fetchMock.mockResolvedValueOnce(ok(LOCKED));
      await usePolicyStore.getState().fetchPolicy();
      expect(locked()).toBe(true);

      fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await usePolicyStore.getState().fetchPolicy();
      expect(locked()).toBe(true);

      fetchMock.mockResolvedValueOnce(new Response('oops', { status: 502 }));
      await usePolicyStore.getState().fetchPolicy();
      expect(locked()).toBe(true);
      expect(usePolicyStore.getState().source).toBe('server');
    });

    it('starts from the last policy this browser saw when the server is out of reach', async () => {
      fetchMock.mockResolvedValueOnce(ok(LOCKED));
      await usePolicyStore.getState().fetchPolicy();
      expect(localStorage.getItem(POLICY_CACHE_KEY)).toContain('externalContentPolicy');

      // A new page load: nothing in memory, no network.
      usePolicyStore.setState({ policy: { ...DEFAULT_POLICY }, rawPolicy: { ...DEFAULT_POLICY }, loaded: false, source: 'none' });
      fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await usePolicyStore.getState().fetchPolicy();
      expect(usePolicyStore.getState().source).toBe('cache');
      expect(locked()).toBe(true);
    });

    it('uses the defaults only when no policy was ever fetched', async () => {
      fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await usePolicyStore.getState().fetchPolicy();
      expect(usePolicyStore.getState().source).toBe('fallback');
      expect(usePolicyStore.getState().loaded).toBe(true);
      expect(locked()).toBe(false);
    });

    it("doesn't keep the public part a signed-out page gets", async () => {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(DEFAULT_POLICY), { headers: { 'X-Bulwark-Policy-Scope': 'public' } }));
      await usePolicyStore.getState().fetchPolicy();
      expect(localStorage.getItem(POLICY_CACHE_KEY)).toBeNull();
    });
  });

  describe('whenPolicySettled', () => {
    it('waits for the first fetch, then resolves', async () => {
      let release!: (r: Response) => void;
      fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => { release = resolve; }));
      const fetching = usePolicyStore.getState().fetchPolicy();
      let settled = false;
      const wait = whenPolicySettled(5000).then(() => { settled = true; });
      await Promise.resolve();
      expect(settled).toBe(false);
      release(ok(LOCKED));
      await fetching;
      await wait;
      expect(settled).toBe(true);
    });

    it('gives up after its timeout', async () => {
      fetchMock.mockReturnValueOnce(new Promise<Response>(() => {}));
      void usePolicyStore.getState().fetchPolicy();
      const started = Date.now();
      await whenPolicySettled(50);
      expect(Date.now() - started).toBeGreaterThanOrEqual(40);
    });
  });
});

describe('the public part of the policy', () => {
  // Before signing in the server answers with the public part of the policy;
  // the store has to fetch the rest once a session exists.

  function answer(policy: object, scope?: string) {
    return new Response(JSON.stringify(policy), {
      headers: scope ? { 'X-Bulwark-Policy-Scope': scope } : {},
    });
  }

  beforeEach(() => {
    fetchMock.mockReset();
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY }, loaded: false, fetching: false, partial: false });
  });

  describe('a public answer to a page that is signed in', () => {
    const FULL = { ...DEFAULT_POLICY, organisation: { devices: { noOffline: true } } };

    afterEach(() => localStorage.removeItem('auth-storage'));

    it('doesn\'t replace the whole policy it has: the public part has no caps', async () => {
      localStorage.setItem('auth-storage', JSON.stringify({ state: { isAuthenticated: true } }));
      fetchMock.mockResolvedValueOnce(answer(FULL));
      await usePolicyStore.getState().fetchPolicy();
      expect(usePolicyStore.getState().policy.organisation?.devices.noOffline).toBe(true);

      fetchMock.mockResolvedValueOnce(answer({ ...DEFAULT_POLICY }, 'public'));
      await usePolicyStore.getState().fetchPolicy();
      expect(usePolicyStore.getState().partial).toBe(false);
      expect(usePolicyStore.getState().policy.organisation?.devices.noOffline).toBe(true);
    });

    it('does once nobody is signed in', async () => {
      fetchMock.mockResolvedValueOnce(answer(FULL));
      await usePolicyStore.getState().fetchPolicy();
      fetchMock.mockResolvedValueOnce(answer({ ...DEFAULT_POLICY }, 'public'));
      await usePolicyStore.getState().fetchPolicy();
      expect(usePolicyStore.getState().partial).toBe(true);
      expect(usePolicyStore.getState().policy.organisation?.devices.noOffline).toBeFalsy();
    });
  });

  describe('policy store', () => {
    it('fetches the full policy after signing in when only the public part was loaded', async () => {
      fetchMock.mockResolvedValueOnce(answer({ ...DEFAULT_POLICY }, 'public'));
      await usePolicyStore.getState().fetchPolicy();
      expect(usePolicyStore.getState().partial).toBe(true);

      const apps = [{ id: 'wiki', name: 'Wiki', url: 'https://wiki.example' }];
      fetchMock.mockResolvedValueOnce(answer({ ...DEFAULT_POLICY, defaultSidebarApps: apps }));
      await usePolicyStore.getState().refreshIfPartial();
      expect(usePolicyStore.getState().partial).toBe(false);
      expect(usePolicyStore.getState().policy.defaultSidebarApps).toEqual(apps);

      await usePolicyStore.getState().refreshIfPartial();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('lets the later fetch win when the public answer arrives last', async () => {
      let releasePublic!: (r: Response) => void;
      fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { releasePublic = resolve; }));
      const early = usePolicyStore.getState().fetchPolicy();

      fetchMock.mockResolvedValueOnce(answer({ ...DEFAULT_POLICY, forceEnabledPlugins: ['quick-notes'] }));
      await usePolicyStore.getState().refreshIfPartial();

      releasePublic(answer({ ...DEFAULT_POLICY }, 'public'));
      await early;
      expect(usePolicyStore.getState().partial).toBe(false);
      expect(usePolicyStore.getState().policy.forceEnabledPlugins).toEqual(['quick-notes']);
    });
  });
});

describe('a refetch', () => {
  // Open tabs fetch the policy again every 15 minutes (hooks/use-policy-refresh.ts).
  // A refetch that brings nothing new keeps the resolved objects, so the
  // components and effects that read the policy don't run again; a changed
  // policy lands as before.

  const withText = (text: string) => ({
    ...DEFAULT_POLICY,
    organisation: { announcement: { id: 'a', text: { en: text } } },
  });
  const ok = (policy: object) => new Response(JSON.stringify(policy));

  beforeEach(() => {
    fetchMock.mockReset();
    localStorage.clear();
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY }, rawPolicy: { ...DEFAULT_POLICY }, loaded: false, fetching: false, source: 'none', partial: false });
  });

  describe('policy refetch', () => {
    it('keeps the same policy object when nothing changed', async () => {
      fetchMock.mockResolvedValueOnce(ok(withText('one')));
      await usePolicyStore.getState().fetchPolicy();
      const first = usePolicyStore.getState().policy;

      fetchMock.mockResolvedValueOnce(ok(withText('one')));
      await usePolicyStore.getState().fetchPolicy();
      expect(usePolicyStore.getState().policy).toBe(first);
    });

    it('takes a changed policy', async () => {
      fetchMock.mockResolvedValueOnce(ok(withText('one')));
      await usePolicyStore.getState().fetchPolicy();

      fetchMock.mockResolvedValueOnce(ok(withText('two')));
      await usePolicyStore.getState().fetchPolicy();
      expect(usePolicyStore.getState().policy.organisation?.announcement.text).toEqual({ en: 'two' });
    });
  });
});

describe('scopes', () => {
  // The effective policy follows the active account: its domain and group
  // scopes are applied on top of the fetched policy, and switching accounts
  // re-resolves it. Settings an earlier account's scope imposed go back to the
  // default when the next account has no such scope.

  const POLICY = {
    ...DEFAULT_POLICY,
    scopes: [
      { id: 'two', label: 'Two', match: { domains: ['org-two.test'] }, policy: {
        features: { calendarEnabled: false },
        restrictions: { density: { locked: true, value: 'compact' } },
      } },
      { id: 'team', label: 'Team', match: { groups: ['org-team@example.org'] }, policy: {
        defaults: { showPreview: false },
        organisation: { session: { idleMinutes: 20 } },
      } },
    ],
  };

  beforeEach(async () => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(JSON.stringify(POLICY)));
    usePolicyStore.getState().setPolicySubject(null);
    await usePolicyStore.getState().fetchPolicy();
  });

  describe('policy store scopes', () => {
    it('resolves for the subject and again when it changes', () => {
      const store = usePolicyStore.getState();
      expect(store.isFeatureEnabled('calendarEnabled')).toBe(true);

      store.setPolicySubject({ email: 'org-dave@org-two.test', groups: [] });
      expect(usePolicyStore.getState().isFeatureEnabled('calendarEnabled')).toBe(false);
      expect(usePolicyStore.getState().isSettingLocked('density')).toBe(true);
      expect(usePolicyStore.getState().matchedScopes).toEqual(['two']);
      expect(usePolicyStore.getState().getPolicySource('restrictions.density')).toBe('two');

      store.setPolicySubject({ email: 'org-alice@example.org', groups: ['org-team@example.org'] });
      expect(usePolicyStore.getState().isFeatureEnabled('calendarEnabled')).toBe(true);
      expect(usePolicyStore.getState().isSettingLocked('density')).toBe(false);
      expect(usePolicyStore.getState().getOrganisation().session.idleMinutes).toBe(20);
    });

    it('keeps the subject across a refetch', async () => {
      usePolicyStore.getState().setPolicySubject({ email: 'org-dave@org-two.test', groups: [] });
      await usePolicyStore.getState().fetchPolicy();
      expect(usePolicyStore.getState().isFeatureEnabled('calendarEnabled')).toBe(false);
    });

    it('knows which domains the fetched scopes cover', async () => {
      expect(usePolicyStore.getState().coversAddress('x@anywhere.test')).toBe(true);
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(POLICY), { headers: { 'X-Bulwark-Policy-Domains': 'example.org' } }));
      await usePolicyStore.getState().fetchPolicy();
      expect(usePolicyStore.getState().coversAddress('org-alice@Example.org')).toBe(true);
      expect(usePolicyStore.getState().coversAddress('org-dave@org-two.test')).toBe(false);
    });

    it('resolves another account without switching to it', () => {
      usePolicyStore.getState().setPolicySubject({ email: 'org-carol@example.org', groups: [] });
      const other = usePolicyStore.getState().resolveFor({ email: 'org-bob@example.org', groups: ['org-team@example.org'] });
      expect(other.organisation?.session.idleMinutes).toBe(20);
      expect(usePolicyStore.getState().getOrganisation().session.idleMinutes).toBe(0);
    });

    it('puts a locked value back to the default once the next account has no lock', () => {
      usePolicyStore.getState().setPolicySubject({ email: 'org-dave@org-two.test', groups: [] });
      expect(useSettingsStore.getState().density).toBe('compact');
      usePolicyStore.getState().setPolicySubject({ email: 'org-carol@example.org', groups: [] });
      expect(useSettingsStore.getState().density).toBe('regular');
    });
  });

  describe('adminPolicyReleasePatch', () => {
    it('takes back what the old animationsEnabled key set', () => {
      const previous = { defaults: { animationsEnabled: false } } as never;
      expect(adminPolicyReleasePatch({ reduceMotion: 'on', explicitSettings: [] }, previous, {})).toEqual({ reduceMotion: 'system' });
      // The same under its new name is no release.
      expect(adminPolicyReleasePatch({ reduceMotion: 'on', explicitSettings: [] }, previous, { defaults: { reduceMotion: 'on' } } as never)).toEqual({});
    });

    it('leaves values the user chose, and values the next policy still imposes', () => {
      const previous = { defaults: { showPreview: false, density: 'compact' }, restrictions: {} };
      const state = { showPreview: false, density: 'compact', explicitSettings: ['density'] };
      expect(adminPolicyReleasePatch(state, previous, { defaults: {}, restrictions: {} })).toEqual({ showPreview: true });
      expect(adminPolicyReleasePatch(state, previous, { defaults: { showPreview: false }, restrictions: {} })).toEqual({});
      expect(adminPolicyReleasePatch({ ...state, showPreview: true }, previous, {})).toEqual({});
    });
  });

  describe('policySubjectForClient', () => {
    const client = (types: Record<string, string> | null) => ({
      getUsername: () => 'Org-Alice@Example.org',
      getSharedAccounts: () => [
        { id: 'ci', name: 'org-alice@example.org', isPrimary: true, capabilities: {} },
        { id: 'ch', name: 'org-team@example.org', isPrimary: false, capabilities: {} },
        { id: 'cj', name: 'org-bob@example.org', isPrimary: false, capabilities: {} },
      ] as never,
      getAccountInfo: (id: string) => ({ name: id, isPersonal: id === 'ci', isReadOnly: false, accountCapabilities: {} }),
      getPrincipalTypes: async () => types,
    });

    it('counts only group principals, not mailboxes another user shared', async () => {
      expect(await policySubjectForClient(client({ ch: 'group', cj: 'individual' })))
        .toEqual({ email: 'org-alice@example.org', groups: ['org-team@example.org'] });
    });

    it('falls back to every shared account when the server won\'t say', async () => {
      expect((await policySubjectForClient(client(null)))?.groups)
        .toEqual(['org-bob@example.org', 'org-team@example.org']);
    });
  });
});

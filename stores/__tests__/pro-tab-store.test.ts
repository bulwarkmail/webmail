import { beforeEach, describe, expect, it } from 'vitest';
import type { JMAPClient } from '@/lib/jmap/client';
import { useAuthStore } from '@/stores/auth-store';
import {
  useProTabStore,
  normalizeProTabState,
  registerProTabCloseInterceptor,
  type ProTab,
  type ProTabCoreState,
  type ProPaneId,
  type ProSearchTabData,
} from '@/stores/pro-tab-store';

const HOME_ID = 'home-mail';

function homeTab(): ProTab {
  return { id: HOME_ID, kind: 'mail', labelKey: 'mail', closeable: false, paneId: 'main' };
}

function emailTab(id: string, paneId: ProPaneId = 'main'): ProTab {
  return {
    id,
    kind: 'email',
    labelKey: '',
    title: id,
    closeable: true,
    paneId,
    emailData: { accountId: 'acc', emailId: `msg-${id}`, mailboxId: null, title: id },
  };
}

function appTab(id: string, kind: 'settings' | 'calendar' | 'contacts' | 'files', paneId: ProPaneId = 'main'): ProTab {
  return { id, kind, labelKey: kind, closeable: true, paneId };
}

function seed(state: Partial<ProTabCoreState> & { tabs: ProTab[] }) {
  const activeTabId = state.activeTabId ?? state.tabs.find((t) => t.paneId === 'main')?.id ?? HOME_ID;
  const activeSplitTabId = state.activeSplitTabId ?? state.tabs.find((t) => t.paneId === 'split')?.id ?? null;
  useProTabStore.setState({
    activeTabId,
    activeSplitTabId,
    focusedPaneId: 'main',
    splitOrientation: state.tabs.some((t) => t.paneId === 'split') ? 'vertical' : null,
    splitSide: 'right',
    loadedTabIds: state.tabs.map((t) => t.id),
    tabHistory: activeSplitTabId ? [activeTabId, activeSplitTabId] : [activeTabId],
    ...state,
  });
}

function reset() {
  seed({ tabs: [homeTab()] });
}

/** The invariants from the Pro shell contract (I1-I6). */
function assertInvariants(label = '') {
  const s = useProTabStore.getState();
  const main = s.tabs.filter((t) => t.paneId === 'main');
  const split = s.tabs.filter((t) => t.paneId === 'split');

  // I1: never empty.
  expect(s.tabs.length, `${label} I1`).toBeGreaterThan(0);
  // I4: main never empty.
  expect(main.length, `${label} I4`).toBeGreaterThan(0);
  // I3: active ids point into their panes.
  expect(main.some((t) => t.id === s.activeTabId), `${label} I3 main`).toBe(true);
  if (split.length === 0) {
    expect(s.activeSplitTabId, `${label} I2/I3 split`).toBeNull();
    expect(s.splitOrientation, `${label} I2 orientation`).toBeNull();
    // I5: focus can't sit on a nonexistent pane.
    expect(s.focusedPaneId, `${label} I5`).toBe('main');
  } else {
    expect(split.some((t) => t.id === s.activeSplitTabId), `${label} I3 split`).toBe(true);
    expect(s.splitOrientation, `${label} I2 orientation`).toBe('vertical');
  }
  // I6: loaded contains actives, and only existing tabs.
  expect(s.loadedTabIds, `${label} I6 active`).toContain(s.activeTabId);
  if (s.activeSplitTabId) {
    expect(s.loadedTabIds, `${label} I6 split active`).toContain(s.activeSplitTabId);
  }
  for (const id of s.loadedTabIds) {
    expect(s.tabs.some((t) => t.id === id), `${label} I6 ghost ${id}`).toBe(true);
  }
  // MRU history: deduplicated, only existing tabs, contains active tabs.
  const history = s.tabHistory ?? [];
  expect(new Set(history).size, `${label} history unique`).toBe(history.length);
  expect(history, `${label} history active`).toContain(s.activeTabId);
  if (s.activeSplitTabId) {
    expect(history, `${label} history split active`).toContain(s.activeSplitTabId);
  }
  for (const id of history) {
    expect(s.tabs.some((t) => t.id === id), `${label} history ghost ${id}`).toBe(true);
  }
}

beforeEach(reset);

describe('openTab', () => {
  it('creates an app tab in the focused pane and activates it', () => {
    const id = useProTabStore.getState().openTab('settings');
    const s = useProTabStore.getState();
    expect(s.tabs.find((t) => t.id === id)?.kind).toBe('settings');
    expect(s.activeTabId).toBe(id);
    expect(s.focusedPaneId).toBe('main');
    assertInvariants();
  });

  it('is a singleton across panes: re-opening focuses the existing tab instead of duplicating', () => {
    seed({ tabs: [homeTab(), appTab('set', 'settings', 'split')], focusedPaneId: 'main' });
    const id = useProTabStore.getState().openTab('settings');
    const s = useProTabStore.getState();
    expect(id).toBe('set');
    expect(s.tabs.filter((t) => t.kind === 'settings')).toHaveLength(1);
    // Focus follows the tab to its pane.
    expect(s.focusedPaneId).toBe('split');
    expect(s.activeSplitTabId).toBe('set');
    assertInvariants();
  });

  it('focused in split with settings open in main: focuses main instead of opening a second settings tab', () => {
    seed({
      tabs: [homeTab(), appTab('set', 'settings', 'main'), emailTab('e1', 'split')],
      focusedPaneId: 'split',
    });
    const id = useProTabStore.getState().openTab('settings');
    const s = useProTabStore.getState();
    expect(id).toBe('set');
    expect(s.tabs.filter((t) => t.kind === 'settings')).toHaveLength(1);
    expect(s.activeTabId).toBe('set');
    expect(s.focusedPaneId).toBe('main');
    assertInvariants();
  });

  it('opens new tabs into the focused pane when a split exists', () => {
    seed({ tabs: [homeTab(), emailTab('e1', 'split')], focusedPaneId: 'split' });
    const id = useProTabStore.getState().openTab('calendar');
    const s = useProTabStore.getState();
    expect(s.tabs.find((t) => t.id === id)?.paneId).toBe('split');
    expect(s.activeSplitTabId).toBe(id);
    assertInvariants();
  });
});

describe('openEmailTab', () => {
  const data = (n: number) => ({
    accountId: 'acc',
    emailId: `msg-${n}`,
    mailboxId: null,
    title: `Mail ${n}`,
  });

  it('opens in the focused pane by default', () => {
    const id = useProTabStore.getState().openEmailTab(data(1));
    const s = useProTabStore.getState();
    expect(s.tabs.find((t) => t.id === id)?.paneId).toBe('main');
    expect(s.activeTabId).toBe(id);
    assertInvariants();
  });

  it('focuses an already-open email instead of opening it twice', () => {
    seed({ tabs: [homeTab(), emailTab('e1', 'split')], focusedPaneId: 'main' });
    const existing = useProTabStore.getState().tabs.find((t) => t.id === 'e1')!;
    const id = useProTabStore.getState().openEmailTab({
      accountId: existing.emailData!.accountId,
      emailId: existing.emailData!.emailId,
      mailboxId: null,
      title: 'whatever',
    });
    const s = useProTabStore.getState();
    expect(id).toBe('e1');
    expect(s.activeSplitTabId).toBe('e1');
    expect(s.focusedPaneId).toBe('split');
    assertInvariants();
  });

  it.each([
    { firstAccountId: '', nextAccountId: 'primary' },
    { firstAccountId: 'primary', nextAccountId: '' },
  ])('focuses the same personal message when the openers spell its account differently ($firstAccountId → $nextAccountId)', ({
    firstAccountId, nextAccountId,
  }) => {
    const previous = useAuthStore.getState();
    const client = { getAccountId: () => 'primary' } as JMAPClient;
    useAuthStore.setState({ activeAccountId: 'login-a', client, getClientForAccount: () => undefined });
    try {
      const tab = { ...data(1), clientAccountId: 'login-a' };
      const s = useProTabStore.getState();
      const first = s.openEmailTab({ ...tab, accountId: firstAccountId }, { pane: 'split' });
      s.setActiveTab(HOME_ID);
      expect(s.openEmailTab({ ...tab, accountId: nextAccountId })).toBe(first);
      expect(useProTabStore.getState().activeSplitTabId).toBe(first);
      expect(useProTabStore.getState().focusedPaneId).toBe('split');
      expect(useProTabStore.getState().tabs.filter((t) => t.kind === 'email')).toHaveLength(1);
    } finally {
      useAuthStore.setState({
        activeAccountId: previous.activeAccountId,
        client: previous.client,
        getClientForAccount: previous.getClientForAccount,
      });
    }
  });

  it('uses the named login’s primary account without merging its shared namesake', () => {
    const previous = useAuthStore.getState();
    const active = { getAccountId: () => 'shared' } as JMAPClient;
    const background = { getAccountId: () => 'primary' } as JMAPClient;
    useAuthStore.setState({
      activeAccountId: 'login-a',
      client: active,
      getClientForAccount: (id) => id === 'login-b' ? background : undefined,
    });
    try {
      const tab = { ...data(1), clientAccountId: 'login-b' };
      const s = useProTabStore.getState();
      const own = s.openEmailTab({ ...tab, accountId: '' });
      const shared = s.openEmailTab({ ...tab, accountId: 'shared' });
      const otherLogin = s.openEmailTab({ ...tab, clientAccountId: 'login-a', accountId: '' });
      expect(shared).not.toBe(own);
      expect(otherLogin).not.toBe(own);
      expect(s.openEmailTab({ ...tab, accountId: 'primary' })).toBe(own);
      expect(useProTabStore.getState().tabs.filter((t) => t.kind === 'email')).toHaveLength(3);
    } finally {
      useAuthStore.setState({
        activeAccountId: previous.activeAccountId,
        client: previous.client,
        getClientForAccount: previous.getClientForAccount,
      });
    }
  });

  // userb is account `e` on the 0.16.23 and the 1.0 test server, and message
  // ids repeat across both: the same id and account on two logins are two
  // messages.
  it('opens the same id and account of another login in a tab of its own', () => {
    const open = (clientAccountId: string) => useProTabStore.getState().openEmailTab({
      accountId: 'e', clientAccountId, emailId: 'eaaaaab', mailboxId: null, title: clientAccountId,
    });
    const first = open('userb@v016');
    const second = open('userb@v10');

    expect(second).not.toBe(first);
    expect(open('userb@v016')).toBe(first);
    assertInvariants();
  });

  it("pane: 'split' with no split creates one", () => {
    const id = useProTabStore.getState().openEmailTab(data(2), { pane: 'split' });
    const s = useProTabStore.getState();
    expect(s.tabs.find((t) => t.id === id)?.paneId).toBe('split');
    expect(s.splitOrientation).toBe('vertical');
    expect(s.activeSplitTabId).toBe(id);
    assertInvariants();
  });

  it('gives every message a tab of its own, and one that is open is gone to', () => {
    const first = useProTabStore.getState().openEmailTab(data(3), { pane: 'split' });
    const second = useProTabStore.getState().openEmailTab(data(4), { pane: 'split' });
    expect(second).not.toBe(first);
    expect(useProTabStore.getState().openEmailTab(data(3))).toBe(first);
    const s = useProTabStore.getState();
    expect(s.tabs.filter((t) => t.kind === 'email').map((t) => t.emailData?.emailId)).toEqual(['msg-3', 'msg-4']);
    expect(s.activeSplitTabId).toBe(first);
    assertInvariants();
  });

  it('opens behind the tab in front when asked to, at the end of the strip and not loaded', () => {
    const front = useProTabStore.getState().openEmailTab(data(3));
    const behind = useProTabStore.getState().openEmailTab(data(4), { background: true });
    const s = useProTabStore.getState();
    expect(s.activeTabId).toBe(front);
    expect(s.tabs.at(-1)?.id).toBe(behind);
    expect(s.loadedTabIds).not.toContain(behind);
    assertInvariants();
  });

  it('opens in front in a pane that has no other tab, also in the background', () => {
    const id = useProTabStore.getState().openEmailTab(data(3), { pane: 'split', background: true });
    expect(useProTabStore.getState().activeSplitTabId).toBe(id);
    assertInvariants();
  });

  it('leaves a message that is open where it is when asked behind, and brings it over when asked to the side', () => {
    const { openEmailTab, setActiveTab } = useProTabStore.getState();
    const mail = useProTabStore.getState().tabs[0].id;
    const open = openEmailTab(data(3), { background: true });
    expect(openEmailTab(data(3), { background: true })).toBe(open);
    expect(useProTabStore.getState().activeTabId).toBe(mail);
    expect(openEmailTab(data(3), { pane: 'split' })).toBe(open);
    expect(useProTabStore.getState()).toMatchObject({ activeTabId: mail, activeSplitTabId: open });
    setActiveTab(mail);
    expect(openEmailTab(data(3), { pane: 'main' })).toBe(open);
    expect(useProTabStore.getState().activeSplitTabId).toBe(open);
    assertInvariants();
  });
});

describe('openFolderTab', () => {
  const data = (n: number, accountId: string | null = null) => ({
    accountId,
    mailboxId: `mb-${n}`,
    title: `Folder ${n}`,
  });

  it('opens in the focused pane by default and activates the tab', () => {
    const id = useProTabStore.getState().openFolderTab(data(1));
    const s = useProTabStore.getState();
    const tab = s.tabs.find((t) => t.id === id)!;
    expect(tab.kind).toBe('folder');
    expect(tab.folderData?.mailboxId).toBe('mb-1');
    expect(tab.paneId).toBe('main');
    expect(s.activeTabId).toBe(id);
    assertInvariants();
  });

  it('focuses an already-open folder instead of opening it twice', () => {
    const first = useProTabStore.getState().openFolderTab(data(2), { pane: 'split' });
    useProTabStore.getState().setFocusedPane('main');
    const second = useProTabStore.getState().openFolderTab(data(2));
    const s = useProTabStore.getState();
    expect(second).toBe(first);
    expect(s.tabs.filter((t) => t.kind === 'folder')).toHaveLength(1);
    expect(s.activeSplitTabId).toBe(first);
    expect(s.focusedPaneId).toBe('split');
    assertInvariants();
  });

  it('the same mailbox id under different accounts opens separate tabs', () => {
    const a = useProTabStore.getState().openFolderTab(data(3, null));
    const b = useProTabStore.getState().openFolderTab(data(3, 'acc-2'));
    expect(b).not.toBe(a);
    expect(useProTabStore.getState().tabs.filter((t) => t.kind === 'folder')).toHaveLength(2);
    assertInvariants();
  });

  it("pane: 'split' with no split creates one", () => {
    const id = useProTabStore.getState().openFolderTab(data(4), { pane: 'split' });
    const s = useProTabStore.getState();
    expect(s.tabs.find((t) => t.id === id)?.paneId).toBe('split');
    expect(s.splitOrientation).toBe('vertical');
    expect(s.activeSplitTabId).toBe(id);
    assertInvariants();
  });
});

describe('closeTab', () => {
  it('activates a neighbour when the active tab closes without prior history', () => {
    seed({ tabs: [homeTab(), appTab('a', 'calendar'), appTab('b', 'contacts')], activeTabId: 'a' });
    useProTabStore.getState().closeTab('a');
    const s = useProTabStore.getState();
    expect(s.tabs.map((t) => t.id)).toEqual([HOME_ID, 'b']);
    expect(s.activeTabId).toBe('b');
    assertInvariants();
  });

  it('activates the most recently used tab when closing the active tab (#2155)', () => {
    const store = useProTabStore.getState();
    const cal = store.openTab('calendar');
    const contacts = store.openTab('contacts');
    const files = store.openTab('files');

    // Visit order: home -> cal -> contacts -> files -> cal -> files.
    store.setActiveTab(cal);
    store.setActiveTab(files);
    expect(useProTabStore.getState().tabHistory).toEqual([files, cal, contacts, HOME_ID]);

    // Closing active `files` returns to `cal` (MRU), not visual neighbour `contacts`.
    useProTabStore.getState().closeTab(files);
    expect(useProTabStore.getState().activeTabId).toBe(cal);
    expect(useProTabStore.getState().tabHistory).toEqual([cal, contacts, HOME_ID]);

    // Closing `cal` then returns to `contacts`, then `home-mail`.
    useProTabStore.getState().closeTab(cal);
    expect(useProTabStore.getState().activeTabId).toBe(contacts);
    useProTabStore.getState().closeTab(contacts);
    expect(useProTabStore.getState().activeTabId).toBe(HOME_ID);
    assertInvariants();
  });

  it('removes a closed inactive tab from MRU history without changing the active tab', () => {
    const store = useProTabStore.getState();
    const cal = store.openTab('calendar');
    const contacts = store.openTab('contacts');
    const files = store.openTab('files');

    store.setActiveTab(cal);
    store.setActiveTab(files);
    // Close inactive `cal` (which was next in MRU behind `files`).
    useProTabStore.getState().closeTab(cal);
    expect(useProTabStore.getState().activeTabId).toBe(files);
    expect(useProTabStore.getState().tabHistory).toEqual([files, contacts, HOME_ID]);

    // Closing `files` now falls back to `contacts`.
    useProTabStore.getState().closeTab(files);
    expect(useProTabStore.getState().activeTabId).toBe(contacts);
    assertInvariants();
  });

  it('tracks MRU per pane when closing the active tab in the split pane', () => {
    const store = useProTabStore.getState();
    const s1 = store.openEmailTab({ accountId: 'acc', emailId: 's1', mailboxId: null, title: 'S1' }, { pane: 'split' });
    const s2 = store.openEmailTab({ accountId: 'acc', emailId: 's2', mailboxId: null, title: 'S2' }, { pane: 'split' });
    const s3 = store.openEmailTab({ accountId: 'acc', emailId: 's3', mailboxId: null, title: 'S3' }, { pane: 'split' });

    // Visit s1 -> s3 in split pane; visual neighbour of s3 is s2, but MRU is s1.
    store.setActiveTab(s1);
    store.setActiveTab(s3);
    useProTabStore.getState().closeTab(s3);

    const s = useProTabStore.getState();
    expect(s.activeSplitTabId).toBe(s1);
    expect(s.tabs.some((t) => t.id === s2)).toBe(true);
    assertInvariants();
  });

  it('collapses the split when its last tab closes', () => {
    seed({ tabs: [homeTab(), emailTab('e1', 'split')], focusedPaneId: 'split' });
    useProTabStore.getState().closeTab('e1');
    const s = useProTabStore.getState();
    expect(s.splitOrientation).toBeNull();
    expect(s.activeSplitTabId).toBeNull();
    expect(s.focusedPaneId).toBe('main');
    assertInvariants();
  });

  it('puts Mail back to the others when it is closed alone on its side', () => {
    seed({ tabs: [appTab('a', 'calendar'), emailTab('e1'), { ...homeTab(), paneId: 'split' }], activeTabId: 'e1', activeSplitTabId: HOME_ID, focusedPaneId: 'split' });
    useProTabStore.setState({ closedTabs: [] });
    useProTabStore.getState().requestCloseTab(HOME_ID);
    const s = useProTabStore.getState();
    expect(s.tabs.map((t) => [t.id, t.paneId])).toEqual([[HOME_ID, 'main'], ['a', 'main'], ['e1', 'main']]);
    expect([s.activeTabId, s.activeSplitTabId, s.focusedPaneId]).toEqual(['e1', null, 'main']);
    expect(s.closedTabs).toEqual([]);
  });

  it('keeps Mail first in its strip', () => {
    seed({ tabs: [homeTab(), appTab('a', 'calendar'), appTab('b', 'contacts')] });
    useProTabStore.getState().reorderTab('b', HOME_ID, 'before');
    useProTabStore.getState().reorderTab(HOME_ID, 'a', 'after');
    expect(useProTabStore.getState().tabs.map((t) => t.id)).toEqual([HOME_ID, 'b', 'a']);
  });

  it('never closes the pinned home tab', () => {
    useProTabStore.getState().closeTab(HOME_ID);
    expect(useProTabStore.getState().tabs.some((t) => t.id === HOME_ID)).toBe(true);
    assertInvariants();
  });

});

describe('moveTabToPane', () => {
  it('creates a split on the requested side', () => {
    seed({ tabs: [homeTab(), appTab('cal', 'calendar')] });
    useProTabStore.getState().moveTabToPane('cal', 'split', { side: 'left' });
    const s = useProTabStore.getState();
    expect(s.tabs.find((t) => t.id === 'cal')?.paneId).toBe('split');
    expect(s.splitSide).toBe('left');
    expect(s.activeSplitTabId).toBe('cal');
    expect(s.focusedPaneId).toBe('split');
    assertInvariants();
  });

  it('keeps the persisted side when extending an existing split', () => {
    seed({ tabs: [homeTab(), appTab('cal', 'calendar'), emailTab('e1', 'split')], splitSide: 'left' });
    useProTabStore.getState().moveTabToPane('cal', 'split', { side: 'right' });
    expect(useProTabStore.getState().splitSide).toBe('left');
    assertInvariants();
  });

  it('merges panes instead of refusing when the last main tab moves into the split', () => {
    seed({ tabs: [homeTab(), emailTab('e1', 'split'), emailTab('e2', 'split')] });
    useProTabStore.getState().moveTabToPane(HOME_ID, 'split');
    const s = useProTabStore.getState();
    // Everything ended up in one pane: no split remains.
    expect(s.tabs.every((t) => t.paneId === 'main')).toBe(true);
    expect(s.splitOrientation).toBeNull();
    // The moved tab is the active one - the user's drag intent is honoured.
    expect(s.activeTabId).toBe(HOME_ID);
    assertInvariants();
  });

  it('collapses the split when its last tab moves back to main', () => {
    seed({ tabs: [homeTab(), emailTab('e1', 'split')] });
    useProTabStore.getState().moveTabToPane('e1', 'main');
    const s = useProTabStore.getState();
    expect(s.splitOrientation).toBeNull();
    expect(s.activeTabId).toBe('e1');
    assertInvariants();
  });
});

describe('reorderTab', () => {
  it('reorders within a pane', () => {
    seed({ tabs: [homeTab(), appTab('a', 'calendar'), appTab('b', 'contacts')] });
    useProTabStore.getState().reorderTab('b', HOME_ID, 'after');
    expect(useProTabStore.getState().tabs.map((t) => t.id)).toEqual([HOME_ID, 'b', 'a']);
    assertInvariants();
  });

  it('moves across panes and activates the moved tab there', () => {
    seed({ tabs: [homeTab(), appTab('a', 'calendar'), emailTab('e1', 'split')] });
    useProTabStore.getState().reorderTab('a', 'e1', 'after');
    const s = useProTabStore.getState();
    expect(s.tabs.find((t) => t.id === 'a')?.paneId).toBe('split');
    expect(s.activeSplitTabId).toBe('a');
    expect(s.focusedPaneId).toBe('split');
    assertInvariants();
  });

  it('merges panes when a cross-pane reorder empties main', () => {
    seed({ tabs: [homeTab(), emailTab('e1', 'split')] });
    useProTabStore.getState().reorderTab(HOME_ID, 'e1', 'before');
    const s = useProTabStore.getState();
    expect(s.tabs.every((t) => t.paneId === 'main')).toBe(true);
    expect(s.splitOrientation).toBeNull();
    // Order carries the drop position.
    expect(s.tabs.map((t) => t.id)).toEqual([HOME_ID, 'e1']);
    assertInvariants();
  });
});

describe('focus and activation', () => {
  it('setFocusedPane(split) without a split is normalized back to main', () => {
    useProTabStore.getState().setFocusedPane('split');
    expect(useProTabStore.getState().focusedPaneId).toBe('main');
    assertInvariants();
  });

  it('setActiveTab activates in the correct pane and focuses it', () => {
    seed({ tabs: [homeTab(), emailTab('e1', 'split')], focusedPaneId: 'main' });
    useProTabStore.getState().setActiveTab('e1');
    const s = useProTabStore.getState();
    expect(s.activeSplitTabId).toBe('e1');
    expect(s.focusedPaneId).toBe('split');
    // Main pane's active tab is untouched.
    expect(s.activeTabId).toBe(HOME_ID);
    assertInvariants();
  });

  it('collapseSplit returns every split tab to main', () => {
    seed({ tabs: [homeTab(), emailTab('e1', 'split'), emailTab('e2', 'split')] });
    useProTabStore.getState().collapseSplit();
    const s = useProTabStore.getState();
    expect(s.tabs.every((t) => t.paneId === 'main')).toBe(true);
    expect(s.splitOrientation).toBeNull();
    assertInvariants();
  });
});

describe('normalizeProTabState', () => {
  const base: ProTabCoreState = {
    tabs: [],
    activeTabId: 'nope',
    activeSplitTabId: 'nope',
    focusedPaneId: 'split',
    splitOrientation: 'vertical',
    splitSide: 'right',
    loadedTabIds: ['ghost'],
  };

  it('restores the home tab when everything is gone', () => {
    const s = normalizeProTabState(base);
    expect(s.tabs.map((t) => t.id)).toEqual([HOME_ID]);
    expect(s.activeTabId).toBe(HOME_ID);
    expect(s.activeSplitTabId).toBeNull();
    expect(s.splitOrientation).toBeNull();
    expect(s.focusedPaneId).toBe('main');
    expect(s.loadedTabIds).toEqual([HOME_ID]);
  });

  it('promotes split tabs to main when main is empty (the "invisible tabs" healing)', () => {
    const s = normalizeProTabState({
      ...base,
      tabs: [emailTab('e1', 'split'), emailTab('e2', 'split')],
      activeSplitTabId: 'e2',
    });
    expect(s.tabs.every((t) => t.paneId === 'main')).toBe(true);
    expect(s.activeTabId).toBe('e2');
    expect(s.activeSplitTabId).toBeNull();
  });

  it('repairs invalid active ids, stale focus and ghost loaded ids', () => {
    const s = normalizeProTabState({
      ...base,
      tabs: [homeTab(), emailTab('e1', 'split')],
      activeTabId: 'e1', // wrong pane
      activeSplitTabId: 'missing',
      loadedTabIds: ['ghost', HOME_ID],
    });
    expect(s.activeTabId).toBe(HOME_ID);
    expect(s.activeSplitTabId).toBe('e1');
    expect(s.splitOrientation).toBe('vertical');
    expect(s.focusedPaneId).toBe('split');
    expect(s.loadedTabIds).toEqual([HOME_ID, 'e1']);
  });

  it('backfills a missing paneId (v2 persisted tabs)', () => {
    const legacy = { ...homeTab() } as ProTab & { paneId?: ProPaneId };
    delete (legacy as { paneId?: ProPaneId }).paneId;
    const s = normalizeProTabState({ ...base, tabs: [legacy as ProTab], focusedPaneId: 'main' });
    expect(s.tabs[0].paneId).toBe('main');
  });
});

describe('property: random operation sequences never violate the invariants', () => {
  function mulberry32(seed: number) {
    let a = seed;
    return () => {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it.each([1, 7, 42, 1337])('seed %i', (seedValue) => {
    const rand = mulberry32(seedValue);
    reset();
    const kinds = ['mail', 'calendar', 'contacts', 'files', 'settings'] as const;
    for (let i = 0; i < 400; i++) {
      const s = useProTabStore.getState();
      const anyTab = s.tabs[Math.floor(rand() * s.tabs.length)];
      const otherTab = s.tabs[Math.floor(rand() * s.tabs.length)];
      const op = Math.floor(rand() * 9);
      switch (op) {
        case 0: s.openTab(kinds[Math.floor(rand() * kinds.length)]); break;
        case 1:
          s.openEmailTab(
            { accountId: 'acc', emailId: `m-${Math.floor(rand() * 25)}`, mailboxId: null, title: 'x' },
            rand() < 0.5
              ? { pane: rand() < 0.5 ? 'main' : 'split', background: rand() < 0.5 }
              : undefined,
          );
          break;
        case 2: s.openComposeTab({ sessionId: i, mode: 'compose', title: 'compose' }); break;
        case 3: if (anyTab) s.closeTab(anyTab.id); break;
        case 4:
          if (anyTab) {
            s.moveTabToPane(anyTab.id, rand() < 0.5 ? 'main' : 'split', {
              side: rand() < 0.5 ? 'left' : 'right',
            });
          }
          break;
        case 5:
          if (anyTab && otherTab) {
            s.reorderTab(anyTab.id, otherTab.id, rand() < 0.5 ? 'before' : 'after');
          }
          break;
        case 6: s.setFocusedPane(rand() < 0.5 ? 'main' : 'split'); break;
        case 7: if (anyTab) s.setActiveTab(anyTab.id); break;
        case 8: s.collapseSplit(); break;
      }
      assertInvariants(`seed ${seedValue} step ${i} op ${op}`);
    }
  });
});

describe('stored tabs', () => {
  it('never hold a subject, and the open tab keeps its title', () => {
    useProTabStore.getState().openEmailTab({ accountId: 'acc', emailId: 'm9', mailboxId: null, title: 'Secret subject' });
    const stored = localStorage.getItem('pro-tabs') ?? '';
    expect(stored).toContain('m9');
    expect(stored).not.toContain('Secret subject');
    expect(useProTabStore.getState().tabs.some((tab) => tab.title === 'Secret subject')).toBe(true);
  });
});

describe('a stored copy from before 1.9.0 (version 3)', () => {
  it('comes back with the split on the right, without throwing', async () => {
    // A start: this window has no list of its own yet.
    sessionStorage.removeItem('pro-tabs');
    localStorage.setItem('pro-tabs', JSON.stringify({
      version: 3,
      state: { tabs: [homeTab(), emailTab('a', 'split')], activeTabId: HOME_ID, activeSplitTabId: 'a', focusedPaneId: 'main', splitOrientation: 'vertical', loadedTabIds: [] },
    }));
    await useProTabStore.persist.rehydrate();
    const state = useProTabStore.getState();
    expect(state.tabs.map((tab) => tab.id)).toEqual([HOME_ID, 'a']);
    expect(state.activeSplitTabId).toBe('a');
    expect(state.splitSide).toBe('right');
  });
});

describe('search tabs', () => {
  const data = (over: Partial<ProSearchTabData> = {}): ProSearchTabData => ({
    query: 'report', scope: 'all', accountId: null, title: 'report', ...over,
  });

  function resetEmpty() {
    useProTabStore.setState(normalizeProTabState({
      tabs: [], activeTabId: '', activeSplitTabId: null, focusedPaneId: 'main',
      splitOrientation: null, splitSide: 'right', loadedTabIds: [],
    } as ProTabCoreState));
  }

  describe('pro-tab-store search tabs (#641)', () => {
    beforeEach(resetEmpty);

    it('opens a search tab, activates it and stores the query', () => {
      const id = useProTabStore.getState().openSearchTab(data());
      const state = useProTabStore.getState();
      const tab = state.tabs.find((t) => t.id === id);
      expect(tab).toMatchObject({ kind: 'search', title: 'report', closeable: true, searchData: data() });
      expect(state.activeTabId).toBe(id);
    });

    it('focuses the existing tab for an identical query instead of duplicating', () => {
      const first = useProTabStore.getState().openSearchTab(data());
      useProTabStore.getState().openTab('calendar');
      const second = useProTabStore.getState().openSearchTab(data());
      expect(second).toBe(first);
      expect(useProTabStore.getState().tabs.filter((t) => t.kind === 'search')).toHaveLength(1);
      expect(useProTabStore.getState().activeTabId).toBe(first);
    });

    it('treats a different scope or account as a different search', () => {
      const first = useProTabStore.getState().openSearchTab(data());
      const second = useProTabStore.getState().openSearchTab(data({ scope: 'mail' }));
      const third = useProTabStore.getState().openSearchTab(data({ accountId: 'login-b' }));
      expect(new Set([first, second, third]).size).toBe(3);
    });

    it('updateSearchTab renames the tab with the refined query', () => {
      const id = useProTabStore.getState().openSearchTab(data());
      useProTabStore.getState().updateSearchTab(id, { query: 'invoices', title: 'invoices' });
      const tab = useProTabStore.getState().tabs.find((t) => t.id === id);
      expect(tab?.title).toBe('invoices');
      expect(tab?.searchData?.query).toBe('invoices');
      expect(tab?.searchData?.scope).toBe('all');
    });

    it('survives normalizeProTabState (restore-on-reload path)', () => {
      const id = useProTabStore.getState().openSearchTab(data());
      const core: ProTabCoreState = {
        tabs: useProTabStore.getState().tabs,
        activeTabId: id,
        activeSplitTabId: null,
        focusedPaneId: 'main',
        splitOrientation: null,
        splitSide: 'right',
        loadedTabIds: [id],
      };
      const normalized = normalizeProTabState(core);
      const tab = normalized.tabs.find((t) => t.id === id);
      expect(tab?.kind).toBe('search');
      expect(tab?.searchData?.query).toBe('report');
      expect(normalized.activeTabId).toBe(id);
    });
  });
});

describe('closed tabs', () => {
  const data = (n: number) => ({ accountId: 'acc', emailId: `msg-${n}`, mailboxId: null, title: `Mail ${n}` });
  const store = () => useProTabStore.getState();
  beforeEach(() => {
    reset();
    useProTabStore.setState({ closedTabs: [] });
  });

  it('come back newest first, in front, and only the last ten', () => {
    const ids = Array.from({ length: 12 }, (_, n) => store().openEmailTab(data(n)));
    for (const id of ids) store().closeTab(id);
    expect(store().closedTabs.map((tab) => tab.title)).toEqual(Array.from({ length: 10 }, (_, n) => `Mail ${11 - n}`));
    expect(store().reopenClosedTab()).toBe(true);
    const front = store().tabs.find((tab) => tab.id === store().activeTabId);
    expect(front?.emailData?.emailId).toBe('msg-11');
    store().reopenClosedTab(ids[5]);
    expect(store().tabs.some((tab) => tab.emailData?.emailId === 'msg-5')).toBe(true);
    expect(store().closedTabs).toHaveLength(8);
    assertInvariants();
  });

  it('bring a document closed before its name was back without one, so it is still looked up', () => {
    const doc = { kind: 'file', id: 'f1', login: 'login-a', owner: 'acc' } as const;
    useProTabStore.setState({ closedTabs: [{ id: 'x', kind: 'document', labelKey: '', title: '…', paneId: 'main', documentData: doc }] });
    store().reopenClosedTab();
    const tab = store().tabs.find((candidate) => candidate.kind === 'document')!;
    expect(tab.documentData?.name).toBeUndefined();
    store().nameDocumentTab(tab.id, { ...doc, name: 'Budget.xlsx' });
    store().closeTab(tab.id);
    store().reopenClosedTab();
    expect(store().tabs.find((candidate) => candidate.kind === 'document')?.title).toBe('Budget.xlsx');
  });

  it('have no message that was being written, and nothing of an account signed out', () => {
    store().closeTab(store().openComposeTabHere({ sessionId: 1, mode: 'compose', title: 'Draft' }));
    store().closeTab(store().openEmailTab({ ...data(1), clientAccountId: 'login-b' }));
    expect(store().closedTabs.map((tab) => tab.kind)).toEqual(['email']);
    store().closeLoginTabs('login-b');
    expect(store().closedTabs).toEqual([]);
    expect(store().reopenClosedTab()).toBe(false);
  });

  it('leave a message of another account open, without the reply written through the one gone', () => {
    const id = store().openEmailTab({ ...data(1), clientAccountId: 'login-a' });
    store().dockReply(id, { sessionId: 1, mode: 'reply', title: 'Re' });
    store().noteComposeLogin(id, 'login-b');
    store().closeLoginTabs('login-b');
    expect(store().tabs.find((tab) => tab.id === id)).toMatchObject({ kind: 'email', composeData: undefined, login: undefined });
  });

  it('are never written to storage', () => {
    store().closeTab(store().openEmailTab({ ...data(1), title: 'Secret subject' }));
    expect(`${localStorage.getItem('pro-tabs')}${sessionStorage.getItem('pro-tabs')}`).not.toMatch(/Secret|closedTabs/);
  });

  it('"Close others" leaves the other pane and the Mail tab, and lets a message ask', () => {
    const kept = store().openEmailTab(data(1));
    store().openEmailTab(data(2));
    const draft = store().openComposeTabHere({ sessionId: 1, mode: 'compose', title: 'Draft' });
    const beside = store().openEmailTab(data(3), { pane: 'split' });
    let asked = 0;
    const stop = registerProTabCloseInterceptor(draft, () => { asked += 1; });
    store().requestCloseOthers(kept);
    expect(store().tabs.map((tab) => tab.id)).toEqual([HOME_ID, kept, draft, beside]);
    expect(asked).toBe(1);
    expect(store().activeTabId).toBe(kept);
    stop();
  });
});

describe('the next and previous tab', () => {
  it('go round the focused pane\'s strip only', () => {
    reset();
    const { openTab, openEmailTab, activateNeighbor, setFocusedPane } = useProTabStore.getState();
    const calendar = openTab('calendar');
    openEmailTab({ accountId: 'acc', emailId: 'm', mailboxId: null, title: 'm' }, { pane: 'split' });
    setFocusedPane('main');
    activateNeighbor(1);
    expect(useProTabStore.getState().activeTabId).toBe(HOME_ID);
    activateNeighbor(-1);
    expect(useProTabStore.getState().activeTabId).toBe(calendar);
    setFocusedPane('split');
    const before = useProTabStore.getState().activeSplitTabId;
    activateNeighbor(1);
    expect(useProTabStore.getState().activeSplitTabId).toBe(before);
  });
});

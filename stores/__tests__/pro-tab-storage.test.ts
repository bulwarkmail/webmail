import { beforeEach, describe, expect, it } from 'vitest';
import { useOfflineStore } from '@/lib/offline/state';
import { PRO_TABS_KEY } from '@/lib/pro-tab-storage';
import { TITLE_UNTIL_LOADED, useProTabStore, type ProTab } from '../pro-tab-store';

// What browser storage has of the open tabs, and what comes back from it.

const home: ProTab = { id: 'home-mail', kind: 'mail', labelKey: 'mail', closeable: false, paneId: 'main' };
const base = { labelKey: '', closeable: true, paneId: 'main' as const };
const message: ProTab = { ...base, id: 'm', kind: 'email', title: 'Your diagnosis', emailData: { accountId: 'a', clientAccountId: 'login', emailId: 'e1', mailboxId: 'in', title: 'Your diagnosis' } };
const folder: ProTab = { ...base, id: 'f', kind: 'folder', title: 'Divorce', folderData: { accountId: 'login', mailboxId: 'mb1', title: 'Divorce' } };
const search: ProTab = { ...base, id: 's', kind: 'search', title: 'from:lawyer', searchData: { query: 'from:lawyer', scope: 'all', accountId: null, title: 'from:lawyer' } as never };
const compose: ProTab = { ...base, id: 'c', kind: 'compose', title: 'I resign', composeData: { sessionId: 1, mode: 'compose', title: 'I resign', initialData: { subject: 'I resign', body: 'As of today' } as never } };

const stored = () => ({ session: sessionStorage.getItem(PRO_TABS_KEY)!, local: localStorage.getItem(PRO_TABS_KEY)! });

function open(tabs: ProTab[], active = 'home-mail') {
  useProTabStore.setState({
    tabs, activeTabId: active, activeSplitTabId: null, focusedPaneId: 'main', splitOrientation: null, splitSide: 'right',
    loadedTabIds: tabs.map((tab) => tab.id), tabHistory: [active],
  });
}

beforeEach(() => {
  useOfflineStore.setState({ enabled: [] });
  open([home]);
  sessionStorage.clear();
  localStorage.clear();
});

describe('the stored tab list', () => {
  it('has no subject, folder name or text of a mail', () => {
    open([home, message, folder, compose]);
    useProTabStore.getState().noteComposeDraft('c', { draftId: 'd1', localAccountId: 'login' });
    for (const text of Object.values(stored())) {
      for (const secret of ['diagnosis', 'Divorce', 'resign', 'As of today']) expect(text).not.toContain(secret);
      for (const id of ['e1', 'mb1', 'd1']) expect(text).toContain(id);
    }
  });

  it('names the draft of a reply docked in a message\'s tab, never its text', () => {
    open([home, message]);
    useProTabStore.getState().dockReply('m', compose.composeData!);
    useProTabStore.getState().noteComposeDraft('m', { draftId: 'd2', localAccountId: 'login' });
    expect(stored().local).toContain('d2');
    expect(stored().local).not.toContain('resign');
    useProTabStore.getState().undockReply('m');
    expect(stored().local).not.toContain('d2');
    expect(stored().local).toContain('e1');
  });

  it('keeps a search, but not where mail is stored encrypted', () => {
    open([home, search]);
    expect(stored().local).toContain('from:lawyer');
    useOfflineStore.setState({ enabled: ['login'] });
    expect(stored().local).not.toContain('from:lawyer');
    expect(stored().session).not.toContain('from:lawyer');
  });
});

describe('after a reload', () => {
  it('only the tab in front is loaded, and the names are to be read again', async () => {
    open([home, message, folder, search], 'f');
    await useProTabStore.persist.rehydrate();
    const state = useProTabStore.getState();
    expect(state.tabs.map((tab) => tab.id)).toEqual(['home-mail', 'm', 'f', 's']);
    expect(state.activeTabId).toBe('f');
    expect(state.loadedTabIds).toEqual(['f']);
    expect(state.tabs.find((tab) => tab.id === 'm')?.title).toBe(TITLE_UNTIL_LOADED);
    expect(state.tabs.find((tab) => tab.id === 's')?.title).toBe('from:lawyer');
  });

  it('a compose tab comes back on its saved draft; one that never saved does not', async () => {
    open([home, compose, { ...compose, id: 'unsaved' }], 'c');
    useProTabStore.getState().noteComposeDraft('c', { draftId: 'd1', localAccountId: 'login', ownerAccountId: 'group' });
    await useProTabStore.persist.rehydrate();
    const back = useProTabStore.getState().tabs;
    expect(back.map((tab) => tab.id)).toEqual(['home-mail', 'c']);
    expect(back[1]).toMatchObject({ kind: 'compose', draft: { draftId: 'd1', localAccountId: 'login', ownerAccountId: 'group' } });
    expect(back[1].composeData).toBeUndefined();
  });

  it('each window has its own tabs, whatever another one wrote last', async () => {
    open([home, message]);
    // Another window of the app: the same localStorage, its own sessionStorage.
    localStorage.setItem(PRO_TABS_KEY, JSON.stringify({ state: { tabs: [home], activeTabId: 'home-mail' }, version: 5 }));
    await useProTabStore.persist.rehydrate();
    expect(useProTabStore.getState().tabs.map((tab) => tab.id)).toEqual(['home-mail', 'm']);
  });

  it('a list saved by 1.25.1 opens with every tab in it', async () => {
    const old = {
      state: {
        tabs: [home, { ...message, title: 'Your diagnosis' }, { ...folder, paneId: 'split' }, search],
        activeTabId: 'm', activeSplitTabId: 'f', focusedPaneId: 'split', splitOrientation: 'vertical', splitSide: 'left',
        readerTabId: 'm', loadedTabIds: ['home-mail', 'm', 'f', 's'], tabHistory: ['f', 'm'],
      },
      version: 4,
    };
    localStorage.setItem(PRO_TABS_KEY, JSON.stringify(old));
    await useProTabStore.persist.rehydrate();
    const state = useProTabStore.getState();
    expect(state.tabs.map((tab) => tab.id)).toEqual(['home-mail', 'm', 'f', 's']);
    expect(state).toMatchObject({ activeTabId: 'm', activeSplitTabId: 'f', focusedPaneId: 'split', splitSide: 'left' });
    expect([...state.loadedTabIds].sort()).toEqual(['f', 'm']);
  });
});

describe('signing out one login', () => {
  it('closes its tabs and goes back to the one used before', () => {
    const other: ProTab = { ...message, id: 'other', emailData: { ...message.emailData!, clientAccountId: 'login-b' } };
    open([home, message, folder, other, compose], 'm');
    useProTabStore.setState({ tabHistory: ['m', 'other', 'home-mail'] });
    useProTabStore.getState().noteComposeDraft('c', { draftId: 'd1', localAccountId: 'login' });
    useProTabStore.getState().closeLoginTabs('login');
    expect(useProTabStore.getState().tabs.map((tab) => tab.id)).toEqual(['home-mail', 'other']);
    expect(useProTabStore.getState().activeTabId).toBe('other');
  });
});

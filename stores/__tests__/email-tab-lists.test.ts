import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { useEmailStore } from '../email-store';
import { forgetRegisteredLogins } from '@/lib/account-state-manager';
import { neighbourInList, noteListOfTab, watchListOfTab } from '../email/tab-lists';
import { useProTabStore, type ProEmailTabData } from '../pro-tab-store';

// "Next" and "previous" of a message's tab, in the list it was opened from.

const row = (id: string) => ({ id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: {}, subject: id }) as unknown as Email;
const toTab = (email: Email): ProEmailTabData => ({ emailId: email.id, accountId: 'acc', clientAccountId: 'login', mailboxId: 'inbox', title: email.subject ?? '' });
const next = (id: string) => neighbourInList('tab', toTab(row(id)), 1)?.emailId;
const previous = (id: string) => neighbourInList('tab', toTab(row(id)), -1)?.emailId;
const list = (...ids: string[]) => useEmailStore.setState({ emails: ids.map(row), listRows: null });

beforeEach(() => {
  useEmailStore.setState(useEmailStore.getInitialState(), true);
  useEmailStore.setState({ selectedMailbox: 'inbox', searchQuery: '' });
  useProTabStore.setState({ tabs: [{ id: 'tab', kind: 'email', labelKey: '', closeable: true, paneId: 'main', emailData: toTab(row('b')) }] } as never);
  list('a', 'b', 'c');
  noteListOfTab('tab', useEmailStore, false, toTab);
});

describe('the message after and before a tab\'s', () => {
  it('is its neighbour in the list, and none at the ends', () => {
    expect([previous('b'), next('b'), previous('a'), next('c')]).toEqual(['a', 'c', undefined, undefined]);
  });

  it('is the one there now while the list is on screen', () => {
    list('a', 'b', 'new', 'c');
    expect(next('b')).toBe('new');
  });

  it('is what it was once another folder or a search is shown there', () => {
    useEmailStore.setState({ searchQuery: 'invoice', emails: [row('b'), row('hit')] });
    expect(next('b')).toBe('c');
    useEmailStore.setState({ searchQuery: '', selectedMailbox: 'sent', emails: [row('b'), row('sent-1')] });
    expect(next('b')).toBe('c');
  });

  it('goes by its old place once the message left the list', () => {
    list('a', 'c');
    expect([previous('b'), next('b')]).toEqual(['a', 'c']);
  });

  it('is not a message of another account with the same id', () => {
    expect(neighbourInList('tab', { ...toTab(row('b')), clientAccountId: 'other' }, 1)).toBeNull();
  });

  it('is none of a login that is gone', () => {
    const ofLogin = (email: Email): ProEmailTabData => ({ ...toTab(email), clientAccountId: email.id === 'c' ? 'gone' : 'login' });
    noteListOfTab('tab', useEmailStore, false, ofLogin);
    useEmailStore.setState({ searchQuery: 'invoice', emails: [] });
    expect(next('b')).toBe('c');
    forgetRegisteredLogins('gone');
    expect([previous('b'), next('b')]).toEqual(['a', undefined]);
  });

  it('counts a conversation once, from any message in it', () => {
    useEmailStore.setState({
      emails: [row('a'), row('b'), row('b2'), row('c')],
      listRows: [{ key: 'a', members: ['a'] }, { key: 'b', members: ['b', 'b2'] }, { key: 'c', members: ['c'] }],
    });
    noteListOfTab('tab', useEmailStore, true, toTab);
    expect([next('a'), next('b'), next('b2'), previous('c')]).toEqual(['b', 'c', 'c', 'b']);
  });

  it('is told of as the list changes, and forgotten with the tab', () => {
    const listener = vi.fn();
    const stop = watchListOfTab('tab', listener);
    list('a', 'b');
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    useProTabStore.setState({ tabs: [] });
    expect(previous('b')).toBeUndefined();
  });
});

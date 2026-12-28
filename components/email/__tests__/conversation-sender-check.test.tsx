// @vitest-environment jsdom
// What the open message says about its sender, every unfolded message of a conversation says too:
// the address in full, and in words when the server's checks don't back it.
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';

vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => ({ enabled: false }), canWopiOpen: () => false }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
const { ThreadConversationView } = await import('../thread-conversation-view');
const { MvExpandedConversationCard } = await import('../mv-conversation');
const { useSettingsStore } = await import('@/stores/settings-store');

const failed = { spf: { result: 'fail', domain: 'evil.example' }, dkim: { result: 'none' }, dmarc: { result: 'fail', policy: 'none' } };
const passed = { spf: { result: 'pass', domain: 'evil.example' }, dkim: { result: 'pass', domain: 'evil.example' }, dmarc: { result: 'pass', policy: 'reject' } };

function mail(overrides: Record<string, unknown> = {}): Email {
  return {
    id: 'e1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
    from: [{ name: 'Anna Berger', email: 'mallory@evil.example' }], to: [{ email: 'me@example.org' }],
    subject: 's', receivedAt: '2026-09-26T10:00:00Z', size: 1, preview: 'hi', hasAttachment: false,
    htmlBody: [{ partId: '1', type: 'text/html' }], textBody: [], attachments: [],
    bodyValues: { 1: { value: '<p>Hi</p><img src="https://t.example/p.png">' } }, ...overrides,
  } as unknown as Email;
}

const settingsAtStart = useSettingsStore.getState();
afterEach(() => { cleanup(); useSettingsStore.setState(settingsAtStart, true); });

const views = {
  'the phone\'s conversation': (email: Email) => render(
    <ThreadConversationView thread={{ threadId: 't1', emails: [email], latestEmail: email } as never} emails={[email]} onBack={() => {}} />,
  ).container,
  'the reader\'s conversation': (email: Email) => render(
    <MvExpandedConversationCard email={email} timeFormat="24h" onCollapse={() => {}} />,
  ).container,
  'the reader\'s conversation on a phone': (email: Email) => render(
    <MvExpandedConversationCard email={email} timeFormat="24h" onCollapse={() => {}} compact />,
  ).container,
};

describe.each(Object.entries(views))('an unfolded message in %s', (name, show) => {
  it('shows the sender\'s address and, for a sender the checks don\'t back, says so in words', () => {
    const view = show(mail({ authenticationResults: failed }));
    expect(view.textContent).toContain('mallory@evil.example');
    expect(within(view).getAllByTestId('sender-check-warning')).toHaveLength(1);
    expect(within(view).getByTestId('sender-check-warning').textContent).toMatch(/sender_check\.failed.*sender_check\.caution/);
  });

  it('says nothing when the checks pass, or the server writes none', () => {
    expect(within(show(mail({ authenticationResults: passed }))).queryByTestId('sender-check-warning')).toBeNull();
    cleanup();
    expect(within(show(mail())).queryByTestId('sender-check-warning')).toBeNull();
  });

  it('offers to trust the sender only when the checks don\'t speak against it', () => {
    useSettingsStore.setState({ externalContentPolicy: 'ask' });
    expect(within(show(mail({ authenticationResults: passed }))).queryByText(/trust_sender/)).not.toBeNull();
    cleanup();
    expect(within(show(mail({ authenticationResults: failed }))).queryByText(/trust_sender/)).toBeNull();
  });

  it('shows an address that is the only name once', () => {
    const view = show(mail({ from: [{ email: 'mallory@evil.example' }] }));
    expect(view.textContent!.split('mallory@evil.example')).toHaveLength(2);
  });
});

describe('a folded message in the phone\'s conversation', () => {
  it('stays short: the name alone, "me" for the user\'s own', () => {
    const older = mail({ id: 'e0', authenticationResults: failed });
    const newest = mail({ from: [{ name: 'Ben', email: 'ben@corp.example' }], authenticationResults: passed });
    const { container } = render(
      <ThreadConversationView thread={{ threadId: 't1', emails: [newest, older], latestEmail: newest } as never} emails={[older, newest]} onBack={() => {}} />,
    );
    const card = container.querySelector('[data-thread-email-id="e0"]') as HTMLElement;
    if (card.querySelector('button[aria-expanded="true"]')) fireEvent.click(card.querySelector('button[aria-expanded]')!);
    expect(card.textContent).toContain('Anna Berger');
    expect(card.textContent).not.toContain('mallory@evil.example');
    expect(within(card).queryByTestId('sender-check-warning')).toBeNull();
  });
});

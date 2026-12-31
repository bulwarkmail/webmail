import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DraftServer, clientsOn } from '@/lib/__tests__/helpers/draft-server';
import { FakeBroadcastChannel } from '@/lib/__tests__/fixtures/fake-broadcast-channel';
import type { JMAPClient } from '@/lib/jmap/client';
import { SubmissionSteps } from '@/lib/jmap/submission';
import { openPopoutChannel } from '@/lib/popout/channel';
import { rememberComposePayload } from '@/lib/popout/compose-handoff';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useIdentityStore } from '@/stores/identity-store';

// A composer window reloaded before its first save: the main window saves its text on the
// way out, and the window goes on with that draft. Both windows' own code, a real client.

vi.mock('next/dynamic', async () => (await import('@/components/mail/__tests__/helpers/mail-app-mocks')).lazyDynamic());
vi.mock('@/components/email/rich-text-editor', () => ({ RichTextEditor: () => <div>editor</div> }));
vi.mock('../popout-shell', () => ({
  PopoutShell: ({ children }: { children: React.ReactNode }) => <>{children}</>, PopoutSkeleton: () => null,
  PopoutNotice: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }), getCachedConfig: () => null }));

const { PopoutHost } = await import('../popout-host');
const { PopoutComposeApp } = await import('../popout-compose-app');

const wait = (ms = 50) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
let server: DraftServer;
let client: JMAPClient;

beforeEach(() => {
  FakeBroadcastChannel.reset();
  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  for (const level of ['error', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {});
  // One holder per name, as a browser has.
  const held = new Set<string>();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    request: async (name: string, options: unknown, callback?: (lock: unknown) => unknown) => {
      const run = (callback ?? options) as (lock: unknown) => unknown;
      if (held.has(name)) return run(null);
      held.add(name);
      return run({});
    },
  } });
  sessionStorage.clear();
  window.bulwarkDesktop = { version: 1, platform: 'win32', windows: {} } as never;
  server = new DraftServer('one');
  client = clientsOn({ 'login-one': { server, account: 'own' } })['login-one'];
  const identities = [{ id: 'identity-1', email: 'me@example.org', name: 'Me' }] as never;
  useAccountStore.setState({ accounts: [{ id: 'login-one', serverUrl: 'https://one.example', username: 'me@example.org', isConnected: true }], activeAccountId: 'login-one' } as never);
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-one', identities,
    getClientForAccount: ((id: string) => (id === 'login-one' ? client : undefined)) as never, getAllConnectedClients: (() => new Map([['login-one', client]])) as never,
  });
  useIdentityStore.setState({ identities } as never);
  useEmailStore.setState({ refreshCurrentMailbox: vi.fn(async () => {}), fetchMailboxes: vi.fn(async () => {}) } as never);
});
afterEach(() => { cleanup(); window.bulwarkDesktop = undefined; window.history.replaceState(null, '', '/'); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('a composer window reloaded before its first save', () => {
  it('goes on with the draft its text was saved as', async () => {
    // Where the main window saves it.
    vi.spyOn(SubmissionSteps.prototype, 'resolveSendAccountId').mockResolvedValue('group');
    server.put('own', 'e1', 'a mail');
    const text = { to: 'bob@example.org', cc: '', bcc: '', subject: 'typed', body: '<p>text</p>', showCc: false, showBcc: false, selectedIdentityId: 'identity-1', subAddressTag: '', mode: 'compose' as const, draftId: null, unsaved: true };
    rememberComposePayload('h1', { mode: 'compose', initialData: text } as never);
    render(<PopoutHost />);
    await wait();
    const leaving = openPopoutChannel(() => {})!;
    leaving.post({ type: 'draft-rescue', draft: { rescueKey: 'h1', localAccountId: 'login-one', to: ['bob@example.org'], subject: 'typed', body: 'text', cc: [], bcc: [], identityId: 'identity-1', fromEmail: 'me@example.org', attachments: [], state: text } as never });
    await waitFor(() => expect([...server.mail('group').keys()]).toEqual(['e1']), { timeout: 5000 });
    leaving.close();
    await wait();

    window.history.replaceState(null, '', '/en/popout/compose?handoff=h1&account=login-one');
    render(<PopoutComposeApp />);
    const field = await screen.findByTestId('composer-subject', {}, { timeout: 8000 }) as HTMLInputElement;
    expect(field.value).toBe('typed');
    server.calls.length = 0;
    fireEvent.change(field, { target: { value: 'edited' } });
    await waitFor(() => expect(server.calls.some((call) => call.startsWith('Email/set'))).toBe(true), { timeout: 8000 });
    await wait(300);

    expect(server.subjects('own', 'inbox')).toEqual(['a mail']);
    expect(server.subjects('group', 'drafts')).toEqual(['edited']);
  }, 30_000);
});

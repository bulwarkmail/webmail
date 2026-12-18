import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { emailHooks } from '@/lib/plugin-hooks';
import { register as registerActive, deregister as deregisterActive } from '@/lib/plugin-sandbox/registry';
import { askDetailRows, checkDetailGroups, detailGroupsFor, resetDetailRows } from '@/lib/plugin-sandbox/detail-rows';
import { readerMessageKey } from '@/lib/plugin-sandbox/reader-notices';
import { emailToReadView } from '@/lib/plugin-projection';

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/hooks/use-media-query', () => ({ useDeviceDetection: () => ({ isMobile: true, isTablet: false, isDesktop: false }), useMediaQuery: () => false, useIsMobile: () => true }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
vi.mock('@/stores/toast-store', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

const { MessageDetailsPanel } = await import('../message-details');
const { ThreadConversationView } = await import('../thread-conversation-view');

function activate(id: string, permissions: string[]) {
  const plugin = {
    id, name: `Plugin ${id}`, version: '1.0.0', author: '', description: '', type: 'hook', entrypoint: 'index.js',
    permissions, grantedPermissions: permissions, enabled: true, status: 'running', settings: {}, managed: true,
  } as unknown as InstalledPlugin;
  registerActive({ plugin, code: '', tier: 'untrusted', background: {}, slotOffers: [], hookDisposables: [] } as never);
}

const email = {
  id: 'm1', threadId: 't1', mailboxIds: { inbox: true }, keywords: {}, subject: 'S', receivedAt: '2026-12-01T00:00:00Z',
  sentAt: '2026-12-01T00:00:00Z', from: [{ name: 'A', email: 'a@example.com' }], to: [], size: 10, preview: '', hasAttachment: false,
  spamScore: 7.5, spamStatus: 'Yes',
} as unknown as Email;

const panel = () => (
  <MessageDetailsPanel email={email} timeFormat="24h" listHeaders={null} pluginEmailView={null} hasPluginSection={false} />
);

afterEach(() => {
  deregisterActive('spam');
  deregisterActive('other');
  resetDetailRows();
});

describe('message detail rows from plugins', () => {
  it('checks what a plugin returns: plain text, known categories, links http(s) only, caps', () => {
    const groups = checkDetailGroups([
      { id: 'g', category: 'authentication_security', rows: [
        { label: 'Verdict', value: 'Spam', tone: 'danger' },
        { label: 'Score', value: 7.5, mono: true },
        { label: 'Report', value: 'Open', link: 'javascript:alert(1)' },
        { label: 'Link', value: 'Open', link: 'https://example.com/r' },
        { label: '', value: 'no label' },
      ] },
      { id: 'h', category: 'elsewhere', title: 'Mine', rows: Array.from({ length: 40 }, (_, i) => ({ label: `L${i}`, value: 'v' })) },
      { id: 'i', rows: [] },
    ]);
    expect(groups.map((g) => g.id)).toEqual(['g', 'h']);
    expect(groups[0].rows.map((r) => r.label)).toEqual(['Verdict', 'Score', 'Report', 'Link']);
    expect(groups[0].rows[1].value).toBe('7.5');
    expect(groups[0].rows[2].link).toBeUndefined();
    expect(groups[0].rows[3].link).toBe('https://example.com/r');
    expect(groups[1].category).toBeUndefined();
    expect(groups[1].rows).toHaveLength(20);
  });

  it('draws the rows under their block of the details panel, only for plugins that may draw there', async () => {
    activate('spam', ['email:read', 'ui:email-details']);
    activate('other', ['email:read']);
    const d1 = emailHooks.onEmailDetailRows.register('spam', () => [
      { id: 'score', category: 'authentication_security', rows: [{ label: 'Verdict', value: 'Spam', tone: 'danger' }] },
      { id: 'mine', title: 'Spam analysis', rows: [{ label: 'Rule', value: 'BAYES_99', mono: true }] },
    ]);
    const d2 = emailHooks.onEmailDetailRows.register('other', () => [{ id: 'x', rows: [{ label: 'Nope', value: 'hidden' }] }]);
    render(panel());
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const verdict = screen.getByText('Spam').closest('dd')!;
    expect(verdict.className).toContain('text-destructive');
    // Under the block with the server's checks.
    expect(verdict.closest('section')?.textContent).toContain('authentication.spam_score');
    expect(screen.getByText('Spam analysis')).toBeTruthy();
    expect(screen.getByText('BAYES_99').closest('dd')!.className).toContain('font-mono');
    expect(screen.queryByText('hidden')).toBeNull();
    expect(detailGroupsFor(readerMessageKey('m1'))).toHaveLength(2);
    d1.dispose();
    d2.dispose();
  });

  it('asks a plugin that started while another still answered once that answer is in', async () => {
    activate('other', ['email:read', 'ui:email-details']);
    activate('spam', ['email:read', 'ui:email-details']);
    let answerSlow: (v: unknown) => void = () => {};
    const d1 = emailHooks.onEmailDetailRows.register('other', () => new Promise((r) => { answerSlow = r; }));
    const key = readerMessageKey('m1');
    askDetailRows(key, () => emailToReadView(email));
    const late = vi.fn(() => [{ id: 'score', category: 'authentication_security', rows: [{ label: 'Verdict', value: 'Spam' }] }]);
    const d2 = emailHooks.onEmailDetailRows.register('spam', late);
    askDetailRows(key, () => emailToReadView(email));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(late).not.toHaveBeenCalled();
    answerSlow([]);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(late).toHaveBeenCalledTimes(1);
    expect(detailGroupsFor(key).map((g) => g.id)).toEqual(['score']);
    d1.dispose();
    d2.dispose();
  });

  it('asks nothing and draws nothing while no plugin gives rows', () => {
    const { container } = render(panel());
    expect(container.querySelector('[data-plugin-detail-group]')).toBeNull();
  });

  it('shows the details, with the plugin rows, for one message of a phone conversation', async () => {
    activate('spam', ['email:read', 'ui:email-details']);
    const d = emailHooks.onEmailDetailRows.register('spam', () => [{ id: 'g', title: 'Spam analysis', rows: [{ label: 'Rule', value: 'BAYES_99' }] }]);
    const mail = (n: number) => ({
      ...email, id: `c${n}`, blobId: `b${n}`, keywords: n === 1 ? {} : { $seen: true }, receivedAt: `2026-01-0${n}T10:00:00Z`,
      textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [], attachments: [], bodyValues: { '1': { value: `Body ${n}`, isTruncated: false } },
    }) as unknown as Email;
    const emails = [mail(1), mail(2)];
    const { container } = render(<ThreadConversationView thread={{ threadId: 't1', emails, latestEmail: emails[1] } as never} emails={emails} onBack={() => {}} />);
    const card = container.querySelector<HTMLElement>('[data-conversation-message="c1"]')!;
    expect(card.querySelector('[data-message-details]')).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'more_actions' }));
    fireEvent.click(screen.getByTestId('conversation-message-details'));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(card.querySelector('[data-message-details]')).not.toBeNull();
    expect(within(card).getByText('BAYES_99')).toBeTruthy();
    d.dispose();
  }, 30_000);
});

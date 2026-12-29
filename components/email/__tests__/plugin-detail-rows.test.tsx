import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { emailHooks } from '@/lib/plugin-hooks';
import { register as registerActive, deregister as deregisterActive } from '@/lib/plugin-sandbox/registry';
import { checkDetailGroups, detailGroupsFor, resetDetailRows } from '@/lib/plugin-sandbox/detail-rows';
import { readerMessageKey } from '@/lib/plugin-sandbox/reader-notices';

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
    expect(verdict.className).toContain('text-red-700');
    expect(verdict.className).toContain('dark:text-red-400');
    // Under the block with the server's checks.
    expect(verdict.closest('section')?.textContent).toContain('authentication.spam_score');
    expect(screen.getByText('Spam analysis')).toBeTruthy();
    expect(screen.getByText('BAYES_99').closest('dd')!.className).toContain('font-mono');
    expect(screen.queryByText('hidden')).toBeNull();
    expect(detailGroupsFor(readerMessageKey('m1'))).toHaveLength(2);
    d1.dispose();
    d2.dispose();
  });

  it('draws authentication rows in the checks list and colours them like the server\'s rows', async () => {
    activate('spam', ['email:read', 'ui:email-details']);
    const d = emailHooks.onEmailDetailRows.register('spam', () => [
      { id: 'score', category: 'authentication_security', rows: [{ label: 'Spam verdict', value: 'Clean', tone: 'success' }] },
    ]);
    const checked = { ...email, authenticationResults: { spf: { result: 'pass', domain: 'example.com' } } } as unknown as Email;
    render(
      <MessageDetailsPanel email={checked} timeFormat="24h" listHeaders={null} pluginEmailView={null} hasPluginSection={false} />,
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const list = screen.getByText('SPF').closest('ul')!;
    expect(list.className).toContain('grid-cols-[auto_auto_auto_minmax(0,1fr)]');
    expect(list.className).toContain('items-center gap-x-3 gap-y-1.5 text-sm');
    // On a narrow panel the plugin row takes a line of its own with the label
    // over the value, so a long label can't widen the SPF/DKIM/DMARC columns.
    const pluginRow = screen.getByText('Clean').closest('li')!;
    expect(pluginRow.closest('ul')).toBe(list);
    expect(pluginRow.className).toContain('col-span-full');
    expect(pluginRow.className).toContain('grid grid-cols-1 gap-y-1.5');
    expect(pluginRow.className).toContain('contain-inline-size');
    // From @sm up it is a cell row of the checks list's own four columns.
    expect(pluginRow.className).toContain('@sm:contents');
    expect(pluginRow.querySelector('span[aria-hidden="true"]')!.className).toContain('hidden @sm:block');
    expect(pluginRow.querySelector('dt')!.className).toContain('font-medium text-foreground');
    const nativePass = screen.getByText('authentication.result.pass');
    const pluginValue = screen.getByText('Clean').closest('dd')!;
    expect(nativePass.className).toContain('text-green-700 dark:text-green-400');
    expect(pluginValue.className).toContain('text-green-700 dark:text-green-400');
    expect(pluginValue.className).toContain('@sm:col-span-2');
    d.dispose();
  });

  it('draws the other categories with the panel\'s label and value grid', async () => {
    activate('spam', ['email:read', 'ui:email-details']);
    const d = emailHooks.onEmailDetailRows.register('spam', () => [
      { id: 'props', category: 'message_properties', rows: [{ label: 'Plugin note', value: 'Note' }] },
    ]);
    render(panel());
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const group = screen.getByText('Plugin note').closest('dl')!;
    expect(group.className).toContain('grid grid-cols-1 @sm:grid-cols-[minmax(4.5rem,7rem)_minmax(0,1fr)]');
    expect(group.className).toContain('gap-x-4 gap-y-1.5');
    expect(screen.getByText('Note').closest('dd')!.className).toContain('text-sm');
    d.dispose();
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

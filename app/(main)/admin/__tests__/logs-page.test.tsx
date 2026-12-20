import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LogsPage } from '../_pages/logs';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => {
  const { createTranslator } = await import('use-intl/core');
  const messages = (await import('@/locales/en/common.json')).default;
  return {
    useTranslations: (namespace?: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }),
    useLocale: () => 'en',
    useFormatter: () => ({ dateTime: (d: Date | string) => String(d), relativeTime: (d: Date | string) => String(d), number: (n: number) => String(n) }),
  };
});

const { request, save, feedback } = vi.hoisted(() => ({ request: vi.fn(), save: vi.fn(), feedback: vi.fn() }));
vi.mock('@/lib/browser-navigation', () => ({ apiFetch: request, getPathPrefix: () => '', withBasePath: (p: string) => p }));
vi.mock('@/lib/download-guard', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/download-guard')>(), saveBlobAs: save }));
vi.mock('@/components/admin/feedback', () => ({ useAdminFeedback: () => feedback }));

const entry = {
  ts: '2026-03-01T04:05:06.000Z', action: 'admin.login_failed', detail: { reason: 'wrong_account' },
  ip: '192.0.2.1', outcome: 'failure', correlationId: '0123456789abcdef0123456789abcdef',
};
const params = () => new URL(request.mock.lastCall![0], 'https://example.org').searchParams;

beforeEach(() => {
  vi.clearAllMocks();
  request.mockImplementation(async () => Response.json({ entries: [entry], total: 51 }));
});

describe('audit log', () => {
  it('shows full details and exports the active filters without paging', async () => {
    render(<LogsPage />);
    const summary = (await screen.findByText('Sign-in failed', { selector: 'span' })).closest('summary')!;
    fireEvent.click(summary);
    expect(summary.parentElement?.hasAttribute('open')).toBe(true);
    expect(screen.getByText(/0123456789abcdef/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(params().get('page')).toBe('2'));

    const filters = {
      'Search audit log': 'abc & 123', 'Filter by admin': 'alice', 'Filter by action': 'admin.login_failed',
      'Filter by outcome': 'failure', 'From (UTC)': '2026-03-01', 'To (UTC)': '2026-03-02',
    };
    for (const [label, value] of Object.entries(filters)) fireEvent.change(screen.getByLabelText(label), { target: { value } });
    const applied = { q: 'abc & 123', actor: 'alice', action: 'admin.login_failed', outcome: 'failure', from: '2026-03-01', to: '2026-03-02' };
    await waitFor(() => expect(Object.fromEntries(params())).toEqual({ ...applied, page: '1', limit: '50' }));
    request.mockResolvedValueOnce(new Response('csv'));
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.anything(), expect.stringMatching(/\.csv$/), expect.objectContaining({ kind: 'export' })));
    expect(Object.fromEntries(params())).toEqual({ ...applied, format: 'csv' });

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(Object.fromEntries(params())).toEqual({ page: '1', limit: '50' }));
  });

  it('reports an oversized export without saving an error document', async () => {
    render(<LogsPage />);
    await screen.findByText('wrong account');
    request.mockResolvedValueOnce(Response.json({ error: 'Narrow the filters' }, { status: 413 }));
    fireEvent.click(screen.getByRole('button', { name: 'Export JSON' }));
    await waitFor(() => expect(feedback).toHaveBeenCalledWith({ type: 'error', text: 'Narrow the filters' }));
    expect(save).not.toHaveBeenCalled();
  });

  it('offers every device action in the action filter', async () => {
    render(<LogsPage />);
    await screen.findByText('wrong account');
    const options = [...(screen.getByLabelText('Filter by action') as HTMLSelectElement).options].map((o) => o.value);
    expect(options).toEqual(expect.arrayContaining(['device.wipe.request', 'device.wipe.confirm', 'device.wipe.cancel', 'device.forget']));
  });

  it('cancels the old request and disables downloads while dates are reversed', async () => {
    request.mockImplementationOnce(() => new Promise<Response>(() => {}));
    render(<LogsPage />);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    const first = request.mock.lastCall![1].signal;
    fireEvent.change(screen.getByLabelText('From (UTC)'), { target: { value: '2026-03-02' } });
    fireEvent.change(screen.getByLabelText('To (UTC)'), { target: { value: '2026-03-01' } });
    expect(first.aborted).toBe(true);
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
    expect(screen.getByRole('status').textContent).toContain('end date');
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await screen.findByText('wrong account');
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeEnabled();
  });
});

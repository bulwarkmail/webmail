import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/locales/en/common.json';

// The rows for more JMAP servers.

vi.unmock('next-intl');
const router = vi.hoisted(() => ({ replace: () => {}, push: () => {} }));
const steps = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async (url: string, init?: RequestInit) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url === '/api/setup/test-jmap') return json({ status: 'jmap_detected', message: 'JMAP found' });
    if (url === '/api/setup/step') {
      steps.push(JSON.parse(String(init?.body)));
      return json({ ok: true });
    }
    return json({ state: 'bootstrap', authenticated: true, readOnly: false, partialConfig: { appName: 'Bulwark Webmail' } });
  }),
  getPathPrefix: () => '',
  withBasePath: (p: string) => p,
}));
vi.mock('@/lib/setup/browser-reach', () => ({ reachFromBrowser: async () => 'ok' }));
vi.mock('@/lib/setup/url-token', () => ({ takeSetupTokenFromUrl: () => '' }));

const { default: SetupWizardPage } = await import('../page');

describe('setup wizard, additional servers', () => {
  // The wizard split a server row's domains on commas only, so domains typed
  // with spaces between them were stored as one that never matches an
  // address. The admin page splits on commas and spaces.
  it('stores domains typed with spaces between them as separate domains', async () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SetupWizardPage />
      </NextIntlClientProvider>,
    );
    fireEvent.click(await screen.findByLabelText('Stalwart', { exact: false }));
    await screen.findByText(en.setup.server.additional_title);
    fireEvent.change(screen.getByLabelText(en.setup.server.url_label), { target: { value: 'https://mail.example.com' } });
    fireEvent.click(screen.getByRole('button', { name: en.setup.server.add }));
    fireEvent.click(screen.getByRole('button', { name: `+ ${en.setup.server.add_server}` }));
    fireEvent.change(screen.getByLabelText(en.setup.server.id_label), { target: { value: 'second' } });
    fireEvent.change(screen.getByLabelText(en.setup.server.row_url), { target: { value: 'https://other.example.net' } });
    fireEvent.change(screen.getByLabelText(en.setup.server.domains_label), { target: { value: 'one.example two.example,  three.example' } });

    fireEvent.submit(screen.getByRole('button', { name: en.setup.next }).closest('form')!);

    await waitFor(() => expect(steps.length).toBeGreaterThan(0));
    const values = steps[0].values as { jmapServers: Array<{ id: string; domains?: string[] }> };
    expect(values.jmapServers).toEqual([
      expect.objectContaining({ id: 'second', domains: ['one.example', 'two.example', 'three.example'] }),
    ]);
  });

  // Adding a row for another JMAP server used to print "the ID is required"
  // and "the URL is required" in red before anything was typed. The errors
  // now wait until the admin tries to go on.
  it('shows the row errors only after Next', async () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SetupWizardPage />
      </NextIntlClientProvider>,
    );
    fireEvent.click(await screen.findByLabelText('Stalwart', { exact: false }));
    await screen.findByText(en.setup.server.additional_title);
    fireEvent.change(screen.getByLabelText(en.setup.server.url_label), { target: { value: 'https://mail.example.com' } });
    fireEvent.click(screen.getByRole('button', { name: en.setup.server.add }));
    fireEvent.click(screen.getByRole('button', { name: `+ ${en.setup.server.add_server}` }));
    const idRequired = 'Server #1: the ID is required';
    expect(screen.queryByText(idRequired)).toBeNull();

    fireEvent.submit(screen.getByRole('button', { name: en.setup.next }).closest('form')!);
    expect(await screen.findByText(idRequired)).toBeTruthy();
  });
});

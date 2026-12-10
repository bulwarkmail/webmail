import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/locales/en/common.json';

// Adding a row for another JMAP server used to print "the ID is required"
// and "the URL is required" in red before anything was typed. The errors
// now wait until the admin tries to go on.

vi.unmock('next-intl');
const router = vi.hoisted(() => ({ replace: () => {}, push: () => {} }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async () => new Response(
    JSON.stringify({ state: 'bootstrap', authenticated: true, readOnly: false, partialConfig: { appName: 'Bulwark Webmail' } }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )),
  getPathPrefix: () => '',
  withBasePath: (p: string) => p,
}));
vi.mock('@/lib/setup/url-token', () => ({ takeSetupTokenFromUrl: () => '' }));

const { default: SetupWizardPage } = await import('../page');

describe('setup wizard, additional servers', () => {
  it('shows the row errors only after Next', async () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SetupWizardPage />
      </NextIntlClientProvider>,
    );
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

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledLicenseView, LicenseAdminStatus } from '@/lib/license/types';
import { LicensePage } from '../license';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());

// System > Licence: what the page says in each state of the licence, and that
// nothing is sent before the admin clicks.

const feedback = vi.hoisted(() => ({ messages: [] as ({ type: string; text: string } | null)[] }));
vi.mock('@/components/admin/feedback', () => {
  const report = (message: { type: string; text: string } | null) => { feedback.messages.push(message); };
  return { useAdminFeedback: () => report };
});

const DAY = 86_400_000;

function installed(over: Partial<InstalledLicenseView> = {}): InstalledLicenseView {
  return {
    v: 1,
    id: 'lic_Abcdef0123456789',
    customer: 'Example GmbH',
    plan: 'standard',
    seats: 300,
    hosts: ['mail.example.org'],
    entitlements: ['advisories', 'lts', 'support'],
    issuedAt: new Date(Date.now() - 30 * DAY).toISOString(),
    validFrom: new Date(Date.now() - 30 * DAY).toISOString(),
    validUntil: new Date(Date.now() + 200 * DAY).toISOString(),
    validity: 'active',
    daysLeft: 200,
    testKey: false,
    hostCovered: true,
    cancelled: false,
    renews: false,
    ...over,
  };
}

function status(over: Partial<LicenseAdminStatus> = {}): LicenseAdminStatus {
  const license = over.license ?? null;
  return {
    license,
    invalid: false,
    invalidReason: null,
    settingsDamaged: false,
    users: { total: 263, active7d: 180, seats: license?.seats ?? null, over: 0 },
    sync: {
      enabled: true, source: 'file', setting: 'on',
      lastSyncAt: license ? new Date(Date.now() - 5 * 60_000).toISOString() : null,
      lastSyncOk: license ? true : null,
      lastSyncError: null,
      nextScheduledAt: new Date(Date.now() + DAY).toISOString(),
    },
    notices: [],
    serverUrl: 'https://license.test',
    reportPreview: {
      schema: 1, ts: '2026-12-06T10:00:00.000Z', version: '1.23.0', build: 'release', platform: 'docker',
      node_version: '22.0.0', os_family: 'linux', stalwart_version: '1.0.2', features: { calendar: true },
      users: { total_90d: 263, active_7d: 180 }, extensions_installed: 3, themes_installed: 1,
    },
    ...over,
  };
}

let current: LicenseAdminStatus;
let posts: Array<Record<string, unknown>>;
let gets: number;
let postAnswer: { status: number; body: Record<string, unknown> };

beforeEach(() => {
  feedback.messages.length = 0;
  current = status();
  posts = [];
  gets = 0;
  postAnswer = { status: 200, body: { ok: true } };
  window.history.replaceState(null, '', '/admin/license');
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    expect(String(input)).toContain('/api/admin/license');
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(postAnswer.body), { status: postAnswer.status });
    }
    gets++;
    return new Response(JSON.stringify(current), { status: 200 });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function renderPage(): Promise<void> {
  render(<LicensePage />);
  await screen.findByText('What is sent');
}

function errors(): string[] {
  return feedback.messages.filter((m) => m?.type === 'error').map((m) => m!.text);
}

describe('without a licence', () => {
  it('says that Bulwark is free and nothing depends on a licence, and offers three ways to get one', async () => {
    await renderPage();
    expect(screen.getByText(/Every feature works without a licence, and a\s+licence never switches one off/)).toBeTruthy();

    const buy = new URL((screen.getByRole('link', { name: /Get a licence/ }) as HTMLAnchorElement).href);
    expect(`${buy.origin}${buy.pathname}`).toBe('https://license.test/buy');
    expect(buy.searchParams.get('users')).toBe('263');
    expect(buy.searchParams.get('host')).toBe(window.location.host);
    expect(buy.searchParams.get('return')).toBe(`${window.location.origin}/admin/license`);
    expect(screen.getByRole('link', { name: /Get a licence/ }).getAttribute('target')).toBe('_blank');

    expect(screen.getByLabelText('Upload licence file')).toBeTruthy();
    expect(screen.getByLabelText('Activation code')).toBeTruthy();

    expect(screen.queryByText('Customer')).toBeNull();
    expect(screen.queryByRole('link', { name: /Manage subscription/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Remove licence/ })).toBeNull();
    expect(screen.getByTestId('license-users').textContent).toBe('263');
    expect(screen.queryByTestId('license-users-over')).toBeNull();
    expect(screen.queryByText('Notices')).toBeNull();
    expect(posts).toEqual([]);
  });

  it('shows what a sync would send, and syncs nothing', async () => {
    await renderPage();
    expect(JSON.parse(screen.getByTestId('license-report-preview').textContent ?? '')).toEqual(current.reportPreview);
    // Folded away by default: one click shows it, the page isn't a wall of JSON.
    expect((screen.getByTestId('license-report-preview').closest('details') as HTMLDetailsElement).open).toBe(false);
    expect((screen.getByRole('button', { name: /Sync now/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Nothing is sent without a licence/)).toBeTruthy();
    expect(screen.getByText(/separate from the anonymous usage stats/)).toBeTruthy();
  });

  it('has no support form, one sentence and the docs link instead', async () => {
    await renderPage();
    expect(screen.queryByLabelText('Subject')).toBeNull();
    const docs = screen.getByRole('link', { name: /About licences and support/ }) as HTMLAnchorElement;
    expect(docs.href).toBe('https://bulwarkmail.org/docs/licensing');
  });

  it('uploads a licence file as text', async () => {
    await renderPage();
    const file = new File(['# Bulwark licence\nBWL1.dev.abc.def\n'], 'bulwark.lic', { type: 'text/plain' });
    fireEvent.change(screen.getByLabelText('Upload licence file'), { target: { files: [file] } });
    await waitFor(() => expect(posts).toEqual([{ action: 'install', license: '# Bulwark licence\nBWL1.dev.abc.def\n' }]));
    await waitFor(() => expect(feedback.messages).toContainEqual({ type: 'success', text: 'Licence installed.' }));
  });

  it('refuses a file of more than 32 KB without sending it', async () => {
    await renderPage();
    const file = new File(['x'.repeat(32769)], 'photo.lic');
    fireEvent.change(screen.getByLabelText('Upload licence file'), { target: { files: [file] } });
    await waitFor(() => expect(errors()).toHaveLength(1));
    expect(errors()[0]).toBe('This file is too large to be a Bulwark licence (more than 32 KB).');
    expect(posts).toEqual([]);

    fireEvent.change(screen.getByLabelText('Upload licence file'), { target: { files: [new File(['x'.repeat(32768)], 'ok.lic')] } });
    await waitFor(() => expect(posts).toHaveLength(1));
  });

  it('activates with a typed code, in upper case', async () => {
    await renderPage();
    fireEvent.change(screen.getByLabelText('Activation code'), { target: { value: ' bw-abcd-efgh-jklm ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }));
    await waitFor(() => expect(posts).toEqual([{ action: 'activate', code: 'BW-ABCD-EFGH-JKLM' }]));
  });

  it('does not send something that is not a code', async () => {
    await renderPage();
    fireEvent.change(screen.getByLabelText('Activation code'), { target: { value: 'hello world!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }));
    await waitFor(() => expect(errors()).toEqual(['This does not look like an activation code.']));
    expect(posts).toEqual([]);
  });

  it('shows the licence server\'s reason when it refuses', async () => {
    postAnswer = { status: 502, body: { error: 'This code is not known or was already used.' } };
    await renderPage();
    fireEvent.change(screen.getByLabelText('Activation code'), { target: { value: 'BW-0000-0000-0000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }));
    await waitFor(() => expect(errors()).toEqual(['This code is not known or was already used.']));
  });

  it('says a stored licence in a retired format is replaced by the next sync, and syncs on request', async () => {
    current = status({ invalid: true, invalidReason: 'bwl1-retired' });
    await renderPage();
    const note = screen.getByText(/no longer accepts/);
    expect(note.textContent).toContain('The next sync replaces it with the licence in the current format');
    expect(note.textContent).toContain('update Bulwark first');
    expect(screen.queryByText(/can no longer be read/)).toBeNull();
    fireEvent.click(within(note).getByRole('button', { name: 'sync now' }));
    await waitFor(() => expect(posts).toEqual([{ action: 'sync-now' }]));
    expect((screen.getByRole('button', { name: /Sync now/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('says to upload the current file for a licence in a retired format when the sync is off', async () => {
    current = status({ invalid: true, invalidReason: 'bwl1-retired' });
    current.sync = { ...current.sync, enabled: false, setting: 'off' };
    await renderPage();
    const note = screen.getByText(/no longer accepts/);
    expect(note.textContent).not.toContain('next sync');
    expect(note.textContent).toContain('Download the current licence file from the licence portal and upload it');
    expect(within(note).queryByRole('button')).toBeNull();
  });

  it('says when this build\'s licence setting is damaged, and to report it', async () => {
    current = status({ settingsDamaged: true });
    await renderPage();
    expect(screen.getByText(/broken licence setting/).textContent).toContain('only a new release can fix it');
    current = status();
  });

  it('says when a stored licence can no longer be read, and that nothing was switched off', async () => {
    current = status({ invalid: true });
    await renderPage();
    expect(screen.getByText(/can no longer be read/).textContent).toContain('Nothing was switched off');
    expect(screen.getByLabelText('Upload licence file')).toBeTruthy();
  });
});

describe('with a licence', () => {
  it('shows whose it is, what it includes and how to manage it', async () => {
    current = status({ license: installed({ entitlements: ['advisories', 'lts', 'support', 'listing', 'on-site-training'] }) });
    await renderPage();
    expect(screen.getByText('Example GmbH')).toBeTruthy();
    expect(screen.getByText('standard')).toBeTruthy();
    expect(screen.getByText('lic_Abcdef0123456789')).toBeTruthy();
    expect(screen.getByTestId('license-status').textContent).toBe('Active');
    expect(within(screen.getByTestId('license-entitlements')).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Early security notices', 'LTS releases', 'Support with a response time', 'Listing as a supporter', 'on-site-training',
    ]);
    expect(screen.getByText('mail.example.org')).toBeTruthy();
    expect(screen.queryByText('This address is not one of them')).toBeNull();

    const manage = screen.getByRole('link', { name: /Manage subscription/ }) as HTMLAnchorElement;
    expect(manage.href).toBe('https://license.test/account');
    expect(manage.target).toBe('_blank');
    expect(screen.getByLabelText('Replace licence file')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Remove licence/ })).toBeTruthy();

    // The ways in are for a server without a licence.
    expect(screen.queryByRole('link', { name: /Get a licence/ })).toBeNull();
    expect(screen.queryByLabelText('Activation code')).toBeNull();
    expect(screen.queryByText(/Nothing was switched off/)).toBeNull();
  });

  it('counts the users against the licensed number', async () => {
    current = status({ license: installed() });
    await renderPage();
    expect(screen.getByTestId('license-users').textContent).toBe('263 of 300');
    expect(screen.queryByTestId('license-users-over')).toBeNull();
  });

  it('shows the count without a limit when the plan does not count users', async () => {
    current = status({ license: installed({ plan: 'community', seats: null, entitlements: ['advisories'] }) });
    await renderPage();
    expect(screen.getByTestId('license-users').textContent).toBe('263');
    expect(screen.getByText('This plan does not count users.')).toBeTruthy();
    expect(screen.queryByTestId('license-users-over')).toBeNull();
  });

  it('warns about more users than licensed, says nothing is switched off and links to the subscription', async () => {
    const license = installed({ seats: 250 });
    current = status({ license, users: { total: 263, active7d: 180, seats: 250, over: 13 } });
    await renderPage();
    expect(screen.getByTestId('license-users').textContent).toBe('263 of 250');
    const warning = screen.getByTestId('license-users-over');
    expect(warning.textContent).toMatch(/^13 users more than the licence covers\./);
    expect(warning.textContent).toContain('Nothing is switched off');
    const link = within(warning.parentElement!).getByRole('link', { name: /Manage subscription/ }) as HTMLAnchorElement;
    expect(link.href).toBe('https://license.test/account');
    // Still a valid licence: being over the number changes nothing else.
    expect(screen.getByTestId('license-status').textContent).toBe('Active');
  });

  it('says plainly that an expired licence switched nothing off', async () => {
    current = status({
      license: installed({ validity: 'expired', daysLeft: -3, validUntil: new Date(Date.now() - 3 * DAY).toISOString() }),
    });
    await renderPage();
    expect(screen.getByTestId('license-status').textContent).toBe('Expired');
    const note = screen.getByText(/This licence ended on/);
    expect(note.textContent).toContain('Nothing was switched off: every');
    expect(note.textContent).toContain('picks up the new licence with the next daily sync');
    // The licence can still be replaced, managed and removed.
    expect(screen.getByLabelText('Replace licence file')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Manage subscription/ })).toBeTruthy();
  });

  it('tells an expired licence without the daily sync to upload the new file', async () => {
    current = status({ license: installed({ validity: 'expired', daysLeft: -3 }) });
    current.sync = { ...current.sync, enabled: false, setting: 'off' };
    await renderPage();
    expect(screen.getByText(/This licence ended on/).textContent).toContain('upload the new licence file here');
  });

  it.each([
    ['30 days before the end', { daysLeft: 30 }, 'Ends in 30 days'],
    ['the last day', { daysLeft: 1 }, 'Ends in 1 day'],
    ['31 days before the end', { daysLeft: 31 }, 'Active'],
    ['a subscription paid monthly, which renews by itself', { daysLeft: 20, renews: true }, 'Active'],
    ['a renewing subscription that was cancelled', { daysLeft: 20, renews: true, cancelled: true }, 'Subscription ended'],
    ['a cancelled subscription', { cancelled: true }, 'Subscription ended'],
    ['a licence that starts later', { validity: 'not-yet-valid' as const }, 'Not valid yet'],
    ['a cancelled subscription after its end', { cancelled: true, validity: 'expired' as const, daysLeft: -1 }, 'Expired'],
  ])('shows the status for %s', async (_name, over, label) => {
    current = status({ license: installed(over) });
    await renderPage();
    expect(screen.getByTestId('license-status').textContent).toBe(label);
  });

  it('marks a licence signed by a test key', async () => {
    current = status({ license: installed({ testKey: true }) });
    await renderPage();
    expect(within(screen.getByTestId('license-status')).getByText('Signed by a test key')).toBeTruthy();
  });

  it('warns when this address is not one of the licensed hosts', async () => {
    current = status({ license: installed({ hostCovered: false }) });
    await renderPage();
    expect(screen.getByText('This address is not one of them')).toBeTruthy();
    expect(screen.getByText(/an address the licence does not name\. Nothing is switched off/)).toBeTruthy();
  });

  it('removes the licence only after the confirmation', async () => {
    current = status({ license: installed() });
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: /Remove licence/ }));
    const dialog = await screen.findByRole('group', { name: /Remove this licence\?/ });
    expect(dialog.textContent).toContain('Every feature keeps working');
    expect(posts).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(posts).toEqual([{ action: 'remove' }]));
  });

  it('keeps the licence when the confirmation is cancelled', async () => {
    current = status({ license: installed() });
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: /Remove licence/ }));
    const dialog = await screen.findByRole('group', { name: /Remove this licence\?/ });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(posts).toEqual([]);
  });
});

describe('the daily sync', () => {
  it('shows the last sync and switches off with one click', async () => {
    current = status({ license: installed() });
    await renderPage();
    expect(screen.getByTestId('license-last-sync').textContent).toBe('5 min agoOK');
    const toggle = screen.getByRole('switch', { name: 'Sync with the licence server once a day' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    await waitFor(() => expect(posts).toEqual([{ action: 'set-sync', enabled: false }]));
  });

  it('shows why the last sync failed', async () => {
    current = status({ license: installed() });
    current.sync = { ...current.sync, lastSyncOk: false, lastSyncError: 'getaddrinfo ENOTFOUND license.test' };
    await renderPage();
    expect(screen.getByTestId('license-last-sync').textContent).toContain('Failed');
    expect(screen.getByText('Failed: getaddrinfo ENOTFOUND license.test')).toBeTruthy();
  });

  it('syncs now on request', async () => {
    current = status({ license: installed() });
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: /Sync now/ }));
    await waitFor(() => expect(posts).toEqual([{ action: 'sync-now' }]));
  });

  it.each([
    ['env' as const, /Switched off by the BULWARK_LICENSE_SYNC environment variable/],
    ['no-third-party' as const, /Off while no third-party traffic is on/],
  ])('locks the switch with the reason when %s decides', async (source, reason) => {
    current = status({ license: installed() });
    current.sync = { ...current.sync, enabled: false, source };
    await renderPage();
    const toggle = screen.getByRole('switch', { name: 'Sync with the licence server once a day' }) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(reason)).toBeTruthy();
    expect((screen.getByRole('button', { name: /Sync now/ }) as HTMLButtonElement).disabled).toBe(true);
    // Support requests go to the licence server too.
    expect(screen.queryByLabelText('Subject')).toBeNull();
    expect(screen.getByText(/Write to the support address from your contract instead/)).toBeTruthy();
  });
});

describe('notices', () => {
  it('lists them with date and link', async () => {
    current = status({
      license: installed(),
      notices: [
        { id: 'sec-2027-01', kind: 'security-release', text: 'A security release is planned.', date: '2027-01-12', url: 'https://bulwarkmail.org/security/2027-01' },
        { id: 'info-1', kind: 'info', text: 'The LTS line moves to 1.24.', date: null, url: null },
      ],
    });
    await renderPage();
    const rows = screen.getAllByTestId('license-notice');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('A security release is planned.');
    expect(rows[0].textContent).toContain('2027');
    expect((within(rows[0]).getByRole('link') as HTMLAnchorElement).href).toBe('https://bulwarkmail.org/security/2027-01');
    expect(within(rows[1]).queryByRole('link')).toBeNull();
  });
});

describe('support', () => {
  it('sends a request with diagnostics ticked by default and shows the reference', async () => {
    current = status({ license: installed() });
    postAnswer = { status: 200, body: { ok: true, reference: 'BW-1042' } };
    await renderPage();
    const diagnostics = screen.getByRole('checkbox', { name: /Include diagnostics/ }) as HTMLInputElement;
    expect(diagnostics.checked).toBe(true);
    const send = screen.getByRole('button', { name: /Send request/ }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Calendar' } });
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'It does not load.' } });
    fireEvent.change(screen.getByLabelText('Reply to'), { target: { value: ' admin@example.org ' } });
    expect(send.disabled).toBe(false);
    fireEvent.click(send);

    await waitFor(() => expect(posts).toEqual([{
      action: 'support', subject: 'Calendar', message: 'It does not load.', replyTo: 'admin@example.org', includeDiagnostics: true,
    }]));
    const sent = await screen.findByTestId('license-support-sent');
    expect(sent.textContent).toContain('Reference: BW-1042');
    expect(sent.textContent).toContain('admin@example.org');
    expect((screen.getByLabelText('Subject') as HTMLInputElement).value).toBe('');
  });

  it('leaves the diagnostics out when the box is unticked, and keeps the text when sending fails', async () => {
    current = status({ license: installed() });
    postAnswer = { status: 502, body: { error: 'Too many requests today.' } };
    await renderPage();
    fireEvent.click(screen.getByRole('checkbox', { name: /Include diagnostics/ }));
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Calendar' } });
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'It does not load.' } });
    fireEvent.change(screen.getByLabelText('Reply to'), { target: { value: 'admin@example.org' } });
    fireEvent.click(screen.getByRole('button', { name: /Send request/ }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].includeDiagnostics).toBe(false);
    await waitFor(() => expect(errors()).toEqual(['Too many requests today.']));
    expect(screen.queryByTestId('license-support-sent')).toBeNull();
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('It does not load.');
  });

  it('has no form when the licence does not include support', async () => {
    current = status({ license: installed({ entitlements: ['advisories', 'lts'] }) });
    await renderPage();
    expect(screen.queryByLabelText('Subject')).toBeNull();
    expect(screen.getByRole('link', { name: /About licences and support/ })).toBeTruthy();
  });
});

describe('an activation link', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/admin/license?activate=bw-abcd-efgh-jklm&from=shop');
  });

  it('asks first and sends nothing before the click', async () => {
    await renderPage();
    const card = await screen.findByTestId('license-activation-confirm');
    expect(card.textContent).toContain('Activate the licence for code BW-ABCD-EFGH-JKLM on this server?');
    expect(card.textContent).toContain('license.test');
    // Give anything that would fire by itself the time to do so.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(posts).toEqual([]);
    expect(gets).toBe(1);
    expect(window.location.search).toContain('activate=');

    fireEvent.click(within(card).getByRole('button', { name: 'Activate' }));
    await waitFor(() => expect(posts).toEqual([{ action: 'activate', code: 'BW-ABCD-EFGH-JKLM', via: 'link' }]));
    await waitFor(() => expect(screen.queryByTestId('license-activation-confirm')).toBeNull());
    expect(window.location.search).toBe('?from=shop');
    expect(window.location.pathname).toBe('/admin/license');
  });

  it('activates nothing on Cancel and drops the code from the address', async () => {
    await renderPage();
    const card = await screen.findByTestId('license-activation-confirm');
    fireEvent.click(within(card).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('license-activation-confirm')).toBeNull();
    expect(window.location.search).toBe('?from=shop');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(posts).toEqual([]);
  });

  it('keeps the code in the field when the activation fails', async () => {
    postAnswer = { status: 502, body: { error: 'fetch failed' } };
    await renderPage();
    fireEvent.click(within(await screen.findByTestId('license-activation-confirm')).getByRole('button', { name: 'Activate' }));
    await waitFor(() => expect(errors()).toEqual(['fetch failed']));
    await waitFor(() => expect((screen.getByLabelText('Activation code') as HTMLInputElement).value).toBe('BW-ABCD-EFGH-JKLM'));
    expect(screen.queryByTestId('license-activation-confirm')).toBeNull();
    expect(window.location.search).toBe('?from=shop');
  });

  it('does not ask for a link whose code is not one', async () => {
    window.history.replaceState(null, '', '/admin/license?activate=%3Cscript%3E');
    await renderPage();
    expect(screen.queryByTestId('license-activation-confirm')).toBeNull();
    expect(window.location.search).toBe('');
    expect(errors()).toEqual(['The activation link is not valid. Enter the code by hand.']);
    expect(posts).toEqual([]);
  });
});

it('shows whose licence an activation link brings and installs it only after a second yes', async () => {
  window.history.replaceState(null, '', '/admin/license?activate=BW-ABCD-EFGH-JKLM');
  const license = { id: 'lic_Zyxwvu9876543210', customer: 'Somebody Else', plan: 'standard', hosts: [], validUntil: '2028-01-01T00:00:00.000Z' };
  postAnswer = { status: 200, body: { ok: true, license: 'BWL-text', confirm: { license, hostCovered: true, replaces: false, current: null } } };
  render(<LicensePage />);
  fireEvent.click(within(await screen.findByTestId('license-activation-confirm')).getByRole('button', { name: 'Activate' }));

  const question = await screen.findByTestId('license-question');
  expect(question.textContent).toContain('Somebody Else');
  expect(question.textContent).toContain('used up');
  expect(feedback.messages.filter((m) => m?.type === 'success')).toEqual([]);

  postAnswer = { status: 200, body: { ok: true } };
  fireEvent.click(within(question).getByRole('button', { name: 'Activate' }));
  await waitFor(() => expect(screen.queryByTestId('license-question')).toBeNull());
  expect(posts).toEqual([
    { action: 'activate', code: 'BW-ABCD-EFGH-JKLM', via: 'link' },
    { action: 'install', license: 'BWL-text', confirm: license.id },
  ]);
});

it('says a code is used up only in the question that code brought', async () => {
  const license = { id: 'lic_Zyxwvu9876543210', customer: 'Somebody Else', plan: 'standard', hosts: [], validUntil: '2028-01-01T00:00:00.000Z' };
  const confirm = { license, hostCovered: true, replaces: false, current: null };
  window.history.replaceState(null, '', '/admin/license?activate=BW-ABCD-EFGH-JKLM');
  postAnswer = { status: 200, body: { ok: true, license: 'BWL-text', confirm } };
  const { container } = render(<LicensePage />);
  fireEvent.click(within(await screen.findByTestId('license-activation-confirm')).getByRole('button', { name: 'Activate' }));
  const first = await screen.findByTestId('license-question');

  // Asked again, as when the licence changed meanwhile: still that code's question.
  postAnswer = { status: 200, body: { ok: true, confirm: { ...confirm, license: { ...license, customer: 'Third Party' } } } };
  fireEvent.click(within(first).getByRole('button', { name: 'Activate' }));
  await waitFor(() => expect(screen.getByTestId('license-question').textContent).toContain('Third Party'));
  expect(screen.getByTestId('license-question').textContent).toContain('used up');

  postAnswer = { status: 200, body: { ok: true, confirm: { ...confirm, license: { ...license, customer: 'From a file' } } } };
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(['BWL-other'], 'other.lic')] } });
  await waitFor(() => expect(screen.getByTestId('license-question').textContent).toContain('From a file'));
  expect(screen.getByTestId('license-question').textContent).not.toContain('used up');
});

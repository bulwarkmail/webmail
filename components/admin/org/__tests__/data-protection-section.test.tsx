import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/locales/en/common.json';
import { DataProtectionSection } from '../sections/data-protection-section';
import { useOrgPolicyDraft } from '../use-org-policy-draft';

vi.unmock('next-intl');

const apiFetch = vi.hoisted(() => vi.fn(async () => Response.json({})));
vi.mock('@/lib/browser-navigation', () => ({ apiFetch, withBasePath: (path: string) => path, getPathPrefix: () => '' }));

function Harness() {
  const draft = useOrgPolicyDraft('test');
  if (draft.loading) return null;
  return <DataProtectionSection draft={draft} />;
}

afterEach(() => vi.unstubAllGlobals());

function renderSection(messages: typeof en = en) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <Harness />
    </NextIntlClientProvider>,
  );
}

it('simulates a draft locally without sending the sample or saving the policy', async () => {
  renderSection();
  fireEvent.click(await screen.findByText('Add a rule'));
  fireEvent.change(screen.getByLabelText('Condition'), { target: { value: 'phrase' } });
  fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'block' } });
  fireEvent.change(screen.getByLabelText(/Phrase/), { target: { value: 'design' } });
  fireEvent.change(screen.getByLabelText(/Explain/), { target: { value: 'Review the project name.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add to draft' }));
  fireEvent.click(screen.getByText('Test draft rules locally'));
  fireEvent.change(screen.getByLabelText('Sample text'), { target: { value: 'New design' } });
  expect(screen.getByRole('status')).toHaveTextContent('Block in Bulwark: Review the project name.');
  fireEvent.click(screen.getByLabelText('External recipient'));
  expect(screen.getByRole('status')).toHaveTextContent('No matching rule');
  expect(apiFetch).toHaveBeenCalledTimes(1);
});

it('adds a rule over plain http, where browsers have no crypto.randomUUID', async () => {
  vi.stubGlobal('crypto', { getRandomValues: <T extends Uint8Array>(bytes: T) => bytes.fill(7) });
  renderSection();
  fireEvent.click(await screen.findByText('Add a rule'));
  fireEvent.change(screen.getByLabelText('Condition'), { target: { value: 'phrase' } });
  fireEvent.change(screen.getByLabelText(/Phrase/), { target: { value: 'design' } });
  fireEvent.change(screen.getByLabelText(/Explain/), { target: { value: 'Review the project name.' } });
  const rules = screen.queryAllByRole('listitem').length;
  fireEvent.click(screen.getByRole('button', { name: 'Add to draft' }));
  expect(screen.getAllByRole('listitem')).toHaveLength(rules + 1);
});

it('takes its text from the catalog, so other languages can translate it', async () => {
  // Every string of this section marked, and its name in the admin
  // navigation, so English left in the component shows.
  const marked = Object.fromEntries(
    Object.entries(en.admin.org.data_protection).map(([key, value]) => [key, `[${value}]`]),
  );
  const security = { ...en.admin.nav.sections['org-security'], 'data-protection': `[${en.admin.nav.sections['org-security']['data-protection']}]` };
  const nav = { ...en.admin.nav, sections: { ...en.admin.nav.sections, 'org-security': security } };
  const messages = { ...en, admin: { ...en.admin, nav, org: { ...en.admin.org, data_protection: marked } } } as typeof en;
  renderSection(messages);
  expect(await screen.findByText('[Data loss prevention]')).toBeInTheDocument();
  fireEvent.click(screen.getByText('[Add a rule]'));
  fireEvent.change(screen.getByLabelText('[Condition]'), { target: { value: 'attachment' } });
  expect(screen.getByRole('option', { name: '[Attachment]' })).toBeInTheDocument();
  expect(screen.getByRole('option', { name: '[Require confirmation]' })).toBeInTheDocument();
  expect(screen.getByLabelText('[Minimum bytes]')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('[Minimum bytes]'), { target: { value: '10' } });
  fireEvent.change(screen.getByLabelText('[Explain what the sender should do]'), { target: { value: 'Too large.' } });
  fireEvent.click(screen.getByRole('button', { name: '[Add to draft]' }));
  expect(screen.getByText('[[Attachment]: [Notify sender]]')).toBeInTheDocument();
  expect(screen.getByText(/\[10 bytes or more\]/)).toBeInTheDocument();
  fireEvent.click(screen.getByText('[Test draft rules locally]'));
  expect(screen.getByRole('status')).toHaveTextContent('[No matching rule]');
});

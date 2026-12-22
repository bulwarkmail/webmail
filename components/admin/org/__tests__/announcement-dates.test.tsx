import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// Organisation > Notices > Announcement: its dates in the date field of #2167.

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

const puts: Array<Record<string, unknown>> = [];
let stored: Record<string, unknown> = {};
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body));
      puts.push(body);
      stored = body;
      return new Response('{"ok":true}');
    }
    return new Response(JSON.stringify(stored));
  }),
  withBasePath: (p: string) => p,
  getPathPrefix: () => '',
}));

import { AnnouncementSection } from '../sections/announcement-section';
import { useOrgPolicyDraft, useOrgScopeStore, EVERYONE } from '../use-org-policy-draft';

const POLICY = {
  restrictions: {}, features: {}, defaults: {}, themePolicy: {},
  forceEnabledPlugins: [], forceEnabledThemes: [],
  organisation: { announcement: { id: 'a1', text: { en: 'Maintenance' }, fallbackLocale: 'en', endsAt: '2026-12-31T12:00:00.000Z' } },
  scopes: [{ id: 'field', label: 'Field staff', match: { groups: ['field@example.org'] }, policy: {} }],
};

let latest: ReturnType<typeof useOrgPolicyDraft> | null = null;
function Harness() {
  const draft = useOrgPolicyDraft('test');
  latest = draft;
  if (draft.loading) return null;
  return <AnnouncementSection draft={draft} />;
}

async function renderSection() {
  render(<Harness />);
  await waitFor(() => expect(screen.getByRole('group', { name: 'Show until' })).toBeInTheDocument());
}

beforeEach(() => {
  puts.length = 0;
  stored = JSON.parse(JSON.stringify(POLICY));
  latest = null;
  useOrgScopeStore.setState({ scopeId: EVERYONE });
});

describe('Announcement dates', () => {
  it('stops the save while a typed date can\'t be read, instead of keeping the previous one', async () => {
    await renderSection();
    const date = within(screen.getByRole('group', { name: 'Show until' })).getAllByRole('textbox')[0];
    fireEvent.change(date, { target: { value: 'next week' } });
    await act(async () => { await latest!.save(); });
    expect(puts).toHaveLength(0);
    expect(date).toHaveFocus();

    fireEvent.change(date, { target: { value: '2027-01-15' } });
    await act(async () => { await latest!.save(); });
    expect((puts[0].organisation as { announcement: { endsAt: string } }).announcement.endsAt).toMatch(/^2027-01-1/);
  });
});

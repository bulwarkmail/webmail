import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';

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

// Organisation > Notices > Announcement: the languages are named by the
// browser in the admin's language (as before for English), the severities
// by id from the catalog.

let stored: Record<string, unknown> = {};
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async () => new Response(JSON.stringify(stored))),
  withBasePath: (p: string) => p,
  getPathPrefix: () => '',
}));

import { AnnouncementSection } from '../sections/announcement-section';
import { useOrgPolicyDraft, useOrgScopeStore, EVERYONE } from '../use-org-policy-draft';

const POLICY = {
  restrictions: {}, features: {}, defaults: {}, themePolicy: {},
  forceEnabledPlugins: [], forceEnabledThemes: [],
};

function Harness() {
  const draft = useOrgPolicyDraft('test');
  if (draft.loading) return null;
  return <AnnouncementSection draft={draft} />;
}

beforeEach(() => {
  useOrgScopeStore.setState({ scopeId: EVERYONE });
});

describe('Announcement section', () => {
  it('names languages and severities in the admin language', async () => {
    stored = {
      ...POLICY,
      organisation: {
        announcement: {
          id: 'a1b2c3d4e5f6', severity: 'warning', fallbackLocale: 'en', startsAt: '', endsAt: '', dismissible: true,
          text: { en: 'Maintenance tonight', nb: 'Vedlikehold i kveld', 'zh-TW': 'Maintenance' },
        },
      },
    };
    render(<Harness />);
    const languages = await screen.findByRole('group', { name: 'Languages' });
    expect(within(languages).getAllByRole('button').map((b) => b.textContent)).toEqual(['English', 'Norwegian', 'Chinese (Traditional)']);
    expect(within(screen.getByTestId('org-announcement-add-language')).getByRole('option', { name: 'Chinese (Simplified)' })).toBeInTheDocument();
    expect(screen.getByLabelText('Text in English')).toHaveValue('Maintenance tonight');
    const severity = screen.getByTestId('org-announcement-severity');
    expect(within(severity).getAllByRole('option').map((o) => o.textContent)).toEqual(['Information', 'Warning', 'Critical']);
    expect(screen.getByText('Amber. For maintenance and things users have to do.')).toBeInTheDocument();
  });
});

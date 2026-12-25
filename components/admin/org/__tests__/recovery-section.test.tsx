import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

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

// Organisation > Sharing > Deleted items: the days limit per scope, the
// deletedItemsRecovery hide switch, and what Stalwart needs for it to work.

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

import { RecoverySection } from '../sections/recovery-section';
import { useOrgPolicyDraft, useOrgScopeStore, EVERYONE } from '../use-org-policy-draft';

const POLICY = {
  restrictions: {}, features: {}, defaults: {}, themePolicy: {},
  forceEnabledPlugins: [], forceEnabledThemes: [],
  organisation: {},
};

let latest: ReturnType<typeof useOrgPolicyDraft> | null = null;
function Harness() {
  const draft = useOrgPolicyDraft('test');
  latest = draft;
  if (draft.loading) return null;
  return <RecoverySection draft={draft} />;
}

async function renderSection() {
  render(<Harness />);
  await waitFor(() => expect(screen.getByTestId('org-recovery-requirements')).toBeInTheDocument());
}

beforeEach(() => {
  puts.length = 0;
  stored = JSON.parse(JSON.stringify(POLICY));
  latest = null;
  useOrgScopeStore.setState({ scopeId: EVERYONE });
});

describe('Recover deleted items section', () => {
  it('saves the days limit, with empty meaning everything the server keeps', async () => {
    await renderSection();
    const field = screen.getByLabelText('Show deleted mail of the last (days)') as HTMLInputElement;
    expect(field.value).toBe('');
    fireEvent.change(field, { target: { value: '14' } });
    await act(async () => { await latest!.save(); });
    expect((puts[0].organisation as { recovery: unknown }).recovery).toEqual({ days: 14 });
    fireEvent.change(field, { target: { value: '' } });
    expect(latest!.orgValue('recovery', 'days').value).toBe(0);
  });

  it('hides the feature for users through deletedItemsRecovery', async () => {
    await renderSection();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hide' }));
    expect(latest!.restriction('deletedItemsRecovery').value).toEqual({ hidden: true });
  });
});

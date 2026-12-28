import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('next-intl', async () => {
  const { createTranslator } = await import('use-intl/core');
  const messages = (await import('@/locales/en/common.json')).default;
  return {
    useTranslations: (namespace?: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }),
    useLocale: () => 'en',
  };
});

// Organisation > Sharing > Delegates: the rights any share dialog offers.

const POLICY = { restrictions: {}, features: {}, defaults: {}, themePolicy: {}, forceEnabledPlugins: [], forceEnabledThemes: [], organisation: {}, scopes: [] };
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async () => new Response(JSON.stringify(POLICY))),
  withBasePath: (p: string) => p,
  getPathPrefix: () => '',
}));

import { DelegatesSection } from '../sections/delegates-section';
import { useOrgPolicyDraft, useOrgScopeStore, EVERYONE } from '../use-org-policy-draft';

let latest: ReturnType<typeof useOrgPolicyDraft> | null = null;
function Harness() {
  const draft = useOrgPolicyDraft('test');
  latest = draft;
  return draft.loading ? null : <DelegatesSection draft={draft} />;
}

beforeEach(() => useOrgScopeStore.setState({ scopeId: EVERYONE }));

describe('Delegates section', () => {
  it("doesn't let the last sharing right be unticked, which would lift the limit", async () => {
    render(<Harness />);
    const read = await screen.findByRole('checkbox', { name: 'Read' });
    const write = screen.getByRole('checkbox', { name: 'Read and write' });
    fireEvent.click(write);
    expect(write).not.toBeChecked();
    expect(read).toBeDisabled();
    expect(latest!.restriction('sharingRights').value).toEqual({ allowedValues: ['read'] });
    fireEvent.click(write);
    expect(read).toBeEnabled();
  });
});

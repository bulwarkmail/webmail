import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());

// Organisation > Import a file: the preview of a policy file, and Replace, which must not drop unsaved edits.

const PREVIEW_URL = '/api/admin/policy/file?preview=1';
vi.mock('@/lib/browser-navigation', async () => (await import('./helpers/policy-server')).policyServer({
  [PREVIEW_URL]: () => ({
    summary: {
      scopes: { added: [], changed: [], removed: [] },
      features: { added: [], changed: [], removed: [] },
      restrictions: { added: ['contrast'], changed: [], removed: [] },
      defaults: { added: [], changed: [], removed: [] },
      organisation: { added: [], changed: [], removed: [] },
      other: [],
      unchanged: false,
    },
  }),
}));

import { PolicyFileSection } from '../policy-file-section';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { harness, latest, resetDraft } from './helpers/draft-harness';
import { storePolicy } from './helpers/policy-server';

const POLICY = {
  restrictions: {}, features: {}, defaults: {}, themePolicy: {},
  forceEnabledPlugins: [], forceEnabledThemes: [],
  organisation: {},
};

/** The import section, plus a control that makes an unsaved edit to the draft. */
function Page({ draft }: { draft: OrgPolicyDraft }) {
  return (
    <>
      <PolicyFileSection draft={draft} />
      <button type="button" onClick={() => draft.update((p) => { p.restrictions.contrast = { locked: true }; })}>
        Make an edit
      </button>
    </>
  );
}

const Harness = harness(Page);

beforeEach(() => {
  storePolicy(POLICY);
  resetDraft();
});

describe('Import a policy file', () => {
  it('keeps Replace off while the draft has unsaved changes', async () => {
    render(<Harness />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Import a file' })).toBeEnabled());

    // Pick a file while the draft is clean: the preview shows what it would change.
    const file = new File(['{"restrictions":{"contrast":{"locked":true}}}'], 'policy.json', { type: 'application/json' });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Policy file to import'), { target: { files: [file] } });
    });
    const replace = await screen.findByRole('button', { name: 'Replace the current policy' });
    expect(replace).toBeEnabled();

    // Edit the draft without saving: Replace would drop that edit, so it must be off.
    fireEvent.click(screen.getByRole('button', { name: 'Make an edit' }));
    expect(latest!.dirty).toBe(true);
    expect(screen.getByRole('button', { name: 'Replace the current policy' })).toBeDisabled();
  });
});

import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ScopeBar } from '../org-page';
import { EVERYONE, type OrgPolicyDraft } from '../use-org-policy-draft';

// The test setup's next-intl mock returns keys (everyone, manage_scopes).
// UI pass 2026-12-10: with no domains or groups the bar was a box around one
// selected "Everyone" chip, a choice with nothing to choose from.

const draft = (scopes: OrgPolicyDraft['scopes']) => ({
  scopes,
  scopeId: EVERYONE,
  scope: null,
  setScopeId: vi.fn(),
}) as unknown as OrgPolicyDraft;

describe('ScopeBar', () => {
  it('says in one line who the page applies to while there are no domains or groups', () => {
    render(<ScopeBar draft={draft([])} />);
    expect(screen.getByTestId('org-scope-bar')).toHaveTextContent('applies_to everyone');
    expect(screen.queryByRole('button', { name: 'everyone' })).toBeNull();
    expect(screen.getByRole('link', { name: 'manage_scopes' })).toBeInTheDocument();
  });

  it('offers a chip per scope once there is one', () => {
    render(<ScopeBar draft={draft([{ id: 'sales', label: 'Sales', match: { groups: ['sales@example.com'] }, policy: {} }] as OrgPolicyDraft['scopes'])} />);
    expect(screen.getByRole('button', { name: 'everyone' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Sales' })).toBeInTheDocument();
  });
});

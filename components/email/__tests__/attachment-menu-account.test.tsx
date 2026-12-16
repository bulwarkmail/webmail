import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { resetActions, setActionDispatcher, setPluginActions } from '@/lib/plugin-sandbox/actions';
import { slotPropsFor } from '@/lib/plugin-sandbox/permissions';
import type { InstalledPlugin } from '@/lib/plugin-types';

// An attachment's plugin menu names the message's account when it isn't the
// user's own, as the row and reader actions do, so a plugin can read an
// attachment of a team or shared mailbox (e-invoice).

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@/components/plugins/plugin-actions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/plugins/plugin-actions')>();
  return { ...actual, useMessageActionTarget: () => ({ accountId: 'team-acc', accountKind: 'group', keywords: [] }) };
});

const { AttachmentPluginMenu } = await import('../reader-plugin-surfaces');

afterEach(() => { resetActions(); setActionDispatcher(null); });

describe('attachment-menu account', () => {
  it('hands the click the message\'s account', async () => {
    const dispatch = vi.fn(async () => {});
    setActionDispatcher(dispatch);
    act(() => setPluginActions('inv', 'Invoices', 'attachment-menu', [{ id: 'read', label: 'Read invoice' }]));
    render(<AttachmentPluginMenu emailId="e1" email={{ id: 'e1', keywords: {}, sourceAccountId: 'team-acc' } as never} attachment={{ blobId: 'b1', name: 'x.pdf', type: 'application/pdf', size: 5 }} />);
    fireEvent.click(document.querySelector('[data-attachment-plugin-menu]')!);
    await act(async () => { fireEvent.click(await screen.findByRole('menuitem', { name: 'Read invoice' })); });
    expect(dispatch).toHaveBeenCalledWith('inv', 'attachment-menu', 'read', expect.objectContaining({ emailId: 'e1', accountId: 'team-acc', blobId: 'b1' }));
  });

  it('lets a plugin with email:read see it', () => {
    const plugin = { id: 'inv', permissions: ['email:read'], grantedPermissions: ['email:read'] } as unknown as InstalledPlugin;
    expect(slotPropsFor(plugin, 'attachment-menu', { emailId: 'e1', accountId: 'team-acc' })).toEqual({ emailId: 'e1', accountId: 'team-acc' });
  });
});

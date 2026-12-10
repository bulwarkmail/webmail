import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import type { Email } from '@/lib/jmap/types';

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/email/brand-verified-badge', () => ({ BrandVerifiedBadge: () => null }));
vi.mock('../external-sender-chip', () => ({ ExternalSenderChip: () => null }));
vi.mock('../received-label-chip', () => ({ ReceivedLabelChip: () => null }));
vi.mock('../recipient-popover', () => ({
  RecipientPopover: ({ email }: { email: string }) => <span>{email}</span>,
}));

import { MessageDetailsPanel } from '../message-details';

const email = {
  id: 'm1',
  subject: 'Hello',
  from: [{ name: 'Anna', email: 'anna@example.com' }],
  to: [{ name: 'Ben', email: 'ben@example.com' }],
  receivedAt: '2026-12-01T10:00:00Z',
  sentAt: '2026-12-01T09:59:00Z',
  messageId: ['<m1@example.com>'],
  size: 1234,
  mailboxIds: {},
  keywords: {},
  threadId: 't1',
  blobId: 'b1',
  preview: '',
} as unknown as Email;

function Panel() {
  return (
    <MessageDetailsPanel
      email={email}
      timeFormat="24h"
      attachments={[]}
      listHeaders={null}
      pluginEmailView={null}
      hasPluginSection={false}
    />
  );
}

describe('MessageDetailsPanel', () => {
  it('keeps its rows mounted when it renders again', () => {
    const { rerender } = render(<Panel />);
    const before = screen.getAllByText('anna@example.com')[0].closest('dd');
    expect(before).not.toBeNull();
    rerender(<Panel />);
    // A component declared inside the panel is a new type on every render,
    // and React replaces the rows it draws, popovers and focus included.
    expect(screen.getAllByText('anna@example.com')[0].closest('dd')).toBe(before);
  });
});

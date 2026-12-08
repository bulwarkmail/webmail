import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ContactGroupDetail } from '../contact-group-detail';
import type { ContactCard } from '@/lib/jmap/types';

// A group's members named by a mailto: address only, with no card, are shown
// and mailed with the others (#1971).

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key),
}));

const group = { id: 'g', kind: 'group', addressBookIds: {}, name: { full: 'Team' } } as ContactCard;

describe('a group page with members by address', () => {
  it('lists the addresses, counts them and offers mailing the group', () => {
    render(
      <ContactGroupDetail
        group={group} members={[]} addressMembers={['bob@example.com']} onComposeGroup={vi.fn()}
        onEdit={vi.fn()} onDelete={vi.fn()} onRemoveMember={vi.fn()} onSelectMember={vi.fn()}
      />,
    );
    expect(screen.getByText('bob@example.com')).toBeTruthy();
    expect(screen.getByText('groups.member_count:{"count":1}')).toBeTruthy();
    expect(screen.queryByText('groups.no_members')).toBeNull();
    expect(screen.getByText('groups.send_email_to')).toBeTruthy();
  });
});

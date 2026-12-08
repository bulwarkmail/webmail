import { render, screen } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import type { ContactCard } from '@/lib/jmap/types';
import { useContactStore } from '@/stores/contact-store';
import { RecipientPopover } from '../recipient-popover';

// A message header often carries the address alone ("alice@…"), while
// the address book knows the person. The header showed the bare address
// where a desktop mail app showed the saved name.

function card(overrides: Partial<ContactCard>): ContactCard {
  return {
    id: 'c1',
    name: { full: 'Zhang San' },
    emails: { e1: { address: 'zhangsan@example.com' } },
    ...overrides,
  } as unknown as ContactCard;
}

describe('a recipient with no name in the header', () => {
  beforeEach(() => {
    useContactStore.setState({ contacts: [] });
  });

  it('shows the name saved for its address', () => {
    useContactStore.setState({
      contacts: [card({ name: { full: '张三' } })],
    });
    render(<RecipientPopover email="zhangsan@example.com" />);
    expect(screen.getByRole('button', { name: '张三' })).toBeInTheDocument();
  });

  it('matches the address regardless of case', () => {
    useContactStore.setState({
      contacts: [card({ name: { full: '张三' }, emails: { e1: { address: 'ZhangSan@Example.com' } } })],
    });
    render(<RecipientPopover email="zhangsan@example.com" />);
    expect(screen.getByRole('button', { name: '张三' })).toBeInTheDocument();
  });

  it('keeps the address when the card carries no name of its own', () => {
    useContactStore.setState({
      contacts: [card({ name: undefined as never })],
    });
    render(<RecipientPopover email="zhangsan@example.com" />);
    expect(screen.getByRole('button', { name: 'zhangsan@example.com' })).toBeInTheDocument();
  });

  it('lets the header name win over the saved one', () => {
    useContactStore.setState({
      contacts: [card({ name: { full: 'Saved Name' } })],
    });
    render(<RecipientPopover name="Header Name" email="zhangsan@example.com" />);
    expect(screen.getByRole('button', { name: 'Header Name' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Saved Name' })).toBeNull();
  });

  it('lets "me" win over the saved name', () => {
    useContactStore.setState({
      contacts: [card({ name: { full: 'Saved Name' } })],
    });
    render(<RecipientPopover displayLabel="me" email="zhangsan@example.com" />);
    expect(screen.getByRole('button', { name: 'me' })).toBeInTheDocument();
  });
});

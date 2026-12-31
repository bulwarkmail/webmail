import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { EmailTemplate } from '@/lib/template-types';
import { TemplateForm } from '../template-form';

// A team template belongs to the group, so its sender is an address, not
// one member's identity id. The author can use the mailbox itself, leave the
// sender to each member, or name a fixed address.

const base: EmailTemplate = {
  id: 't1',
  name: 'Team reply',
  subject: '',
  body: 'Hello',
  isHTML: false,
  category: '',
  isFavorite: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function openForm(onSave = vi.fn(), template?: EmailTemplate) {
  render(
    <TemplateForm
      template={template}
      shared
      sharedMailboxEmail="team@example.org"
      onSave={onSave}
      onCancel={vi.fn()}
    />,
  );
  fireEvent.change(screen.getByPlaceholderText('name_placeholder'), { target: { value: 'Team reply' } });
  return { onSave, sender: screen.getByLabelText('identity') as HTMLSelectElement };
}

describe('a shared template sender', () => {
  it('can send from the shared mailbox', () => {
    const { onSave, sender } = openForm();
    fireEvent.change(sender, { target: { value: 'mailbox' } });
    fireEvent.click(screen.getByRole('button', { name: 'create' }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Team reply',
      identityId: undefined,
      sender: { mode: 'mailbox', email: 'team@example.org' },
    }));
  });

  it('can name a fixed address', () => {
    const { onSave, sender } = openForm();
    fireEvent.change(sender, { target: { value: 'static' } });
    fireEvent.change(screen.getByLabelText('sender_address'), { target: { value: 'billing@example.org' } });
    fireEvent.click(screen.getByRole('button', { name: 'create' }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      sender: { mode: 'static', email: 'billing@example.org' },
    }));
  });

  it('leaves the sender to each member by default', () => {
    const { onSave } = openForm();
    fireEvent.click(screen.getByRole('button', { name: 'create' }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ sender: undefined, identityId: undefined }));
  });

  it('stores international domains in ASCII form, in the sender and the recipients, and shows them as typed', () => {
    const { onSave, sender } = openForm(vi.fn(), { ...base, defaultRecipients: { to: ['Ann <ann@xn--bcher-kva.de>', 'b@example.org'] } });
    expect(screen.getByDisplayValue('Ann <ann@bücher.de>, b@example.org')).toBeInTheDocument();
    fireEvent.change(sender, { target: { value: 'static' } });
    fireEvent.change(screen.getByLabelText('sender_address'), { target: { value: 'team@bücher.de' } });
    fireEvent.click(screen.getByRole('button', { name: 'update' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      sender: { mode: 'static', email: 'team@xn--bcher-kva.de' },
      defaultRecipients: { to: ['Ann <ann@xn--bcher-kva.de>', 'b@example.org'], cc: undefined, bcc: undefined },
    }));
  });

  it('refuses a fixed address that is not an email', () => {
    const { onSave, sender } = openForm();
    fireEvent.change(sender, { target: { value: 'static' } });
    fireEvent.change(screen.getByLabelText('sender_address'), { target: { value: 'not an address' } });
    fireEvent.click(screen.getByRole('button', { name: 'create' }));

    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText('validation.invalid_sender')).toBeInTheDocument();
  });

  it('opens an existing template on the mailbox it names', () => {
    openForm(vi.fn(), { ...base, sender: { mode: 'mailbox', email: 'team@example.org' } });
    expect((screen.getByLabelText('identity') as HTMLSelectElement).value).toBe('mailbox');
  });
});

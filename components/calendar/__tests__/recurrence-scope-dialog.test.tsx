import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { RecurrenceScopeDialog } from '../recurrence-scope-dialog';

// The delete scope dialog asked "Which events would you like to modify?":
// no word of what is lost (R3), and a title without a question mark.

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}(${Object.values(values).join(',')})` : key,
}));

describe('RecurrenceScopeDialog', () => {
  it('asks to delete with a question and says what goes for the chosen scope', () => {
    render(
      <RecurrenceScopeDialog isOpen actionType="delete" eventTitle="Yoga" note="cancel_notification" onSelect={vi.fn()} onClose={vi.fn()} />,
    );
    const dialog = screen.getByRole('dialog', { name: 'delete_question' });
    expect(dialog).toHaveAccessibleDescription('delete_this_message(Yoga)');
    fireEvent.click(screen.getByLabelText('all_events'));
    expect(dialog).toHaveAccessibleDescription('delete_all_message(Yoga)');
    fireEvent.click(screen.getByLabelText('this_and_future'));
    expect(dialog).toHaveAccessibleDescription('delete_following_message(Yoga)');
    // The cancellation note for an organizer's event with participants
    expect(screen.getByText('cancel_notification')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'delete' }).className).toMatch(/destructive/);
  });

  it('keeps the edit wording for an edit', () => {
    render(<RecurrenceScopeDialog isOpen actionType="edit" eventTitle="Yoga" onSelect={vi.fn()} onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'edit_title' });
    expect(dialog).toHaveAccessibleDescription('description');
    expect(screen.getByRole('button', { name: 'save' })).toBeInTheDocument();
  });

  it('uses task wording when itemType is task', () => {
    const { rerender } = render(
      <RecurrenceScopeDialog isOpen actionType="edit" itemType="task" eventTitle="Bins" onSelect={vi.fn()} onClose={vi.fn()} />,
    );
    expect(screen.getByRole('dialog', { name: 'edit_task_title' })).toHaveAccessibleDescription('task_description');
    expect(screen.getByLabelText('this_task')).toBeInTheDocument();
    expect(screen.getByLabelText('this_and_future_tasks')).toBeInTheDocument();
    expect(screen.getByLabelText('all_tasks')).toBeInTheDocument();

    rerender(
      <RecurrenceScopeDialog isOpen actionType="delete" itemType="task" eventTitle="Bins" onSelect={vi.fn()} onClose={vi.fn()} />,
    );
    expect(screen.getByRole('dialog', { name: 'delete_task_question' })).toHaveAccessibleDescription('delete_this_message(Bins)');
  });
});

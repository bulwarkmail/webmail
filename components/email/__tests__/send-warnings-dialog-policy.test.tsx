import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { usePolicyStore } from '@/stores/policy-store';
import { SendWarningsDialog, type SendWarning } from '../send-warnings-dialog';

// #2231: "Don't ask again" under a send warning turns its setting off. With
// that setting locked or hidden by the admin the box isn't offered: the next
// policy load would turn the warning back on, or Settings has no row to undo it.

const SUBJECT: SendWarning = { kind: 'subject' };
const PLACEHOLDERS: SendWarning = { kind: 'placeholders', matches: ['{{name}}'] };

const initialPolicy = usePolicyStore.getState();

function restrict(key?: string, rule?: { hidden?: boolean; locked?: boolean }) {
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, restrictions: key && rule ? { [key]: rule } : {} }, loaded: true });
}

function open(warning: SendWarning) {
  const onSendAnyway = vi.fn();
  render(<SendWarningsDialog warnings={[warning]} onBack={vi.fn()} onSendAnyway={onSendAnyway} />);
  return onSendAnyway;
}

beforeEach(() => restrict());
afterEach(() => usePolicyStore.setState(initialPolicy, true));

describe('Send warnings: "Don\'t ask again" and the admin policy', () => {
  it.each([
    [SUBJECT, 'empty_subject.dont_ask_again'],
    [PLACEHOLDERS, 'placeholder_warning.dont_ask_again'],
  ])('offers the box while the setting is free (%o)', (warning, box) => {
    const onSendAnyway = open(warning);
    fireEvent.click(screen.getByText(box));
    fireEvent.click(screen.getByTestId('send-warnings-send'));
    expect(onSendAnyway).toHaveBeenCalledWith(true);
  });

  it.each([
    ['emptySubjectWarningEnabled', { locked: true }, SUBJECT, 'empty_subject.dont_ask_again'],
    ['emptySubjectWarningEnabled', { hidden: true }, SUBJECT, 'empty_subject.dont_ask_again'],
    ['placeholderWarningEnabled', { locked: true }, PLACEHOLDERS, 'placeholder_warning.dont_ask_again'],
    ['placeholderWarningEnabled', { hidden: true }, PLACEHOLDERS, 'placeholder_warning.dont_ask_again'],
  ])('leaves the box out with %s %o', (key, rule, warning, box) => {
    restrict(key, rule);
    const onSendAnyway = open(warning);
    expect(screen.queryByText(box)).toBeNull();
    fireEvent.click(screen.getByTestId('send-warnings-send'));
    expect(onSendAnyway).toHaveBeenCalledWith(false);
  });

  it('keeps the box of a warning whose own setting is free', () => {
    restrict('placeholderWarningEnabled', { locked: true });
    open(SUBJECT);
    expect(screen.queryByText('empty_subject.dont_ask_again')).not.toBeNull();
  });
});

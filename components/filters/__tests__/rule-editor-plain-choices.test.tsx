import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import type { FilterRule } from '@/lib/jmap/sieve-types';
import type { RuleSuggestion } from '@/lib/filters/quick-rules';
import type { Mailbox } from '@/lib/jmap/types';
import { generateScript } from '@/lib/sieve/generator';
import { parseScript } from '@/lib/sieve/parser';
import { RuleEditor } from '../rule-editor';

vi.mock('@/stores/toast-store', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

function mailbox(id: string, name: string, extra: Partial<Mailbox> = {}): Mailbox {
  return {
    id, name, sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
    myRights: { mayAddItems: true } as Mailbox['myRights'], isSubscribed: true, isShared: false, ...extra,
  } as Mailbox;
}

const mailboxes = [
  mailbox('inbox', 'Inbox', { role: 'inbox' }),
  mailbox('drafts', 'Drafts', { role: 'drafts', sortOrder: 1 }),
  mailbox('sent', 'Sent Items', { role: 'sent', sortOrder: 2 }),
  mailbox('junk', 'Junk Mail', { role: 'junk', sortOrder: 3 }),
  mailbox('trash', 'Deleted Items', { role: 'trash', sortOrder: 4 }),
  mailbox('sched', 'Scheduled', { role: 'scheduled' as never, sortOrder: 5 }),
  mailbox('work', 'Work', { sortOrder: 6 }),
  mailbox('acme', 'Acme', { parentId: 'work' }),
];

function rule(actions: FilterRule['actions'], stopProcessing = false): FilterRule {
  return {
    id: 'r1', name: 'Old rule', enabled: true, matchType: 'all',
    conditions: [{ field: 'from', comparator: 'contains', value: 'news@example.org' }],
    actions, stopProcessing,
  };
}

function openModal(props: Partial<React.ComponentProps<typeof RuleEditor>> = {}) {
  const onSave = vi.fn();
  render(<RuleEditor mailboxes={mailboxes} onSave={onSave} onClose={vi.fn()} {...props} />);
  // A new rule, or one handed in with a Move still without its folder, starts from the choice.
  const move = document.querySelector<HTMLElement>('[data-intent="move"]');
  if (move) fireEvent.click(move);
  return { onSave, saved: () => onSave.mock.calls[0][0] as FilterRule };
}

const folderButton = (which: 'move' | 'copy' = 'move') =>
  within(document.querySelector<HTMLElement>(`[data-action="${which}"]`)!).getByRole('button', { name: 'move_to_folder' });
const folderRows = () => {
  fireEvent.click(folderButton());
  return screen.getAllByTestId(/^rule-folder:/).map((el) => ({ value: el.getAttribute('data-testid')!.slice('rule-folder:'.length), text: el.textContent ?? '', el }));
};
// Under More options.
const continueBox = () => {
  if (!screen.queryByLabelText('continue_rules')) fireEvent.click(screen.getByRole('button', { name: 'more_options' }));
  return screen.getByLabelText('continue_rules') as HTMLInputElement;
};

describe('stopping later rules', () => {
  it('is no longer offered as an action, only as the checkbox', () => {
    openModal();
    expect(screen.queryByLabelText('action_types.stop')).toBeNull();
    expect(continueBox().checked).toBe(true);
  });

  it('folds an old "stop" action into the checkbox and saves it that way', () => {
    const { saved } = openModal({ rule: rule([{ type: 'move', value: 'Work', mailboxId: 'work' }, { type: 'stop' }]) });
    expect(continueBox().checked).toBe(false);
    expect(screen.queryByLabelText('action_types.stop')).toBeNull();
    fireEvent.click(screen.getByText('save'));
    expect(saved().stopProcessing).toBe(true);
    expect(saved().actions.map((a) => a.type)).toEqual(['move']);
  });

  it('drops what came after the stop, which never ran', () => {
    const { saved } = openModal({ rule: rule([{ type: 'star' }, { type: 'stop' }, { type: 'mark_read' }]) });
    fireEvent.click(screen.getByText('save'));
    expect(saved().stopProcessing).toBe(true);
    expect(saved().actions.map((a) => a.type)).toEqual(['star']);
  });

  // A plain stop leaves a spam in Junk, where the implicit keep put it;
  // Keep would write fileinto "INBOX" and take it back out.
  it('keeps a rule that only stopped as a stop, not as Keep', () => {
    const { saved } = openModal({ rule: rule([{ type: 'stop' }]) });
    // Its one action is under More options, open from the start.
    expect((screen.getByLabelText('continue_rules') as HTMLInputElement).checked).toBe(false);
    expect(document.querySelector('[data-action="keep"]')).toBeNull();
    fireEvent.click(screen.getByText('save'));
    expect(saved().actions).toEqual([{ type: 'stop' }]);
    const script = generateScript([saved()]);
    expect(script).toMatch(/^if header :contains "From" "news@example\.org" \{\n {4}stop;\n\}$/m);
    expect(script).not.toContain('fileinto');
    expect(script).toContain('"version":1');
  });

  it('writes the same script when a stop-only rule is opened and saved again', () => {
    const before = generateScript([rule([{ type: 'stop' }], true)]);
    const [read] = parseScript(before).rules;
    const { saved } = openModal({ rule: read });
    fireEvent.click(screen.getByText('save'));
    expect(generateScript([saved()])).toBe(before);
  });

  it('asks for an action once a stop-only rule no longer stops', () => {
    const { onSave } = openModal({ rule: rule([{ type: 'stop' }]) });
    fireEvent.click(screen.getByLabelText('continue_rules'));
    fireEvent.click(screen.getByText('save'));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText('validation_empty_actions')).toBeTruthy();
  });

  it('still asks for an action in a rule that stops but never had only a stop', () => {
    const { onSave } = openModal({ initialRule: rule([{ type: 'star' }], true) });
    fireEvent.click(within(document.querySelector<HTMLElement>('[data-action="star"]')!).getByRole('button'));
    fireEvent.click(screen.getByText('save'));
    expect(onSave).not.toHaveBeenCalled();
  });

  it('does not count the folded action as a change', async () => {
    const onClose = vi.fn();
    render(<RuleEditor mailboxes={mailboxes} rule={rule([{ type: 'stop' }])} onSave={vi.fn()} onClose={onClose} />);
    fireEvent.click(screen.getByText('cancel'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});

describe('the folder picker of Move to folder', () => {
  it('names role folders as the sidebar does and leaves out Drafts, Sent and Scheduled', () => {
    openModal({ initialRule: rule([{ type: 'move', value: '' }]) });
    const rows = folderRows();
    const texts = rows.map((o) => o.text.trim());
    expect(texts).toContain('mailboxes.inbox');
    expect(texts).toContain('mailboxes.spam');
    expect(texts).toContain('mailboxes.trash');
    for (const hidden of ['Sent Items', 'Junk Mail', 'Deleted Items', 'mailboxes.sent', 'mailboxes.drafts', 'Drafts', 'Scheduled']) {
      expect(texts).not.toContain(hidden);
    }
    expect(screen.getByRole('menu', { name: 'move_to_folder' }).className).toContain('z-[70]');
    // In the Move list's order: system folders first.
    expect(rows.map((o) => o.value)).toEqual(['inbox', 'junk', 'trash', 'work', 'acme']);
  });

  it('nests subfolders under their parent', () => {
    openModal({ initialRule: rule([{ type: 'move', value: '' }]) });
    const acme = folderRows().find((o) => o.value === 'acme')!;
    const group = acme.el.closest('[data-native-submenu]')!;
    expect(group.querySelector('[data-testid="rule-folder:work"]')).not.toBeNull();
  });

  it('gets the filter field once the list is long', () => {
    const many = Array.from({ length: 14 }, (_, i) => mailbox(`f${i}`, `Folder ${i}`, { sortOrder: i + 10 }));
    openModal({ mailboxes: [...mailboxes, ...many], initialRule: rule([{ type: 'move', value: '' }]) });
    fireEvent.click(folderButton());
    fireEvent.change(screen.getByTestId('move-filter'), { target: { value: 'acm' } });
    expect(screen.getAllByTestId(/^rule-folder:/).map((el) => el.getAttribute('data-testid'))).toEqual(['rule-folder:work', 'rule-folder:acme']);
  });

  it('still shows a hidden folder an existing rule files into', () => {
    openModal({ rule: rule([{ type: 'copy', value: 'Sent Items', mailboxId: 'sent' }]) });
    expect(folderButton('copy').getAttribute('data-value')).toBe('sent');
    expect(folderButton('copy')).toHaveTextContent('mailboxes.sent');
  });

  it('shows the whole path of a subfolder', () => {
    openModal({ rule: rule([{ type: 'move', value: 'Work/Acme', mailboxId: 'acme' }]) });
    expect(folderButton()).toHaveTextContent('Work / Acme');
  });

  it('still writes the server path into the rule', () => {
    const { saved } = openModal({ initialRule: rule([{ type: 'move', value: '' }]) });
    fireEvent.click(folderRows().find((o) => o.value === 'junk')!.el);
    expect(folderButton().getAttribute('data-value')).toBe('junk');
    fireEvent.click(screen.getByText('save'));
    expect(saved().actions[0]).toMatchObject({ type: 'move', mailboxId: 'junk', value: 'Junk Mail' });
  });
});

describe('suggestion chips', () => {
  const suggestions: RuleSuggestion[] = [
    { id: 'sender', label: 'anna@acme.com', condition: { field: 'from', comparator: 'address_is', value: 'anna@acme.com' }, replaces: (c) => c.comparator === 'domain_is' },
    { id: 'domain', label: '@acme.com', condition: { field: 'from', comparator: 'domain_is', value: 'acme.com' }, replaces: (c) => c.comparator === 'address_is' },
  ];
  const prefill: FilterRule = {
    id: 'r2', name: 'Mail from anna', enabled: true, matchType: 'all',
    conditions: [{ field: 'from', comparator: 'address_is', value: 'anna@acme.com' }],
    actions: [{ type: 'move', value: '' }], stopProcessing: true,
  };
  const chips = () => screen.queryAllByRole('group', { name: 'suggestions' })
    .flatMap((g) => [...g.querySelectorAll('button')].map((b) => b.textContent));

  it('hides the sender chip while From is the sender, and swaps sender and domain', () => {
    openModal({ initialRule: prefill, suggestions });
    expect(chips()).toEqual(['@acme.com']);
    fireEvent.click(screen.getByText('@acme.com'));
    expect(chips()).toEqual(['anna@acme.com']);
    fireEvent.click(screen.getByText('anna@acme.com'));
    expect(chips()).toEqual(['@acme.com']);
  });
});

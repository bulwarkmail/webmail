import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { FilterRule } from '@/lib/jmap/sieve-types';
import en from '@/locales/en/common.json';
import { RuleEditor } from '../rule-editor';
import { useSettingsStore } from '@/stores/settings-store';

vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());

const filters = en.settings.filters;

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

function existing(overrides: Partial<FilterRule> = {}): FilterRule {
  return {
    id: 'rule-1',
    name: 'Statements',
    enabled: true,
    matchType: 'all',
    conditions: [{ field: 'from', comparator: 'contains', value: 'revolut.com' }],
    actions: [{ type: 'mark_read' }],
    stopProcessing: false,
    ...overrides,
  };
}

const pick = (title: string) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${title}`) }));
const addAction = (key: string) => fireEvent.change(screen.getByLabelText('Add an action'), { target: { value: key } });
const actionRows = () => [...document.querySelectorAll('[data-action]')].map((el) => el.getAttribute('data-action'));
const moreOptions = () => fireEvent.click(screen.getByRole('button', { name: 'More options' }));

// The editor asks for the mail a rule would catch 500 ms after the conditions stop changing. The
// timers are fake but still run with the clock, so the waits of the queries below work as usual.
beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => { vi.useRealTimers(); });
const afterPreviewPause = () => act(async () => { await vi.advanceTimersByTimeAsync(500); });

// ui-pass settings-03: a new rule starts from what should happen, then asks
// which mail; the editor shows the actions the rule has, not all of them.
describe('starting a new rule from what should happen', () => {
  it('offers the common things to do, and Something else', () => {
    useSettingsStore.setState({ emailKeywords: [] } as never);
    render(<RuleEditor mailboxes={[]} onSave={() => {}} onClose={() => {}} />);
    expect(screen.getByText(filters.editor.pick_question)).toBeTruthy();
    expect([...document.querySelectorAll('[data-intent]')].map((el) => el.getAttribute('data-intent')))
      .toEqual(['move', 'star', 'read', 'forward', 'delete', 'other']);
    expect(screen.queryByLabelText('Condition value')).toBeNull();
  });

  it('offers tagging once there are tags, and asks for words in the subject first', () => {
    useSettingsStore.setState({ emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] } as never);
    render(<RuleEditor mailboxes={[]} onSave={() => {}} onClose={() => {}} />);
    pick('Tag mail about a topic');
    expect(actionRows()).toEqual(['tag']);
    expect((screen.getByLabelText('Condition 1') as HTMLSelectElement).value).toBe('subject');
    useSettingsStore.setState({ emailKeywords: [] } as never);
  });

  it('shows only the chosen action, with the folder field it needs', () => {
    render(<RuleEditor mailboxes={[]} onSave={() => {}} onClose={() => {}} />);
    pick('Move mail into a folder');
    expect(actionRows()).toEqual(['move']);
    expect(screen.getByRole('button', { name: 'Select folder' })).toBeTruthy();
    expect(screen.queryByLabelText('Forward to email address')).toBeNull();
    expect((screen.getByLabelText('Condition 1') as HTMLSelectElement).value).toBe('from');
  });

  it('deletes into the Trash, where the mail can still be found', () => {
    const onSave = vi.fn();
    render(<RuleEditor mailboxes={[{ id: 'bin', name: 'Trash', role: 'trash' } as never]} onSave={onSave} onClose={() => {}} />);
    pick('Delete mail from a sender');
    fireEvent.change(screen.getByLabelText('Condition value'), { target: { value: 'spam@acme.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave.mock.calls[0][0].actions).toEqual([{ type: 'move', mailboxId: 'bin', value: 'Trash' }]);
  });

  it('drops the mail without a Trash folder', () => {
    render(<RuleEditor mailboxes={[]} onSave={() => {}} onClose={() => {}} />);
    pick('Delete mail from a sender');
    expect(actionRows()).toEqual(['discard']);
  });

  it('starts Something else with no action and goes back to the choice, keeping what was typed', () => {
    render(<RuleEditor mailboxes={[]} onSave={() => {}} onClose={() => {}} />);
    pick('Something else');
    expect(actionRows()).toEqual([]);
    fireEvent.change(screen.getByLabelText('Condition value'), { target: { value: 'acme.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    pick('Star mail from someone important');
    expect(actionRows()).toEqual(['star']);
    expect(screen.getByLabelText('Condition value')).toHaveValue('acme.com');
  });

  it('keeps the conditions of a rule made from a message', () => {
    render(
      <RuleEditor
        initialRule={existing({ id: 'p', conditions: [{ field: 'subject', comparator: 'contains', value: 'Invoice' }], actions: [{ type: 'move', value: '' }] })}
        mailboxes={[]}
        onSave={() => {}}
        onClose={() => {}}
      />,
    );
    pick('Star mail from someone important');
    expect((screen.getByLabelText('Condition 1') as HTMLSelectElement).value).toBe('subject');
    expect(screen.getByLabelText('Condition value')).toHaveValue('Invoice');
  });

  it('closes on Escape right after the choice, with nothing typed, and asks once something was', async () => {
    const onClose = vi.fn();
    const { unmount } = render(<RuleEditor mailboxes={[]} onSave={() => {}} onClose={onClose} />);
    pick('Star mail from someone important');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    unmount();

    render(<RuleEditor mailboxes={[]} onSave={() => {}} onClose={onClose} />);
    pick('Star mail from someone important');
    fireEvent.change(screen.getByLabelText('Condition value'), { target: { value: 'boss@acme.com' } });
    onClose.mockClear();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(await screen.findByRole('button', { name: 'Discard' })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('offers no forwarding where the server forwards nothing', () => {
    render(<RuleEditor mailboxes={[]} maxRedirects={0} onSave={() => {}} onClose={() => {}} />);
    expect(document.querySelector('[data-intent="forward"]')).toBeNull();
  });
});

describe('RuleEditor', () => {
  it('makes a rule from the chosen actions and names it after what it does when the name is left empty', () => {
    const onSave = vi.fn();
    render(<RuleEditor mailboxes={[]} onSave={onSave} onClose={() => {}} />);
    pick('Mark mail as read');

    fireEvent.change(screen.getByLabelText('Condition value'), { target: { value: 'news@acme.com' } });
    addAction('star');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(onSave).toHaveBeenCalledTimes(1);
    const saved: FilterRule = onSave.mock.calls[0][0];
    expect(saved.actions).toEqual([{ type: 'mark_read' }, { type: 'star' }]);
    expect(saved.conditions).toEqual([{ field: 'from', comparator: 'contains', value: 'news@acme.com' }]);
    expect(saved.name).toBe('From news@acme.com → Mark as read, Star message');
  });

  it('opens a rule with its own actions, and offers the others to add', () => {
    render(<RuleEditor rule={existing({ actions: [{ type: 'star' }] })} mailboxes={[]} onSave={() => {}} onClose={() => {}} />);
    expect(actionRows()).toEqual(['star']);
    const add = screen.getByLabelText('Add an action') as HTMLSelectElement;
    expect([...add.options].map((o) => o.value)).toContain('markRead');
    expect([...add.options].map((o) => o.value)).not.toContain('star');
  });

  it('removes an action', () => {
    const onSave = vi.fn();
    render(<RuleEditor rule={existing({ actions: [{ type: 'star' }, { type: 'mark_read' }] })} mailboxes={[]} onSave={onSave} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Star message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave.mock.calls[0][0].actions).toEqual([{ type: 'mark_read' }]);
  });

  it('does not let a deleting rule also move the message', () => {
    render(<RuleEditor rule={existing({ actions: [{ type: 'discard' }] })} mailboxes={[]} onSave={() => {}} onClose={() => {}} />);
    const move = [...(screen.getByLabelText('Add an action') as HTMLSelectElement).options].find((o) => o.value === 'move')!;
    expect(move.disabled).toBe(true);
  });

  it('keeps the rarely changed options under More options, open when the rule uses one', () => {
    const { unmount } = render(<RuleEditor rule={existing()} mailboxes={[]} onSave={() => {}} onClose={() => {}} />);
    expect(screen.getByLabelText('Skip this rule')).not.toBeVisible();
    unmount();
    render(<RuleEditor rule={existing({ enabled: false })} mailboxes={[]} onSave={() => {}} onClose={() => {}} />);
    expect(screen.getByLabelText('Skip this rule')).toBeVisible();
  });

  it('stops later rules when "Continue to apply other rules" is unticked, and can skip the rule', () => {
    const onSave = vi.fn();
    render(<RuleEditor rule={existing()} mailboxes={[]} onSave={onSave} onClose={() => {}} />);

    moreOptions();
    fireEvent.click(screen.getByLabelText('Continue to apply other rules'));
    fireEvent.click(screen.getByLabelText('Skip this rule'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(onSave.mock.calls[0][0]).toMatchObject({ stopProcessing: true, enabled: false, name: 'Statements' });
  });

  it('offers "Has an attachment" as a condition of its own, without a comparison', () => {
    const onSave = vi.fn();
    render(<RuleEditor rule={existing()} mailboxes={[]} onSave={onSave} onClose={() => {}} />);

    fireEvent.change(screen.getByLabelText('Condition 1'), { target: { value: 'attachment_any' } });
    expect(screen.queryByLabelText('Condition value')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(onSave.mock.calls[0][0].conditions).toEqual([{ field: 'attachment', comparator: 'has_any', value: '' }]);
  });

  it('shows the mail the rule would catch while the conditions are typed', async () => {
    const previewMatches = vi.fn().mockResolvedValue({
      items: [{ id: 'm1', from: 'Revolut', subject: 'Your account statement is available', receivedAt: '2026-11-03T00:00:00Z' }],
      total: 1,
      complete: true,
    });
    render(<RuleEditor rule={existing()} mailboxes={[]} previewMatches={previewMatches} onSave={() => {}} onClose={() => {}} />);

    await afterPreviewPause();
    const summary = await screen.findByText('1 message matches');
    expect(previewMatches.mock.calls[0][0].conditions).toEqual([{ field: 'from', comparator: 'contains', value: 'revolut.com' }]);
    fireEvent.click(summary);
    await waitFor(() => expect(screen.getByText('Your account statement is available')).toBeTruthy());
  });

  it('says that the rule skips flagged mail it matches, until spam is included (#2076)', async () => {
    const previewMatches = vi.fn().mockResolvedValue({ items: [], total: 2, complete: true, spamBypassed: true });
    const move = { ...existing(), actions: [{ type: 'move' as const, value: 'News' }] };
    render(<RuleEditor rule={move} mailboxes={[]} previewMatches={previewMatches} onSave={() => {}} onClose={() => {}} />);
    await afterPreviewPause();
    expect(await screen.findByText(en.settings.filters.include_spam_hint)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(en.settings.filters.include_spam));
    expect(screen.queryByText(en.settings.filters.include_spam_hint)).toBeNull();
  });

  it('announces the count in the live region that announced the search, so a screen reader hears it', async () => {
    const previewMatches = vi.fn().mockResolvedValue({ items: [], total: 4, complete: true });
    render(<RuleEditor rule={existing()} mailboxes={[]} previewMatches={previewMatches} onSave={() => {}} onClose={() => {}} />);
    const region = screen.getByText(en.settings.filters.editor.checking).closest('[aria-live]');
    expect(region).not.toBeNull();
    await afterPreviewPause();
    await screen.findByText('4 messages match');
    expect(region!.isConnected).toBe(true);
    expect(region!.textContent).toBe('4 messages match');
  });

  it('offers to also apply the rule to the Inbox or to all mail, saying how many messages each covers', async () => {
    const onSave = vi.fn();
    const previewMatches = vi.fn().mockResolvedValue({ items: [], total: 7, complete: true, inFolder: 3 });
    render(
      <RuleEditor rule={existing()} mailboxes={[]} previewMatches={previewMatches} offerApplyToExisting applyExistingFolder="Inbox" onSave={onSave} onClose={() => {}} />,
    );

    await afterPreviewPause();
    const choice = (await screen.findByLabelText('Apply to')) as HTMLSelectElement;
    expect([...choice.options].map((o) => o.textContent)).toEqual(['New mail only', 'New mail and Inbox (3)', 'New mail and all mail (7)']);
    expect(choice.value).toBe('new');
    fireEvent.change(choice, { target: { value: 'all' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(onSave.mock.calls[0][1]).toEqual({ applyTo: 'all' });
  });

  it('marks a count as a lower bound when not all mail was looked at', async () => {
    const previewMatches = vi.fn().mockResolvedValue({ items: [], total: 1000, complete: false, inFolder: 40 });
    render(
      <RuleEditor rule={existing()} mailboxes={[]} previewMatches={previewMatches} offerApplyToExisting applyExistingFolder="Inbox" onSave={() => {}} onClose={() => {}} />,
    );
    await afterPreviewPause();
    const choice = (await screen.findByLabelText('Apply to')) as HTMLSelectElement;
    expect([...choice.options].map((o) => o.textContent)).toEqual(['New mail only', 'New mail and Inbox (40+)', 'New mail and all mail (1000+)']);
  });

  it('does not offer to apply a rule that only forwards, so old mail is never sent on', async () => {
    const previewMatches = vi.fn().mockResolvedValue({ items: [], total: 7, complete: true, inFolder: 3 });
    render(
      <RuleEditor
        rule={existing({ actions: [{ type: 'forward', value: 'me@elsewhere.example' }] })}
        mailboxes={[]}
        previewMatches={previewMatches}
        offerApplyToExisting
        applyExistingFolder="Inbox"
        onSave={() => {}}
        onClose={() => {}}
      />,
    );
    await afterPreviewPause();
    await screen.findByText('7 messages match');
    expect(screen.queryByLabelText('Apply to')).toBeNull();
  });

  it('treats a value of only commas as empty instead of saving a rule the server rejects', () => {
    const onSave = vi.fn();
    render(<RuleEditor mailboxes={[]} onSave={onSave} onClose={() => {}} />);
    pick('Star mail from someone important');
    fireEvent.change(screen.getByLabelText('Condition value'), { target: { value: ' , ,' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe(filters.validation_empty_conditions);
  });

  it('refuses an attachment type that names no extension, which the server would reject', () => {
    const onSave = vi.fn();
    render(<RuleEditor rule={existing()} mailboxes={[]} onSave={onSave} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Condition 1'), { target: { value: 'attachment_type' } });
    fireEvent.change(screen.getByLabelText('Condition value'), { target: { value: '.*' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Enter a file extension, such as pdf');
  });

  it('asks to remove one of two contradicting actions carried over from an older rule', () => {
    const onSave = vi.fn();
    render(
      <RuleEditor
        rule={existing({ actions: [{ type: 'move', value: 'News', mailboxId: 'news' }, { type: 'discard' }] })}
        mailboxes={[{ id: 'news', name: 'News', role: null } as never]}
        onSave={onSave}
        onClose={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe(filters.editor.action_conflict);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Discard (delete silently)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave.mock.calls[0][0].actions).toEqual([{ type: 'move', value: 'News', mailboxId: 'news' }]);
  });

  it('says only recent mail was looked at, and still offers applying, when the scan stopped early', async () => {
    const previewMatches = vi.fn().mockResolvedValue({ items: [], total: 0, complete: false, inFolder: 0 });
    render(
      <RuleEditor rule={existing()} mailboxes={[]} previewMatches={previewMatches} offerApplyToExisting applyExistingFolder="Inbox" onSave={() => {}} onClose={() => {}} />,
    );
    await afterPreviewPause();
    await screen.findByText('No recent messages match');
    const choice = screen.getByLabelText('Apply to') as HTMLSelectElement;
    expect([...choice.options].map((o) => o.textContent)).toEqual(['New mail only', 'New mail and Inbox', 'New mail and all mail']);
  });

  describe('a rule that discards, applied to existing mail', () => {
    const discarding = () => existing({ actions: [{ type: 'discard' }] });
    const renderWith = (preview: object, onSave = vi.fn()) => {
      render(
        <RuleEditor
          rule={discarding()}
          mailboxes={[]}
          previewMatches={vi.fn().mockResolvedValue({ items: [], ...preview })}
          offerApplyToExisting
          applyExistingFolder="Inbox"
          onSave={onSave}
          onClose={() => {}}
        />,
      );
      return onSave;
    };

    it('asks first, naming how many messages go to Trash, and saves only when confirmed', async () => {
      const onSave = renderWith({ total: 7, complete: true, inFolder: 3 });
      await afterPreviewPause();
      const choice = (await screen.findByLabelText('Apply to')) as HTMLSelectElement;
      fireEvent.change(choice, { target: { value: 'folder' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      expect(await screen.findByText('This moves 3 existing messages to Trash.')).toBeTruthy();
      expect(onSave).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Save and move to Trash' }));
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      expect(onSave.mock.calls[0][1]).toEqual({ applyTo: 'folder' });
    });

    it('does not save when the question is cancelled', async () => {
      const onSave = renderWith({ total: 1, complete: true, inFolder: 1 });
      await afterPreviewPause();
      const choice = (await screen.findByLabelText('Apply to')) as HTMLSelectElement;
      fireEvent.change(choice, { target: { value: 'all' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      expect(await screen.findByText('This moves 1 existing message to Trash.')).toBeTruthy();
      const question = document.querySelector('[data-inline-question]') as HTMLElement;
      fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByText(filters.editor.trash_title)).toBeNull());
      expect(onSave).not.toHaveBeenCalled();
    });

    it('takes the question back when the rule is changed meanwhile', async () => {
      const onSave = renderWith({ total: 7, complete: true, inFolder: 3 });
      await afterPreviewPause();
      fireEvent.change(await screen.findByLabelText('Apply to'), { target: { value: 'all' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await screen.findByText('This moves 7 existing messages to Trash.');
      fireEvent.change(screen.getByLabelText('Condition value'), { target: { value: 'someone@else.com' } });
      await waitFor(() => expect(document.querySelector('[data-inline-question]')).toBeNull());
      expect(onSave).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
    });

    it('says the count is a lower bound when the scan stopped early', async () => {
      renderWith({ total: 1000, complete: false, inFolder: 40 });
      await afterPreviewPause();
      const choice = (await screen.findByLabelText('Apply to')) as HTMLSelectElement;
      fireEvent.change(choice, { target: { value: 'all' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(await screen.findByText('This moves 1,000+ existing messages to Trash.')).toBeTruthy();
    });

    it('does not ask when the rule is for new mail only', async () => {
      const onSave = renderWith({ total: 7, complete: true, inFolder: 3 });
      await afterPreviewPause();
      await screen.findByLabelText('Apply to');
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ actions: [{ type: 'discard' }] }), { applyTo: 'new' });
      expect(screen.queryByText(filters.editor.trash_title)).toBeNull();
    });
  });

  it('does not ask before applying a rule that does not discard', async () => {
    const onSave = vi.fn();
    const previewMatches = vi.fn().mockResolvedValue({ items: [], total: 7, complete: true, inFolder: 3 });
    render(
      <RuleEditor rule={existing()} mailboxes={[]} previewMatches={previewMatches} offerApplyToExisting applyExistingFolder="Inbox" onSave={onSave} onClose={() => {}} />,
    );
    await afterPreviewPause();
    const choice = (await screen.findByLabelText('Apply to')) as HTMLSelectElement;
    fireEvent.change(choice, { target: { value: 'all' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledWith(expect.anything(), { applyTo: 'all' });
    expect(screen.queryByText(filters.editor.trash_title)).toBeNull();
  });

  it('offers "address contains" for From after "is the address", and saves it (#2227)', () => {
    const onSave = vi.fn();
    render(<RuleEditor rule={existing()} mailboxes={[]} onSave={onSave} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Condition 1'), { target: { value: 'from' } });
    const comparator = screen.getByLabelText('Comparison') as HTMLSelectElement;
    expect([...comparator.options].map((o) => o.value).slice(-3)).toEqual(['address_is', 'address_contains', 'domain_is']);
    fireEvent.change(comparator, { target: { value: 'address_contains' } });
    fireEvent.change(screen.getByLabelText('Condition value'), { target: { value: 'example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave.mock.calls[0][0].conditions).toEqual([{ field: 'from', comparator: 'address_contains', value: 'example' }]);
  });

  it('offers "Delivered to" with address, domain and contains, and saves it (#726)', () => {
    const onSave = vi.fn();
    render(<RuleEditor rule={existing()} mailboxes={[]} onSave={onSave} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Condition 1'), { target: { value: 'delivered_to' } });
    const comparator = screen.getByLabelText('Comparison') as HTMLSelectElement;
    expect([...comparator.options].map((o) => o.textContent)).toEqual(['is the address', 'has the domain', 'contains']);
    fireEvent.change(comparator, { target: { value: 'address_is' } });
    fireEvent.change(screen.getByLabelText('Condition value'), { target: { value: 'shop@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave.mock.calls[0][0].conditions).toEqual([{ field: 'delivered_to', comparator: 'address_is', value: 'shop@example.com' }]);
  });

  it('says a "Delivered to" rule is for new mail only, with no preview and no Apply to (#726)', async () => {
    const previewMatches = vi.fn().mockResolvedValue({ items: [], total: 7, complete: true, inFolder: 3 });
    render(
      <RuleEditor
        rule={existing({ conditions: [{ field: 'delivered_to', comparator: 'address_is', value: 'shop@example.com' }] })}
        mailboxes={[]}
        previewMatches={previewMatches}
        offerApplyToExisting
        applyExistingFolder="Inbox"
        onSave={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText(filters.editor.delivered_to_new_only)).toBeTruthy();
    await afterPreviewPause();
    expect(previewMatches).not.toHaveBeenCalled();
    expect(screen.queryByText(filters.editor.checking)).toBeNull();
    expect(screen.queryByLabelText('Apply to')).toBeNull();
  });

  it('offers "contains" and "does not contain" for the message text', () => {
    render(<RuleEditor rule={existing()} mailboxes={[]} onSave={() => {}} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Condition 1'), { target: { value: 'body' } });
    const comparator = screen.getByLabelText('Comparison') as HTMLSelectElement;
    expect([...comparator.options].map((o) => o.value)).toEqual(['contains', 'not_contains']);
  });

  it('says what is missing instead of saving an empty rule', () => {
    const onSave = vi.fn();
    render(<RuleEditor mailboxes={[]} onSave={onSave} onClose={() => {}} />);
    pick('Something else');
    fireEvent.change(screen.getByLabelText('Condition value'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe(filters.validation_empty_actions);
  });
});

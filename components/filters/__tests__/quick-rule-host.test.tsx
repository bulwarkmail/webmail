import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import type { FilterRule, VacationForward } from '@/lib/jmap/sieve-types';
import { generateScript } from '@/lib/sieve/generator';
import { mockStalwartAccount } from '@/lib/filters/__tests__/sieve-mock';
import { useQuickRuleStore } from '@/stores/quick-rule-store';
import { QuickRuleHost } from '../quick-rule-host';
import { QuickRuleDialogs } from '../quick-rule-dialogs';

vi.mock('@/stores/toast-store', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

const EXTENSIONS = ['fileinto', 'imap4flags', 'include', 'envelope', 'copy', 'date', 'relational', 'spamtestplus', 'comparator-i;ascii-numeric'];

const forwardRule = (id: string): FilterRule => ({
  id,
  name: `Rule ${id}`,
  enabled: true,
  matchType: 'all',
  conditions: [{ field: 'from', comparator: 'contains', value: 'chef@example.com' }],
  actions: [{ type: 'forward', value: 'kollege@example.com' }],
  stopProcessing: false,
});

/** An account that allows one redirect per message, as Stalwart does. */
const account = (rules: FilterRule[], vacationForward?: VacationForward) => mockStalwartAccount('b', [
  { name: 'filters', content: generateScript(rules, undefined, { extensions: EXTENSIONS, vacationForward }), isActive: true },
], EXTENSIONS);

function openEditor(server: ReturnType<typeof account>, mode: 'prefill' | 'edit', rule: FilterRule) {
  useQuickRuleStore.getState().openEditor({
    mode,
    target: {
      client: server.client,
      clientAccountId: null,
      key: 'login/b',
      accountId: 'b',
      sieveAccountId: 'b',
      shared: false,
      supportsSieve: true,
      mailboxes: [],
    },
    rule,
    suggestions: [],
    sourceMailboxId: null,
  });
  render(<QuickRuleDialogs />);
}

/** Once the account's script has been read and counted. */
async function counted(server: ReturnType<typeof account>) {
  await waitFor(() => expect(server.client.getSieveScriptContent).toHaveBeenCalled());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

afterEach(() => {
  useQuickRuleStore.getState().closeEditor();
  useQuickRuleStore.getState().closeNewFolder();
});

describe('the host', () => {
  it('draws nothing while no rule editor or folder prompt is open', () => {
    const { container } = render(<QuickRuleHost />);
    expect(container).toBeEmptyDOMElement();
  });

  it('brings in the dialogs once one opens', async () => {
    render(<QuickRuleHost />);
    act(() => {
      useQuickRuleStore.getState().requestNewFolder({ target: {}, subject: {}, sourceMailboxId: null, preset: vi.fn() } as never);
    });
    // The dialogs' code comes with the first one that opens.
    expect(await screen.findByRole('dialog', {}, { timeout: 10000 })).toBeInTheDocument();
  });
});

describe('"New folder…" of a rule', () => {
  const request = (name: string) => {
    const createMailbox = vi.fn().mockResolvedValue(null);
    const anchorRect = { top: 10, bottom: 30, left: 10, right: 90, width: 80, height: 20 };
    useQuickRuleStore.getState().requestNewFolder({ target: { client: { createMailbox }, mailboxes: [] }, subject: {}, sourceMailboxId: null, preset: vi.fn(), anchorRect } as never);
    render(<QuickRuleDialogs />);
    fireEvent.change(screen.getByRole('textbox', { name: 'new_folder_title' }), { target: { value: name } });
    return createMailbox;
  };

  it('makes the folder on Enter', async () => {
    const createMailbox = request('Receipts');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await waitFor(() => expect(createMailbox).toHaveBeenCalledTimes(1));
    expect(createMailbox.mock.calls[0][0]).toBe('Receipts');
    expect(useQuickRuleStore.getState().newFolder).toBeNull();
  });

  it('makes none on Escape', async () => {
    const createMailbox = request('Receipts');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(createMailbox).not.toHaveBeenCalled();
  });
});

describe('a rule made from a message, against the redirect limit', () => {
  it('counts the vacation forwarding that keeps a copy', async () => {
    const server = account([], { enabled: true, to: 'vertretung@example.com', keepCopy: true });
    openEditor(server, 'prefill', forwardRule('new'));
    expect(await screen.findByText('forward_limit')).toBeInTheDocument();
  });

  it('leaves out vacation forwarding without a copy: it stops the message before any rule', async () => {
    const server = account([], { enabled: true, to: 'vertretung@example.com', keepCopy: false });
    openEditor(server, 'prefill', forwardRule('new'));
    await counted(server);
    expect(screen.queryByText('forward_limit')).toBeNull();
  });

  it('leaves out the forwards of the rule being edited', async () => {
    const edited = forwardRule('edited');
    const server = account([edited]);
    openEditor(server, 'edit', edited);
    await counted(server);
    expect(screen.queryByText('forward_limit')).toBeNull();
  });

  it('counts the forwards of the other rules', async () => {
    const edited = forwardRule('edited');
    const server = account([edited, forwardRule('other')]);
    openEditor(server, 'edit', edited);
    expect(await screen.findByText('forward_limit')).toBeInTheDocument();
  });

  it('leaves out a rule above that forwards and stops: its messages never get here', async () => {
    const edited = forwardRule('edited');
    const server = account([{ ...forwardRule('above'), stopProcessing: true }, edited]);
    openEditor(server, 'edit', edited);
    await counted(server);
    expect(screen.queryByText('forward_limit')).toBeNull();
  });

  it('puts a new rule first, ahead of a rule that forwards and stops', async () => {
    const server = account([{ ...forwardRule('below'), stopProcessing: true }]);
    openEditor(server, 'prefill', forwardRule('new'));
    // A message both match gets the new rule's forward first ...
    expect(await screen.findByText('forward_limit')).toBeInTheDocument();
    // ... unless the new rule stops.
    fireEvent.click(screen.getByRole('button', { name: 'more_options' }));
    fireEvent.click(screen.getByLabelText('continue_rules'));
    expect(screen.queryByText('forward_limit')).toBeNull();
  });

  it('takes an edited rule no longer there for one saved first again', async () => {
    const server = account([{ ...forwardRule('below'), stopProcessing: true }]);
    openEditor(server, 'edit', forwardRule('gone'));
    expect(await screen.findByText('forward_limit')).toBeInTheDocument();
  });
});

describe('applying a rule made from a message to the mail already there', () => {
  const folders = [
    { id: 'inbox', name: 'Inbox', role: 'inbox' },
    { id: 'sent', name: 'Sent', role: 'sent' },
  ];
  const starRule: FilterRule = { ...forwardRule('new'), actions: [{ type: 'star' }] };

  // Apply to comes with the count of matching mail, asked for 500 ms after the conditions settle.
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
  afterEach(() => { vi.useRealTimers(); });
  const applyTo = async () => {
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    return (await screen.findByLabelText('apply_to')) as HTMLSelectElement;
  };

  function openFrom(sourceMailboxId: string) {
    const server = account([]);
    server.client.queryEmailFields.mockResolvedValue([{
      id: 'm1',
      mailboxIds: { inbox: true },
      keywords: {},
      'header:From:asAddresses:all': [[{ name: '', email: 'chef@example.com' }]],
    }]);
    useQuickRuleStore.getState().openEditor({
      mode: 'prefill',
      target: {
        client: server.client,
        clientAccountId: null,
        key: 'login/b',
        accountId: 'b',
        sieveAccountId: 'b',
        shared: false,
        supportsSieve: true,
        mailboxes: folders as never,
      },
      rule: starRule,
      suggestions: [],
      sourceMailboxId,
    });
    render(<QuickRuleDialogs />);
  }

  it("offers the message's folder", async () => {
    openFrom('inbox');
    const choice = await applyTo();
    expect([...choice.options].map((o) => o.value)).toEqual(['new', 'folder', 'all']);
  });

  it('does not offer Sent when the message is in Sent, since sent mail is never sorted', async () => {
    openFrom('sent');
    const choice = await applyTo();
    expect([...choice.options].map((o) => o.value)).toEqual(['new', 'all']);
  });
});

// @vitest-environment jsdom
// "Always send" sends a receipt by itself to the sender of the message only; for any other address it asks.
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { useReadReceipt } from '@/hooks/use-read-receipt';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';

const settingsAtStart = useSettingsStore.getState();
let n = 0;
beforeEach(() => {
  useSettingsStore.setState({ readReceiptResponse: 'always' });
  useEmailStore.setState({ markEmailKeyword: vi.fn(async () => {}) } as never);
});
afterEach(() => useSettingsStore.setState(settingsAtStart, true));

async function open(header: string, overrides: Record<string, unknown> = {}) {
  const sendReadReceipt = vi.fn(async (_receipt: { to: string }) => {});
  const client = { sendReadReceipt } as never;
  const email = {
    id: `m${++n}`, keywords: {}, from: [{ name: 'Alice', email: 'alice@example.com' }], to: [{ email: 'me@example.org' }],
    headers: { 'Disposition-Notification-To': header }, ...overrides,
  } as unknown as Email;
  const props = {
    email, client, identities: [{ id: 'i1', email: 'me@example.org', name: 'Me' }] as never, currentMailboxRole: 'inbox', isDraft: false, noAutomaticActions: false,
    messageSource: { client, clientAccountId: 'login', accountId: 'a' } as never,
  };
  const { result } = renderHook(() => useReadReceipt(props));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  return { sentTo: sendReadReceipt.mock.calls.map(([receipt]) => receipt.to), ask: result.current.ask && result.current.shouldOffer, requestedBy: result.current.requestedBy };
}
const passed = { spf: { result: 'pass', domain: 'example.com' }, dkim: { result: 'pass', domain: 'example.com' }, dmarc: { result: 'pass' } };
const failed = { spf: { result: 'fail', domain: 'other.example' }, dkim: { result: 'none' }, dmarc: { result: 'fail' } };

describe('"Always send" read receipts', () => {
  it('go to the sender by themselves, in whatever letter case, with or without results from the server', async () => {
    expect(await open('Alice <Alice@Example.com>', { authenticationResults: passed })).toMatchObject({ sentTo: ['Alice@Example.com'] });
    expect(await open('alice@example.com')).toMatchObject({ sentTo: ['alice@example.com'] });
  });

  it('are asked about when they would go to another address', async () => {
    expect(await open('Alice <third@other.example>')).toEqual({ sentTo: [], ask: true, requestedBy: 'third@other.example' });
    expect(await open('third@other.example, alice@example.com')).toEqual({ sentTo: [], ask: true, requestedBy: 'third@other.example' });
    expect(await open('Alice <third@other.example>', { headers: { 'Disposition-Notification-To': 'third@other.example', 'Return-Path': '<third@other.example>' } })).toMatchObject({ sentTo: [], ask: true });
  });

  it('are asked about when the server\'s checks don\'t back the sender', async () => {
    expect(await open('alice@example.com', { authenticationResults: failed })).toMatchObject({ sentTo: [], ask: true });
  });

  it('go to one address, the first', async () => {
    expect(await open('alice@example.com, third@other.example')).toMatchObject({ sentTo: ['alice@example.com'] });
  });
});

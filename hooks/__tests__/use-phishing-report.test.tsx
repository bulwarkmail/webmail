import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_ORGANISATION_POLICY } from '@/lib/admin/organisation-policy';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { usePhishingReportStore } from '@/stores/phishing-report-store';
import { usePolicyStore } from '@/stores/policy-store';
import { requestPhishingReport, usePhishingReport } from '../use-phishing-report';

const folder = (role: string) => [{ id: 'f1', name: role, role }] as unknown as Mailbox[];
const email = { id: 'e1', blobId: 'b1', threadId: 't1', mailboxIds: { f1: true }, keywords: {}, from: [{ email: 'a@phish.example' }] } as unknown as Email;

/** The same folder id in both logins, and the second one on screen. */
function browsing(active: string, viewed: string) {
  useAuthStore.setState({ activeAccountId: 'acct-a' } as never);
  useEmailStore.setState({ mailboxes: folder(active), viewingAccountId: 'acct-b', accountMailboxes: { 'acct-b': folder(viewed) } });
  usePolicyStore.setState({
    policy: { ...DEFAULT_POLICY, organisation: { ...DEFAULT_ORGANISATION_POLICY, phishingReport: { address: 'soc@example.org', format: 'forward' } } },
  });
}

afterEach(() => {
  useEmailStore.setState({ mailboxes: [], viewingAccountId: null, accountMailboxes: {} });
  useAuthStore.setState({ activeAccountId: null } as never);
  usePolicyStore.setState({ policy: DEFAULT_POLICY });
  usePhishingReportStore.setState({ pending: null });
});

describe('Report phishing with another login on screen', () => {
  it('is offered for its Inbox when the folder id is the active login\'s Sent', () => {
    browsing('sent', 'inbox');
    expect(renderHook(() => usePhishingReport([email])).result.current.available).toBe(true);
    requestPhishingReport(useEmailStore.getState, [email]);
    expect(usePhishingReportStore.getState().pending?.emails).toEqual([email]);
  });

  it('is not offered for its Sent when the folder id is the active login\'s Inbox', () => {
    browsing('inbox', 'sent');
    expect(renderHook(() => usePhishingReport([email])).result.current.available).toBe(false);
    requestPhishingReport(useEmailStore.getState, [email]);
    expect(usePhishingReportStore.getState().pending).toBeNull();
  });
});

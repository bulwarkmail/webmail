'use client';

import { useCallback, useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { folderRoles } from '@/lib/folder-roles';
import { isReportable } from '@/lib/phishing-report';
import { isPhishingMarked } from '@/lib/phishing-links';
import { phishingSetupForEmail } from '@/lib/phishing-report-flow';
import { useAccountSubjects } from '@/lib/org/account-subjects';
import { emailKeyFor } from '@/lib/thread-utils';
import { usePolicyStore } from '@/stores/policy-store';
import { useEmailStore } from '@/stores/email-store';
import { captureListPlace } from '@/stores/email/list-requests';
import { mailboxesInView } from '@/stores/email/routing';
import { usePhishingReportStore } from '@/stores/phishing-report-store';
import { useEmailStoreApi } from '@/hooks/use-email-store-api';
import type { StoreGet } from '@/stores/email/types';

function reportable(email: Email, mailboxRole: string | null | undefined, mailboxes: Mailbox[]): boolean {
  return isReportable(email, mailboxRole, folderRoles(email, mailboxes)) && !!phishingSetupForEmail(email);
}

/** Asks "Report phishing?" for the messages of `emails` that can be reported. */
export function requestPhishingReport(get: StoreGet, emails: Email[], mailboxRole?: string | null): void {
  const mailboxes = mailboxesInView(get());
  const list = emails.filter((email) => reportable(email, mailboxRole, mailboxes));
  if (list.length === 0) return;
  // A selection across accounts may go to more than one address: name each.
  const addresses = [...new Set(list.map((email) => phishingSetupForEmail(email)!.address))];
  // Messages without an account of their own are in the list shown: the question goes with it.
  const isSameList = captureListPlace(get);
  const ownAccount = list.every((email) => email.sourceAccountId);
  usePhishingReportStore.getState().ask(list, addresses, get, ownAccount ? undefined : () => !isSameList());
}

/**
 * "Report phishing" for a set of messages in a folder of `mailboxRole`:
 * available while the admin set an address for at least one of their
 * accounts and one of them can be reported. Follows the policy as it loads.
 */
export function usePhishingReport(emails: ReadonlyArray<Email | null | undefined>, mailboxRole?: string | null) {
  const emailStore = useEmailStoreApi();
  const policy = usePolicyStore((s) => s.policy);
  const rawPolicy = usePolicyStore((s) => s.rawPolicy);
  const subjects = useAccountSubjects((s) => s.subjects);
  // Folder ids repeat across logins: those of the login on screen.
  const mailboxes = useEmailStore(useShallow(mailboxesInView));
  const reported = usePhishingReportStore((s) => s.reported);
  const list = useMemo(() => emails.filter((e): e is Email => !!e), [emails]);
  const candidates = useMemo(
    () => list.filter((email) => !reported[emailKeyFor(email)] && reportable(email, mailboxRole, mailboxes)),
    // The setup is read from the stores these follow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [list, mailboxRole, mailboxes, reported, policy, rawPolicy, subjects],
  );
  const report = useCallback(() => requestPhishingReport(emailStore.getState, candidates, mailboxRole), [emailStore, candidates, mailboxRole]);
  return { available: candidates.length > 0, count: candidates.length, report };
}

/**
 * Whether a message shows as reported: its $phishing keyword, or reported
 * in this session (a view that holds its own copy of the message, like a
 * Pro tab, doesn't see the new keyword until it loads the message again).
 */
/** The same, once, for what isn't drawing a message: a forward taking its attachments along. */
export function phishingMarkedNow(email: Email | null | undefined): boolean {
  return !!email && (isPhishingMarked(email) || usePhishingReportStore.getState().reported[emailKeyFor(email)] === true);
}

export function usePhishingMarked(email: Email | null | undefined): boolean {
  const reported = usePhishingReportStore((s) => (email ? s.reported[emailKeyFor(email)] === true : false));
  return isPhishingMarked(email) || reported;
}

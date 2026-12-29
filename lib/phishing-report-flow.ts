/**
 * The app side of "Report phishing" (lib/phishing-report.ts sends one
 * report): which policy applies to a message, sending one report per
 * message, moving each to Junk with $phishing, and undoing the move.
 *
 * The policy is the one of the account the message is reached through
 * (its own login in the unified inbox), so a domain or group scope with its
 * own report address applies to its own mail.
 */

import { SendUnconfirmedError } from '@/lib/jmap/email-submission';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Email } from '@/lib/jmap/types';
import { policyForAccount } from '@/lib/org/account-subjects';
import { emailKeyFor } from '@/lib/thread-utils';
import { debug } from '@/lib/debug';
import { splitScopedId } from '@/lib/jmap/scoped-ids';
import { currentStoreEpoch } from '@/lib/store-epoch';
import { useAuthStore } from '@/stores/auth-store';
import { askedAbout } from '@/stores/email/asked-view';
import { resolveEmailActionContext } from '@/stores/email/routing';
import { usePhishingReportStore } from '@/stores/phishing-report-store';
import { emailHooks } from '@/lib/plugin-hooks';
import {
  PHISHING_KEYWORD,
  phishingReportSetup,
  sendPhishingReport,
  type ArfInput,
  type PhishingReportSetup,
} from './phishing-report';
import type { StoreGet } from '@/stores/email/types';

/** The report setup for a message, from the policy of the account it is in. */
export function phishingSetupForEmail(email: Pick<Email, 'sourceClientAccountId'> | null | undefined): PhishingReportSetup | null {
  return phishingReportSetup(policyForAccount(email?.sourceClientAccountId));
}

interface MovedReport {
  email: Email;
  /** The login and account it is in, and the folder it was in (null: not known). */
  client: IJMAPClient;
  accountId?: string;
  mailboxId: string | null;
  /**
   * Moved through this store (its undo cache knows the folder), with the login browsed then:
   * good as long as neither login changes. Else straight through the client.
   */
  store?: { get: StoreGet; epoch: number; viewing: string | null };
}

export interface PhishingReportOutcome {
  unconfirmed: Email[];
  /** Every address the reports went to (accounts with different policies differ). */
  addresses: string[];
  /** Reports that went out. */
  reported: Email[];
  /** Messages whose report didn't go out. */
  failed: Email[];
  /** Reported, but the move to Junk failed or a plugin stopped it. */
  notMoved: Email[];
  /** What undo moves back. */
  moved: MovedReport[];
}

// Loaded only when an admin picked the ARF format.
async function loadArfBuilder(): Promise<(input: ArfInput) => Promise<Blob>> {
  const { buildArfReportBlob } = await import('./phishing-report-arf');
  return buildArfReportBlob;
}

/** The folder a message is in, for a move back that the store can't do. */
function firstMailboxId(email: Email): string | null {
  const id = Object.keys(email.mailboxIds ?? {}).find((folder) => email.mailboxIds[folder]);
  return id ? splitScopedId(id)?.id ?? id : null;
}

/**
 * Reports each message on its own, then moves it to Junk. Messages that
 * can't be reported (reporting off for their account) count as failed, and
 * so do the rest once their login is no longer on screen.
 * `answered`: where they were when it was asked (askedAbout), in the store of
 * the list or tab that asked.
 */
export async function reportEmailsAsPhishing(get: StoreGet, emails: Email[], answered = askedAbout(get, emails)): Promise<PhishingReportOutcome> {
  const active = useAuthStore.getState().client;
  if (!active) throw new Error('Not signed in');
  const outcome: PhishingReportOutcome = { addresses: [], reported: [], unconfirmed: [], failed: [], notMoved: [], moved: [] };
  let buildArf: ((input: ArfInput) => Promise<Blob>) | undefined;
  const epoch = currentStoreEpoch();

  for (const email of emails) {
    const asked = answered();
    const setup = asked.gone ? null : phishingSetupForEmail(email);
    if (!setup) {
      outcome.failed.push(email);
      continue;
    }
    if (!outcome.addresses.includes(setup.address)) outcome.addresses.push(setup.address);
    // The message's own login and account: its stamps (a Pro tab stamps the
    // message it shows), else the folder it is listed in. A login without a
    // client fails here: its ids name other messages through any other one.
    let route: ReturnType<typeof resolveEmailActionContext>;
    try {
      route = resolveEmailActionContext(asked.get, email, active);
    } catch (error) {
      debug.error('Phishing report failed:', error);
      outcome.failed.push(email);
      continue;
    }
    const { client, accountId } = route;
    try {
      if (setup.format === 'arf' && !buildArf) buildArf = await loadArfBuilder();
      await sendPhishingReport(email, { client, sourceAccountId: accountId ?? client.getAccountId(), setup, buildArf });
    } catch (error) {
      if (error instanceof SendUnconfirmedError) outcome.unconfirmed.push(email);
      else {
        debug.error('Phishing report failed:', error);
        outcome.failed.push(email);
      }
      continue;
    }
    outcome.reported.push(email);
    const listed = answered();
    // Every open view of it shows the banner and turns its links off now.
    if (currentStoreEpoch() === epoch) usePhishingReportStore.getState().markReported([emailKeyFor(email)], true);

    // Like "Mark as spam" (plugins' onBeforeEmailSpamToggle still runs),
    // with $phishing, and read: it shouldn't count as new mail in Junk.
    const store = listed.get();
    const known = !listed.view && !listed.gone && (store.emails.some((e) => emailKeyFor(e) === emailKeyFor(email))
      || (!!store.selectedEmail && emailKeyFor(store.selectedEmail) === emailKeyFor(email)));
    const mailboxId = firstMailboxId(email);
    try {
      if (known) {
        const moved = await store.markAsSpam(active, email.id, emailKeyFor(email), { keywords: [PHISHING_KEYWORD], markRead: true });
        if (moved) outcome.moved.push({ email, client, accountId, mailboxId, store: { get: listed.get, epoch, viewing: store.viewingAccountId } });
        else outcome.notMoved.push(email);
      } else {
        // A message the list doesn't hold (a Pro tab, a conversation's older
        // message) or no longer shows: straight to its account, with the plugins' spam hooks
        // as "Mark as spam" runs them.
        const toggle = { emailIds: [email.id], spam: true };
        if (emailHooks.onBeforeEmailSpamToggle.size > 0 && !(await emailHooks.onBeforeEmailSpamToggle.intercept(toggle))) {
          outcome.notMoved.push(email);
          continue;
        }
        await client.markAsSpam(email.id, accountId, true, [PHISHING_KEYWORD]);
        void emailHooks.onEmailSpamToggle.emit(toggle);
        if (mailboxId) outcome.moved.push({ email, client, accountId, mailboxId });
      }
    } catch (error) {
      debug.error('Moving a reported message to Junk failed:', error);
      outcome.notMoved.push(email);
    }
  }
  return outcome;
}

/** Moves the reported messages back and clears $junk and $phishing. Resolves to how many came back. */
export async function undoPhishingReports(outcome: PhishingReportOutcome): Promise<number> {
  const active = useAuthStore.getState().client;
  if (!active) return 0;
  let back = 0;
  for (const { email, client, accountId, mailboxId, store } of outcome.moved) {
    const sameLogin = !store || store.epoch === currentStoreEpoch();
    try {
      let done = false;
      if (store && sameLogin && store.get().viewingAccountId === store.viewing) {
        done = await store.get().undoSpam(active, email.id, emailKeyFor(email), { clearKeywords: [PHISHING_KEYWORD] });
      } else if (mailboxId) {
        const toggle = { emailIds: [email.id], spam: false };
        if (emailHooks.onBeforeEmailSpamToggle.size > 0 && !(await emailHooks.onBeforeEmailSpamToggle.intercept(toggle))) continue;
        await client.undoSpam(email.id, mailboxId, accountId, [PHISHING_KEYWORD]);
        void emailHooks.onEmailSpamToggle.emit(toggle);
        done = true;
      }
      if (done) {
        back++;
        if (sameLogin) usePhishingReportStore.getState().markReported([emailKeyFor(email)], false);
      }
    } catch (error) {
      debug.error('Moving a reported message back failed:', error);
    }
  }
  return back;
}

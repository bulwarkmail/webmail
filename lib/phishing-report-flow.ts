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
import { actionKeyFor } from '@/lib/mail-origin';
import { debug } from '@/lib/debug';
import { splitScopedId } from '@/lib/jmap/scoped-ids';
import { useAuthStore } from '@/stores/auth-store';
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
import { listedOrOpen, singleEmailMatcher } from '@/stores/email/row-patches';

/** The report setup for a message, from the policy of the account it is in. */
export function phishingSetupForEmail(email: Pick<Email, 'sourceClientAccountId'> | null | undefined): PhishingReportSetup | null {
  return phishingReportSetup(policyForAccount(email?.sourceClientAccountId));
}

interface MovedReport {
  email: Email;
  /** Moved through the store (its undo cache knows the folder) or straight through the client. */
  via: 'store' | { client: IJMAPClient; accountId?: string; mailboxId: string };
  /** What the store's undo record is kept under. */
  record?: string;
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
  const ids = Object.keys(email.mailboxIds ?? {}).filter((id) => email.mailboxIds[id]);
  return ids[0] ?? null;
}

/**
 * Reports each message on its own, then moves it to Junk. Messages that
 * can't be reported (reporting off for their account) count as failed, and so
 * do the rest once the list they were in is no longer shown (`isOver`).
 */
export async function reportEmailsAsPhishing(get: StoreGet, emails: Email[], isOver = () => false): Promise<PhishingReportOutcome> {
  const active = useAuthStore.getState().client;
  if (!active) throw new Error('Not signed in');
  const outcome: PhishingReportOutcome = { addresses: [], reported: [], unconfirmed: [], failed: [], notMoved: [], moved: [] };
  let buildArf: ((input: ArfInput) => Promise<Blob>) | undefined;

  for (const email of emails) {
    const setup = isOver() ? null : phishingSetupForEmail(email);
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
      route = resolveEmailActionContext(get, email, active);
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
    // Every open view of it shows the banner and turns its links off now.
    if (!isOver()) usePhishingReportStore.getState().markReported([emailKeyFor(email)], true);

    // Like "Mark as spam" (plugins' onBeforeEmailSpamToggle still runs),
    // with $phishing, and read: it shouldn't count as new mail in Junk.
    const store = get();
    const known = !isOver() && !!listedOrOpen(store, singleEmailMatcher(email.id, actionKeyFor(email)));
    try {
      if (known) {
        let record: string | undefined;
        const moved = await store.markAsSpam(active, email.id, actionKeyFor(email), { keywords: [PHISHING_KEYWORD], markRead: true, onRecord: (key) => { record = key; } });
        if (moved) outcome.moved.push({ email, via: 'store', record });
        else outcome.notMoved.push(email);
      } else {
        // A message the list doesn't hold (a Pro tab, a conversation's older
        // message): straight to its account, with the plugins' spam hooks
        // as "Mark as spam" runs them.
        const toggle = { emailIds: [email.id], spam: true };
        if (emailHooks.onBeforeEmailSpamToggle.size > 0 && !(await emailHooks.onBeforeEmailSpamToggle.intercept(toggle))) {
          outcome.notMoved.push(email);
          continue;
        }
        // A shared account's folder is listed under its account, too: the server wants its own id.
        const listedId = firstMailboxId(email);
        const mailboxId = listedId && (splitScopedId(listedId)?.id ?? listedId);
        await client.markAsSpam(email.id, accountId, true, [PHISHING_KEYWORD]);
        void emailHooks.onEmailSpamToggle.emit(toggle);
        if (mailboxId) outcome.moved.push({ email, via: { client, accountId, mailboxId } });
      }
    } catch (error) {
      debug.error('Moving a reported message to Junk failed:', error);
      outcome.notMoved.push(email);
    }
  }
  return outcome;
}

/** Moves the reported messages back and clears $junk and $phishing. Resolves to how many came back. */
export async function undoPhishingReports(get: StoreGet, outcome: PhishingReportOutcome): Promise<number> {
  const active = useAuthStore.getState().client;
  if (!active) return 0;
  let back = 0;
  for (const { email, via, record } of outcome.moved) {
    try {
      let done = false;
      if (via === 'store') {
        // Without a record nobody knows which account's folder it goes back to.
        done = !!record && await get().undoSpam(active, email.id, actionKeyFor(email), { clearKeywords: [PHISHING_KEYWORD], record });
      } else {
        const toggle = { emailIds: [email.id], spam: false };
        if (emailHooks.onBeforeEmailSpamToggle.size > 0 && !(await emailHooks.onBeforeEmailSpamToggle.intercept(toggle))) continue;
        await via.client.undoSpam(email.id, via.mailboxId, via.accountId, [PHISHING_KEYWORD]);
        void emailHooks.onEmailSpamToggle.emit(toggle);
        done = true;
      }
      if (done) {
        back++;
        usePhishingReportStore.getState().markReported([emailKeyFor(email)], false);
      }
    } catch (error) {
      debug.error('Moving a reported message back failed:', error);
    }
  }
  return back;
}

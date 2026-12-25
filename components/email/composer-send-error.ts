import { unconfirmedWithoutCopy } from "@/lib/outgoing/unconfirmed";
import { isServerOutage } from "@/lib/jmap/offline-hooks";
import { RequestTimeoutError } from "@/lib/jmap/core/errors";
import { RecipientsRejectedError, SendUnconfirmedError, SubmissionQuotaError, formatRejectedRecipients } from "@/lib/jmap/email-submission";
import { ScheduleTooLateError } from "@/lib/jmap/submission-limits";
import { sendFailureMessage } from "@/lib/send-failure-message";

/** Offline mode's refusals to keep a send (#523) and the text that explains each. */
const OFFLINE_SEND_ERRORS: Record<string, string> = {
  OfflinePluginsDownError: 'errors.plugins_down',
  OfflineFileMissingError: 'errors.file_missing',
  OfflineUnavailableError: 'errors.unavailable',
  SendNotStartedError: 'errors.unavailable',
};

type Translate = (key: string, values?: Record<string, string>) => string;

/**
 * The toast for a send that failed in the composer, which stays open with
 * the message: a title, and the details under it when there are any.
 * `t` reads email_composer, `tOffline` offline, `tOfflineNotes` offlineConflicts.
 */
export function composerSendErrorToast(
  err: unknown,
  { t, tViewer, tOffline, tOfflineNotes }: { t: Translate; tViewer: Translate; tOffline: Translate; tOfflineNotes: Translate },
): { title: string; options?: { message?: string } } {
  if (err instanceof RecipientsRejectedError) {
    // Nothing went out; the message stays open here so the addresses
    // can be fixed. The SMTP replies say why each one was refused (#1123).
    return { title: t('send_recipients_rejected'), options: { message: formatRejectedRecipients(err.recipients) } };
  }
  // A timeout is not a clean failure: the submission may have reached the
  // server and gone out, with only the answer lost. Saying "send failed"
  // would invite a re-send and a duplicate, so point at Sent instead (#702).
  // The same goes for a send the server answered without confirming it.
  if (err instanceof SendUnconfirmedError && !err.keepsCopy) {
    return { title: unconfirmedWithoutCopy(tViewer('undo_send_failed')) };
  }
  if (err instanceof RequestTimeoutError || err instanceof SendUnconfirmedError) return { title: t('send_timeout') };
  if (err instanceof ScheduleTooLateError) return { title: t('schedule_send_too_late') };
  // At a full submission quota only an administrator can help.
  if (err instanceof SubmissionQuotaError) return { title: sendFailureMessage(err, t) };
  // Never sent: no free connection to the server in time (RequestNotSentError).
  if (isServerOutage(err) || (err instanceof Error && err.name === 'RequestNotSentError')) {
    return { title: t('send_failed'), options: { message: tOfflineNotes('server_not_answering') } };
  }
  if (err instanceof Error && OFFLINE_SEND_ERRORS[err.name]) {
    // Offline mode (#523) refused to keep it: says why, in the user's language.
    return { title: t('send_failed'), options: { message: tOffline(OFFLINE_SEND_ERRORS[err.name]) } };
  }
  if (err instanceof TypeError || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    // fetch() rejects with a TypeError when the network is gone; its
    // "Failed to fetch" told the user nothing.
    return { title: t('send_failed'), options: { message: t('send_offline') } };
  }
  // The server's own words go under a plain title instead of on their own.
  return { title: t('send_failed'), options: { message: err instanceof Error ? err.message : undefined } };
}

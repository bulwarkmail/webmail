/**
 * Sending iMIP (RFC 6047) in the Bulwark layer: invitations, cancellations
 * and replies for calendar events, imported into Sent and submitted with an
 * explicit envelope.
 */
import { invoke, sendBatch, call } from "./core/batch";
import type { Mailbox, CalendarEvent } from "./types";
import { KEYWORD_DRAFT, KEYWORD_SEEN, keywordPointer } from "./patch-pointer";
import { debug } from "@/lib/debug";
import type { ClientHost } from "./client-host";
import { escapeIcsText, icsParamValue } from "@/lib/ics-format";
import { generateMessageId, SendUnconfirmedError, sendMethodErrors, submissionFailure } from "./email-submission";
import { mailboxIdsReplacement } from "./mailbox-wire";
import { icsDateLine, imipCalendar } from "./imip";

export class ImipSteps {
  constructor(private readonly c: ClientHost) {}

  /**
   * Send an iMIP (RFC 6047) REPLY email to the organizer after an RSVP.
   *
   * Fallback only: when `sendSchedulingMessages` is passed to the
   * CalendarEvent/set RSVP patch, the server sends the iTIP REPLY itself -
   * calling this in addition produces duplicate reply emails.
   */
  async sendImipReply(opts: {
    organizerEmail: string;
    organizerName?: string;
    attendeeEmail: string;
    attendeeName?: string;
    uid: string;
    summary?: string;
    dtStart?: string;
    dtEnd?: string;
    timeZone?: string;
    isAllDay?: boolean;
    sequence?: number;
    status: 'ACCEPTED' | 'TENTATIVE' | 'DECLINED';
    identityId?: string;
  }): Promise<void> {
    if (!opts.uid) {
      debug.warn('calendar', '[iMIP] sendImipReply aborted: missing UID');
      return;
    }
    const mailboxes = await this.#imipMailboxes();
    const identityId = opts.identityId || await this.#imipIdentityId(opts.attendeeEmail);

    // iCalendar REPLY (RFC 5546 §3.2.3)
    const body: string[] = [];
    if (opts.dtStart) body.push(icsDateLine('DTSTART', opts.dtStart, opts.isAllDay, opts.timeZone));
    if (opts.dtEnd) body.push(icsDateLine('DTEND', opts.dtEnd, opts.isAllDay, opts.timeZone));
    if (opts.summary) body.push(`SUMMARY:${escapeIcsText(opts.summary)}`);
    if (opts.sequence != null) body.push(`SEQUENCE:${opts.sequence}`);
    const orgCn = opts.organizerName ? `;CN=${icsParamValue(opts.organizerName)}` : '';
    body.push(`ORGANIZER${orgCn}:mailto:${opts.organizerEmail}`);
    const attCn = opts.attendeeName ? `;CN=${icsParamValue(opts.attendeeName)}` : '';
    body.push(`ATTENDEE;PARTSTAT=${opts.status}${attCn}:mailto:${opts.attendeeEmail}`);
    const ics = imipCalendar('REPLY', opts.uid, body);
    debug.log('calendar', '[iMIP] Generated ICS:\n' + ics);

    const statusLabels: Record<string, string> = {
      ACCEPTED: 'Accepted',
      TENTATIVE: 'Tentative',
      DECLINED: 'Declined',
    };
    const statusLabel = statusLabels[opts.status] || opts.status;
    debug.log('calendar', '[iMIP] identityId:', identityId);

    await this.#sendImipMessage({
      kind: 'reply',
      emailId: `imip-reply-${Date.now()}`,
      from: { name: opts.attendeeName || undefined, email: opts.attendeeEmail },
      to: [{ name: opts.organizerName || undefined, email: opts.organizerEmail }],
      subject: `${statusLabel}: ${opts.summary || 'Event'}`,
      text: `${opts.attendeeName || opts.attendeeEmail} has ${statusLabel.toLowerCase()} the invitation to: ${opts.summary || 'Event'}`,
      method: 'REPLY',
      fileName: 'reply.ics',
      ics,
      identityId,
      mailboxes,
    });
    debug.log('calendar', '[iMIP] sendImipReply completed successfully');
  }
  /** Sent and Drafts of the primary account, where an iMIP message is filed. */
  async #imipMailboxes(): Promise<{ sent: Mailbox; drafts: Mailbox }> {
    const mailboxes = await this.c.api.getMailboxes();
    const sent = mailboxes.find(mb => mb.role === 'sent');
    if (!sent) {
      throw new Error('No sent mailbox found');
    }
    const drafts = mailboxes.find(mb => mb.role === 'drafts');
    if (!drafts) {
      throw new Error('No drafts mailbox found');
    }
    return { sent, drafts };
  }
  /** The identity with the address `email`, else the first one, else the account id. */
  async #imipIdentityId(email: string): Promise<string> {
    const identityResult = await invoke(this.c.transport,
      call("Identity/get", { accountId: this.c.accountId }),
      { onError: 'empty', empty: undefined },
    );
    if (!identityResult) return this.c.accountId;
    const identities = (identityResult.list || []) as { id: string; email: string }[];
    const match = identities.find((id) => id.email === email);
    return match?.id || identities[0]?.id || this.c.accountId;
  }
  /**
   * Sends an iMIP message (RFC 6047): a text part and the iCalendar object,
   * saved in Drafts and filed in Sent once submitted, as sendEmail does.
   */
  async #sendImipMessage(message: {
    kind: 'reply' | 'invitation' | 'cancellation';
    emailId: string;
    from: { name?: string; email: string };
    to: Array<{ name?: string; email: string }>;
    subject: string;
    text: string;
    method: 'REQUEST' | 'CANCEL' | 'REPLY';
    fileName: string;
    ics: string;
    identityId: string;
    mailboxes: { sent: Mailbox; drafts: Mailbox };
  }): Promise<void> {
    const emailCreate: Record<string, unknown> = {
      from: [message.from],
      to: message.to,
      subject: message.subject,
      messageId: [generateMessageId(message.from.email)],
      keywords: { [KEYWORD_SEEN]: true, [KEYWORD_DRAFT]: true },
      mailboxIds: { [message.mailboxes.drafts.id]: true },
      bodyStructure: {
        // RFC 6047 §3 requires multipart/mixed when a text/calendar part is present.
        // Using multipart/alternative causes most clients to ignore the iTIP method.
        // @see https://www.rfc-editor.org/rfc/rfc6047#section-3
        // @see https://devguide.calconnect.org/iMIP/iMIPBest-Practices/
        // Note: Gmail-to-Gmail events use Google's internal scheduling API, not iMIP.
        // This fix targets non-Gmail organizers and external CalDAV servers.
        type: 'multipart/mixed',
        subParts: [
          { partId: 'text', type: 'text/plain' },
          { partId: 'cal', type: `text/calendar; method=${message.method}; charset=UTF-8`, disposition: 'inline', name: message.fileName },
        ],
      },
      bodyValues: {
        text: { value: message.text },
        cal: { value: message.ics },
      },
    };

    const submissionAccountId = this.c.api.submissionAccountFor();
    const methodCalls = [
      call("Email/set", {
        accountId: this.c.accountId,
        create: { [message.emailId]: emailCreate },
      }),
      call("EmailSubmission/set", {
        accountId: submissionAccountId,
        create: { "sub-1": { emailId: `#${message.emailId}`, identityId: message.identityId } },
        onSuccessUpdateEmail: {
          "#sub-1": {
            ...mailboxIdsReplacement(message.mailboxes.sent.id),
            [keywordPointer(KEYWORD_DRAFT)]: null,
          },
        },
      }, "1"),
    ];

    debug.log('calendar', '[iMIP] Sending JMAP request with', methodCalls.length, 'method calls');
    debug.log('calendar', '[iMIP] Email create payload:', JSON.stringify(emailCreate, null, 2));

    // Only the server may answer a send: a local answer would read as a
    // plain failure instead of "unconfirmed" (#2125).
    const response = await sendBatch(this.c.transport, methodCalls, undefined, { networkOnly: true }).catch((error: unknown) => {
      throw submissionFailure(error);
    });

    debug.log('calendar', '[iMIP] JMAP response:', JSON.stringify(response.methodResponses, null, 2));

    const { failure } = sendMethodErrors(response.methodResponses);
    if (failure) {
      debug.error('[iMIP] method error:', failure);
      throw new Error(failure.description || `iMIP ${message.kind} failed: ${failure.type}`);
    }

    for (const [name, result] of response.methodResponses ?? []) {
      if (name === 'error') continue;
      const firstError = Object.values(result.notCreated ?? {})[0] as { description?: string; type?: string } | undefined;
      if (firstError) {
        debug.error('[iMIP] create error:', JSON.stringify(result.notCreated, null, 2));
        throw new Error(firstError.description || firstError.type || `Failed to send iMIP ${message.kind}`);
      }
    }
    const submission = response.methodResponses?.find(([name, , id]) => name === 'EmailSubmission/set' && id === '1');
    const submissionId = submission?.[0] === 'EmailSubmission/set' ? submission[1].created?.['sub-1']?.id : undefined;
    if (!submissionId) throw new SendUnconfirmedError();
    const created = response.methodResponses?.find(([name, , id]) => name === 'Email/set' && id === '0');
    const createdId = created?.[0] === 'Email/set' ? created[1].created?.[message.emailId]?.id : undefined;
    if (createdId) await this.c.fileImmediateSend(submissionId, createdId, this.c.accountId, submissionAccountId);
  }
  /**
   * Send an iMIP (RFC 6047) REQUEST email to all participants of a calendar event.
   *
   * Fallback only: when `sendSchedulingMessages` is passed to CalendarEvent/set,
   * the server (Stalwart) queues the iTIP messages itself - calling this in
   * addition produces duplicate invitation emails. Note the generated ICS is
   * a minimal snapshot (no RRULE/VTIMEZONE), so server-side scheduling should
   * always be preferred.
   */
  async sendImipInvitation(event: CalendarEvent): Promise<void> {
    await this.#sendImipForEvent(event, 'invitation');
  }
  /**
   * Send an iMIP (RFC 6047) CANCEL email to all participants of a calendar event.
   *
   * Fallback only: when `sendSchedulingMessages` is passed to the
   * CalendarEvent/set destroy, the server sends the iTIP CANCEL itself -
   * calling this in addition produces duplicate cancellation emails.
   */
  async sendImipCancellation(event: CalendarEvent): Promise<void> {
    await this.#sendImipForEvent(event, 'cancellation');
  }
  /** The iMIP REQUEST or CANCEL of an event the user organises, to every attendee. */
  async #sendImipForEvent(event: CalendarEvent, kind: 'invitation' | 'cancellation'): Promise<void> {
    const cancel = kind === 'cancellation';
    const caller = cancel ? 'sendImipCancellation' : 'sendImipInvitation';
    if (!event.participants) return;
    if (!event.uid) {
      debug.warn('calendar', `[iMIP] ${caller} aborted: event has no UID`, { eventId: event.id });
      return;
    }
    if (cancel && event.status && event.status !== 'cancelled') {
      debug.warn('calendar', 'sendImipCancellation called on non-cancelled event, status:', event.status);
    }

    const mailboxes = await this.#imipMailboxes();

    const organizerEntry = Object.values(event.participants).find(p => p.roles?.owner);
    const organizerEmail = organizerEntry?.email || organizerEntry?.sendTo?.imip?.replace('mailto:', '') || this.c.username;
    const organizerName = organizerEntry?.name || '';
    const identityId = await this.#imipIdentityId(organizerEmail);

    const attendees = Object.values(event.participants).filter(p => !p.roles?.owner);
    if (attendees.length === 0) return;

    const body: string[] = [];
    if (cancel) body.push('STATUS:CANCELLED');
    if (event.start) body.push(icsDateLine('DTSTART', event.start, event.showWithoutTime, event.timeZone));
    // Prefer DURATION over DTEND (RFC 5545 §3.6.1): DTSTART above is a local
    // date-time (optionally with TZID) while event.utcEnd is a UTC instant -
    // emitting both mixed reference frames, and paired a floating DTSTART
    // with a UTC DTEND for events without a timezone.
    if (!cancel && event.duration) {
      body.push(`DURATION:${event.duration}`);
    } else if (!cancel && event.utcEnd) {
      body.push(icsDateLine('DTEND', event.utcEnd, event.showWithoutTime, event.timeZone));
    }
    if (event.title) body.push(`SUMMARY:${escapeIcsText(event.title)}`);
    if (!cancel && event.description) body.push(`DESCRIPTION:${escapeIcsText(event.description)}`);
    if (event.sequence != null) body.push(`SEQUENCE:${event.sequence}`);
    if (!cancel && event.status) body.push(`STATUS:${event.status.toUpperCase()}`);

    const orgCn = organizerName ? `;CN=${icsParamValue(organizerName)}` : '';
    body.push(`ORGANIZER${orgCn}:mailto:${organizerEmail}`);

    for (const attendee of attendees) {
      const email = attendee.email || attendee.sendTo?.imip?.replace('mailto:', '');
      if (!email) continue;
      const cn = attendee.name ? `;CN=${icsParamValue(attendee.name)}` : '';
      if (cancel) {
        body.push(`ATTENDEE${cn}:mailto:${email}`);
        continue;
      }
      const partstat = attendee.participationStatus
        ? `;PARTSTAT=${attendee.participationStatus.toUpperCase()}`
        : ';PARTSTAT=NEEDS-ACTION';
      const rsvp = attendee.expectReply ? ';RSVP=TRUE' : '';
      body.push(`ATTENDEE${cn}${partstat}${rsvp}:mailto:${email}`);
    }
    const method = cancel ? 'CANCEL' : 'REQUEST';
    const ics = imipCalendar(method, event.uid, body);

    const toAddresses = attendees
      .map(a => ({ name: a.name || undefined, email: a.email || a.sendTo?.imip?.replace('mailto:', '') || '' }))
      .filter(a => a.email);
    if (toAddresses.length === 0) return;

    const title = event.title || 'Event';
    await this.#sendImipMessage({
      kind,
      emailId: `${cancel ? 'imip-cancel' : 'imip-invite'}-${Date.now()}`,
      from: { name: organizerName || undefined, email: organizerEmail },
      to: toAddresses,
      subject: cancel ? `Cancelled: ${title}` : `Invitation: ${title}`,
      text: cancel ? `The event "${title}" has been cancelled.` : `You have been invited to: ${title}`,
      method,
      fileName: cancel ? 'cancel.ics' : 'invite.ics',
      ics,
      identityId,
      mailboxes,
    });
  }
}

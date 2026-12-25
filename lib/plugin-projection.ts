// Projection helpers - convert host-internal types into the read-only views
// that plugins consume. Keeping this in one place ensures every slot/hook
// hands plugins the same shape declared in plugin-types.ts.

import type {
  CalendarEvent, CalendarTask, ContactCard, Email, EmailBodyPart, FileNode, Identity, VacationResponse,
} from '@/lib/jmap/types';
import type {
  CalendarEventView, ContactView, EmailReadView, EmailSummary, FileResourceView, IdentityView,
  TaskView, TemplateView, VacationView,
} from '@/lib/plugin-types';
import type { EmailTemplate } from '@/lib/template-types';
import { generateEmailSource } from '@/lib/email-source';
import { isServerSetKeyword } from '@/lib/jmap/server-keywords';
import { fileNodeKind } from '@/lib/jmap/filenode-kind';
import { attachmentExtras, cidAltTexts } from '@/lib/plugin-sandbox/assistant/b.projection';
import { htmlToPlainText } from '@/lib/html-to-text';
import { mailLanguage } from '@/lib/mail-language';
import { detectLanguage } from '@/lib/language-detect';
import { findMeetingLink } from '@/lib/event-links';
import { markPlainData } from '@/lib/plugin-sandbox/plain-data';

// Resolve a message's plain-text body from its JMAP body parts. Plugins that
// translate or scan content need the real body, not just the short `preview`
// snippet. Per RFC 8621 textBody lists the text/html part when a message has
// no text/plain alternative, so each part is read by its own type: HTML is
// converted to text, never handed on as source. Falls back to preview.
export function plainTextFromEmail(email: Email): string {
  const values = email.bodyValues || {};
  // A part without a type counts as the kind of list it is in.
  const collect = (parts: EmailBodyPart[] | undefined, untyped: string) =>
    (parts || [])
      .map((p) => {
        const value = values[p.partId]?.value;
        if (typeof value !== 'string' || !value) return '';
        return (p.type || untyped).toLowerCase() === 'text/html'
          ? htmlToPlainText(value, { paragraphSpacing: true, mailMarkup: true })
          : value;
      })
      .filter((v) => v.trim().length > 0)
      .join('\n')
      .trim();

  return collect(email.textBody, 'text/plain')
    || collect(email.htmlBody, 'text/html')
    || (email.preview || '').trim();
}

/**
 * `accountId` names the JMAP account the message is in; rows of merged views
 * carry it, others only the caller knows (see EmailReadView.accountId).
 */
/** A property worked out the first time it is read (and then kept), enumerable like a plain one. */
function defineLazy<T extends object>(target: T, key: string, compute: () => unknown): void {
  let done = false;
  let value: unknown;
  Object.defineProperty(target, key, {
    enumerable: true,
    configurable: true,
    get() {
      if (!done) {
        value = compute();
        done = true;
      }
      return value;
    },
  });
}

/** Views already made, per message object and account: every slot, hook and notice of one open shares one. */
const readViews = new WeakMap<Email, Map<string, EmailReadView>>();

/**
 * A copy of a read view with more fields, keeping the lazy ones lazy (a
 * spread would work them all out).
 */
export function readViewWith(view: EmailReadView, extra: object): EmailReadView {
  if (Object.keys(extra).length === 0) return view;
  return markPlainData(Object.defineProperties(Object.defineProperties({}, Object.getOwnPropertyDescriptors(view)), Object.getOwnPropertyDescriptors(extra)) as EmailReadView);
}

/**
 * The message as plugins read it. One view per message object (and
 * account), so the reader's slots, onEmailOpen, the notices and the detail
 * rows of one open share it. Its costly fields (the plain text, the whole
 * source, the language) are worked out the first time something reads them:
 * when the view is posted to a plugin, after the body has been drawn, never
 * while the reader renders.
 */
export function emailToReadView(email: Email, accountId = email.sourceAccountId): EmailReadView {
  let byAccount = readViews.get(email);
  const memoKey = accountId ?? '';
  const known = byAccount?.get(memoKey);
  if (known) return known;
  const view = buildReadView(email, accountId);
  if (!byAccount) readViews.set(email, byAccount = new Map());
  byAccount.set(memoKey, view);
  return view;
}

function buildReadView(email: Email, accountId: string | undefined): EmailReadView {
  const alts = cidAltTexts(email);
  let text: string | null = null;
  const textOf = () => (text ??= plainTextFromEmail(email));
  const view = {
    id: email.id,
    ...(accountId ? { accountId } : {}),
    threadId: email.threadId,
    mailboxIds: Object.keys(email.mailboxIds || {}).filter(k => email.mailboxIds[k]),
    from: (email.from || []).map(a => ({ name: a.name || '', email: a.email })),
    to: (email.to || []).map(a => ({ name: a.name || '', email: a.email })),
    cc: (email.cc || []).map(a => ({ name: a.name || '', email: a.email })),
    subject: email.subject || '',
    receivedAt: email.receivedAt,
    isRead: !!email.keywords?.['$seen'],
    isFlagged: !!email.keywords?.['$flagged'],
    hasAttachment: email.hasAttachment,
    attachments: (email.attachments || [])
      .filter((part) => !!part.blobId)
      .map((part) => ({
        blobId: part.blobId as string,
        name: part.name || '',
        type: part.type || 'application/octet-stream',
        size: part.size || 0,
        inline: part.disposition === 'inline' || !!part.cid,
        ...attachmentExtras(part, alts),
      })),
    preview: email.preview || '',
    headers: email.headers,
    // Stalwart 1.0's attachment keywords are what `hasAttachment` says.
    keywords: Object.keys(email.keywords || {}).filter(k => email.keywords[k] && !isServerSetKeyword(k)),
    auth: email.authenticationResults,
  } as EmailReadView;
  defineLazy(view, 'text', textOf);
  // What the mail says about its language, then a local guess from its text
  // (nothing is sent anywhere), so a translator can skip mail already in the
  // reader's language. Absent (undefined) when there is none.
  defineLazy(view, 'language', () => {
    const htmlPart = email.htmlBody?.[0];
    return mailLanguage(email, htmlPart ? email.bodyValues?.[htmlPart.partId]?.value : null) || undefined;
  });
  defineLazy(view, 'detectedLanguage', () => {
    const body = email.bodyValues ? textOf() : '';
    return (body ? detectLanguage(body) : null) || undefined;
  });
  defineLazy(view, 'source', () => generateEmailSource(email));
  // Strings, numbers, lists and records only: posted to every frame as one shared JSON copy.
  return markPlainData(view);
}

const trueKeys = (rec?: Record<string, boolean> | null): string[] =>
  Object.keys(rec || {}).filter((k) => rec?.[k]);

/** Headers and flags of a message, without the body (see EmailSummary). */
export function emailSummary(email: Email, accountId = email.sourceAccountId): EmailSummary {
  return {
    id: email.id,
    ...(accountId ? { accountId } : {}),
    threadId: email.threadId,
    mailboxIds: trueKeys(email.mailboxIds),
    from: (email.from || []).map((a) => ({ name: a.name || '', email: a.email })),
    to: (email.to || []).map((a) => ({ name: a.name || '', email: a.email })),
    subject: email.subject || '',
    receivedAt: email.receivedAt,
    preview: email.preview || '',
    keywords: trueKeys(email.keywords),
    hasAttachment: !!email.hasAttachment,
    size: email.size || 0,
  };
}

export function eventToView(event: CalendarEvent): CalendarEventView {
  const location = Object.values(event.locations || {})[0]?.name || '';
  return {
    id: event.id,
    uid: event.uid,
    calendarId: trueKeys(event.calendarIds)[0] || '',
    title: event.title || '',
    description: event.description || '',
    start: event.start,
    duration: event.duration,
    timeZone: event.timeZone,
    utcStart: event.utcStart,
    utcEnd: event.utcEnd,
    isAllDay: !!event.showWithoutTime,
    location,
    virtualLocation: findMeetingLink(event)?.uri ?? '',
    status: event.status,
    privacy: event.privacy ?? 'public',
    participants: Object.values(event.participants || {}).map((p) => ({
      name: p.name || '',
      email: p.email || '',
      role: trueKeys((p as { roles?: Record<string, boolean> }).roles).join(','),
      status: (p as { participationStatus?: string }).participationStatus || '',
    })),
    isRecurring: !!(event.recurrenceRules && event.recurrenceRules.length > 0),
    keywords: trueKeys(event.keywords),
  };
}

/** Only the parts that are known: 2010-06-05, 2010-06, 2010, --06-05 or --06. */
function anniversaryDate(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const v = value as { year?: number; month?: number; day?: number; utc?: string };
    if (typeof v.utc === 'string') return v.utc.slice(0, 10);
    // A day says nothing without its month.
    const parts = v.month ? [v.month, ...(v.day ? [v.day] : [])].map((part) => String(part).padStart(2, '0')) : [];
    if (v.year) return [String(v.year).padStart(4, '0'), ...parts].join('-');
    return parts.length > 0 ? `--${parts.join('-')}` : '';
  }
  return '';
}

export function contactToView(contact: ContactCard): ContactView {
  const components = contact.name?.components || [];
  const part = (kind: string) => components.filter((c) => c.kind === kind).map((c) => c.value).join(' ');
  return {
    id: contact.id,
    uid: contact.uid || '',
    addressBookId: trueKeys(contact.addressBookIds)[0] || '',
    kind: contact.kind || 'individual',
    fullName: contact.name?.full || [part('given'), part('surname')].filter(Boolean).join(' '),
    firstName: part('given'),
    lastName: part('surname'),
    emails: Object.values(contact.emails || {}).map((e) => e.address).filter(Boolean),
    phones: Object.values(contact.phones || {}).map((p) => p.number).filter(Boolean),
    company: Object.values(contact.organizations || {})[0]?.name || '',
    notes: Object.values(contact.notes || {}).map((n) => (n as { note?: string }).note || '').join('\n'),
    anniversaries: Object.values(contact.anniversaries || {}).map((a) => ({ kind: a.kind, date: anniversaryDate(a.date) })),
  };
}

export function taskToView(task: CalendarTask): TaskView {
  return {
    id: task.id,
    uid: task.uid,
    title: task.title || '',
    description: task.description || '',
    isComplete: task.progress === 'completed',
    progress: task.progress,
    dueDate: task.due,
    priority: task.priority ?? 0,
    calendarId: trueKeys(task.calendarIds)[0] || '',
    keywords: trueKeys(task.keywords),
    alerts: Object.fromEntries(Object.entries(task.alerts || {}).filter(([, alert]) => alert?.trigger).map(([id, alert]) => [id, {
      trigger: alert.trigger['@type'] === 'AbsoluteTrigger'
        ? { at: alert.trigger.when }
        : { offset: alert.trigger.offset, relativeTo: alert.trigger.relativeTo === 'end' ? 'due' as const : 'start' as const },
      action: alert.action === 'email' ? 'email' as const : 'display' as const,
      acknowledged: alert.acknowledged || null,
    }])),
    useDefaultAlerts: !!task.useDefaultAlerts,
    // A link to a stored blob (a file attached in another app) has no href to show.
    links: Object.fromEntries(Object.entries(task.links || {}).filter(([, link]) => typeof link?.href === 'string').map(([id, link]) => [id, {
      href: link.href as string,
      rel: link.rel || null,
      title: link.title || null,
      contentType: link.contentType || null,
    }])),
    relatedTo: Object.fromEntries(Object.entries(task.relatedTo || {}).map(([uid, relation]) => [uid, {
      relation: trueKeys(relation?.relation),
    }])),
  };
}

/**
 * A FileNode as plugins see it. Folder or file by fileNodeKind (Stalwart
 * 1.0's symlinks have no blob either, but hold nothing: they count as files).
 */
export function fileToView(node: FileNode, path = ''): FileResourceView {
  const isDir = fileNodeKind(node) === 'directory';
  return {
    id: node.id,
    name: node.name,
    type: isDir ? 'directory' : 'file',
    size: node.size || 0,
    mimeType: isDir ? '' : node.type,
    path,
    modified: node.modified,
  };
}

export function identityToView(identity: Identity): IdentityView {
  return {
    id: identity.id,
    name: identity.name || '',
    email: identity.email,
    replyTo: identity.replyTo?.map((a) => a.email).join(', ') || null,
    bcc: identity.bcc?.map((a) => a.email).join(', ') || null,
    htmlSignature: identity.htmlSignature || '',
    textSignature: identity.textSignature || '',
  };
}

export function templateToView(template: EmailTemplate): TemplateView {
  return {
    id: template.id,
    name: template.name,
    category: template.category,
    subject: template.subject || '',
    body: template.body || '',
    isHTML: !!template.isHTML,
  };
}

export function vacationToView(vacation: VacationResponse): VacationView {
  return {
    isEnabled: vacation.isEnabled,
    subject: vacation.subject || '',
    htmlBody: vacation.htmlBody || '',
    textBody: vacation.textBody || '',
    fromDate: vacation.fromDate,
    toDate: vacation.toDate,
  };
}

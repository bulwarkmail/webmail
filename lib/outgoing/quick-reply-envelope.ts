import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Email, Identity } from '@/lib/jmap/types';
import type { RescuedDraft } from '@/lib/popout/channel';
import { computeReplyThreadingHeaders } from '@/lib/email-threading';
import { deliveryAddresses, findComposeIdentityId, findDraftIdentityId, findReplyIdentityId } from '@/lib/reply-identity';
import { buildReplyRecipients, isSelfSent } from '@/lib/reply-recipients';
import { buildReplySubject } from '@/lib/subject-prefix';

type ReplySource = Pick<Email, 'from' | 'replyTo' | 'to' | 'cc' | 'bcc' | 'headers'>;

export interface QuickReplyEnvelope {
  recipients: string[];
  /** The identity the reply goes out as, the primary one when none matches. */
  sendingIdentity: Identity | undefined;
  primaryIdentity: Identity | undefined;
}

/**
 * Who a quick reply goes to and from whom: the composer's addressing rules
 * (Reply-To over From; for our own messages in a thread, the original
 * recipients instead of ourselves, #703), from the address the message was
 * delivered to, or for our own message the identity it was sent from.
 *
 * Quick reply resolves the user's OWN identities only. It deliberately does
 * NOT take the domain catch-all `From:` rewrite that the full composer
 * offers: this surface is a bare text box with no From row, so a rewritten
 * From would be applied with nothing on screen to show it - or to correct
 * it.
 *
 * `pluginIdentityId`: the identity a plugin picked (onSelectReplyIdentity,
 * lib/plugin-reply-identity.ts), shown under the box. It wins when it is
 * one of `identities`.
 */
export function quickReplyEnvelope(
  email: ReplySource,
  identities: Identity[],
  pluginIdentityId?: string | null,
  selfSentEmails?: string[],
): QuickReplyEnvelope {
  const ownIdentityEmails = identities.map((i) => i.email).filter(Boolean);
  const selfSent = selfSentEmails ?? ownIdentityEmails;
  const replySource = { from: email.from, replyToAddresses: email.replyTo, to: email.to, cc: email.cc };
  const recipients = quickReplyRecipients(email, identities, selfSentEmails).map((r) => r.email);
  const primaryIdentity = identities[0];
  const selfSentIdentityId = isSelfSent(replySource, selfSent)
    ? findDraftIdentityId(identities, email.from?.[0])
    : null;
  const sendingIdentityId = selfSentIdentityId
    ?? findReplyIdentityId(identities, {
      to: email.to,
      cc: email.cc,
      bcc: email.bcc,
      deliveredTo: deliveryAddresses(email.headers),
    })
    ?? (selfSentEmails?.[0] ? findComposeIdentityId(identities, selfSentEmails[0]) : null);
  const pluginIdentity = pluginIdentityId ? identities.find((i) => i.id === pluginIdentityId) : undefined;
  const sendingIdentity = pluginIdentity
    || (sendingIdentityId ? identities.find((i) => i.id === sendingIdentityId) : undefined)
    || primaryIdentity;
  return { recipients, sendingIdentity, primaryIdentity };
}

/**
 * The people a quick reply goes to, with their names, by the same rules as
 * quickReplyEnvelope: for the box's "Reply to Ben Carter…" placeholder.
 */
export function quickReplyRecipients(
  email: ReplySource,
  identities: Identity[],
  selfSentEmails?: string[],
): { name?: string; email: string }[] {
  const ownIdentityEmails = identities.map((i) => i.email).filter(Boolean);
  const replySource = { from: email.from, replyToAddresses: email.replyTo, to: email.to, cc: email.cc };
  return buildReplyRecipients(replySource, 'reply', ownIdentityEmails, selfSentEmails ?? ownIdentityEmails).to
    .filter((r): r is typeof r & { email: string } => Boolean(r.email))
    .map((r) => ({ name: r.name || undefined, email: r.email }));
}

interface QuickReplyDraftInput {
  email: Email;
  identities: Identity[];
  body: string;
  replyPrefix: string;
  /** The identity a plugin picked for the quick reply, see quickReplyEnvelope. */
  pluginIdentityId?: string | null;
  /** Self-sent addresses scoped to the mailbox holding `email` (#2194). */
  selfSentEmails?: string[];
}

/** The draft reply saveQuickReplyDraft saves. */
function quickReplyDraft(input: QuickReplyDraftInput) {
  const { email, identities, body, replyPrefix } = input;
  const { recipients, sendingIdentity } = quickReplyEnvelope(email, identities, input.pluginIdentityId, input.selfSentEmails);
  const threading = computeReplyThreadingHeaders({ messageId: email.messageId, references: email.references });
  return {
    to: recipients,
    subject: buildReplySubject(email.subject || '', replyPrefix),
    body,
    identityId: sendingIdentity?.id,
    fromEmail: sendingIdentity?.email,
    fromName: sendingIdentity?.name || undefined,
    inReplyTo: threading?.inReplyTo,
    references: threading?.references,
  };
}

/**
 * Saves the text of a quick reply as a draft reply: before an automatic
 * sign-out (lib/compose-flush-registry.ts), when its message is left, or when
 * its send failed after the reader moved on (lib/outgoing/unsent-quick-reply.ts).
 * Plain text, threaded like the reply would be (In-Reply-To, References), to
 * the recipients and from the identity the reply would have had; the signature
 * is added when it is sent. Resolves to the draft's id.
 */
export async function saveQuickReplyDraft({ client, ...input }: QuickReplyDraftInput & { client: IJMAPClient }): Promise<string> {
  const draft = quickReplyDraft(input);
  return client.createDraft(
    draft.to,
    draft.subject,
    draft.body,
    undefined,
    undefined,
    draft.identityId,
    draft.fromEmail,
    undefined,
    undefined,
    draft.fromName,
    undefined,
    draft.inReplyTo,
    draft.references,
  );
}

/** The same draft for the main window to save through `login`, as a message window closes (watchMainWindow). */
export function rescuedQuickReply({ login, ...input }: QuickReplyDraftInput & { login: string }): RescuedDraft {
  const draft = quickReplyDraft(input);
  return {
    ...draft,
    localAccountId: login,
    cc: [],
    bcc: [],
    attachments: [],
    state: {
      to: draft.to.join(', '), cc: '', bcc: '', subject: draft.subject, body: draft.body, showCc: false, showBcc: false,
      selectedIdentityId: draft.identityId ?? null, subAddressTag: '', mode: 'compose', draftId: null, plainTextMode: true,
      composerLogin: login, inReplyTo: draft.inReplyTo, references: draft.references, unsaved: true,
    },
  };
}

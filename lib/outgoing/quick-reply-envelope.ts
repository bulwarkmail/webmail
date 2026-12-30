import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Email, Identity } from '@/lib/jmap/types';
import type { RescuedDraft } from '@/lib/popout/channel';
import { noteDraftsDeleted } from '@/lib/compose/deleted-drafts';
import { computeReplyThreadingHeaders } from '@/lib/email-threading';
import { deliveryAddresses, findComposeIdentityId, findDraftIdentityId, findReplyIdentityId, namesAddress } from '@/lib/reply-identity';
import { buildReplyRecipients, isSelfSent, selfSentAddresses } from '@/lib/reply-recipients';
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
 *
 * `sharedMailboxEmail`: owner email of the shared/group mailbox holding the
 * message (#2194). `groupEmails`: confirmed group identities among the user's
 * own, which are not self-sent in the personal mailbox (#2699).
 */
export function quickReplyEnvelope(
  email: ReplySource,
  identities: Identity[],
  pluginIdentityId?: string | null,
  sharedMailboxEmail?: string,
  groupEmails: string[] = [],
): QuickReplyEnvelope {
  const ownIdentityEmails = identities.map((i) => i.email).filter(Boolean);
  const selfSent = selfSentAddresses(ownIdentityEmails, { sharedMailboxEmail, groupEmails });
  const replySource = { from: email.from, replyToAddresses: email.replyTo, to: email.to, cc: email.cc };
  const recipients = quickReplyRecipients(email, identities, sharedMailboxEmail, groupEmails).map((r) => r.email);
  const primaryIdentity = identities[0];
  const selfSentIdentityId = isSelfSent(replySource, selfSent)
    ? findDraftIdentityId(identities, email.from?.[0])
    : null;
  // A message to a shared/team mailbox is answered from that mailbox, even when
  // the user's personal address is in To or Cc (#2525), as in pickAutoFrom.
  const sharedIdentityId = sharedMailboxEmail ? findComposeIdentityId(identities, sharedMailboxEmail) : null;
  const sendingIdentityId = selfSentIdentityId
    ?? (sharedMailboxEmail && namesAddress(email, sharedMailboxEmail) ? sharedIdentityId : null)
    ?? findReplyIdentityId(identities, {
      to: email.to,
      cc: email.cc,
      bcc: email.bcc,
      deliveredTo: deliveryAddresses(email.headers),
    })
    ?? sharedIdentityId;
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
  sharedMailboxEmail?: string,
  groupEmails: string[] = [],
): { name?: string; email: string }[] {
  const ownIdentityEmails = identities.map((i) => i.email).filter(Boolean);
  const selfSent = selfSentAddresses(ownIdentityEmails, { sharedMailboxEmail, groupEmails });
  const replySource = { from: email.from, replyToAddresses: email.replyTo, to: email.to, cc: email.cc };
  return buildReplyRecipients(replySource, 'reply', ownIdentityEmails, selfSent).to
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
  /** Owner email of the shared/group mailbox holding `email`, when applicable (#2194). */
  sharedMailboxEmail?: string;
  /** Confirmed group identities among the user's own (#2514, #2699). */
  groupEmails?: string[];
}

/** The draft reply saveQuickReplyDraft saves. */
function quickReplyDraft(input: QuickReplyDraftInput) {
  const { email, identities, body, replyPrefix } = input;
  const { recipients, sendingIdentity } = quickReplyEnvelope(email, identities, input.pluginIdentityId, input.sharedMailboxEmail, input.groupEmails);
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
 * The JMAP account each of these drafts was saved in, by the client that saved
 * it. Ids repeat across accounts, so a draft that is not in here is neither
 * replaced nor deleted, nor is one whose id two of its accounts gave out. With
 * its blob id, for another window to know it by.
 */
const savedIn = new WeakMap<IJMAPClient, Map<string, { accountId?: string; blobId?: string }>>();
const inTwoAccounts = new WeakMap<IJMAPClient, Set<string>>();

function noteSaved(client: IJMAPClient, saved: Map<string, { accountId?: string; blobId?: string }>, id: string, place: { accountId?: string; blobId?: string }): void {
  const accountOf = (at?: { accountId?: string }) => at?.accountId ?? client.getAccountId();
  const twice = inTwoAccounts.get(client) ?? new Set<string>();
  if (twice.has(id)) return;
  if (saved.has(id) && accountOf(saved.get(id)) !== accountOf(place)) {
    saved.delete(id);
    inTwoAccounts.set(client, twice.add(id));
  } else {
    saved.set(id, place);
  }
}

/**
 * Saves the text of a quick reply as a draft reply: before an automatic
 * sign-out (lib/compose-flush-registry.ts), when its message is left, or when
 * its send failed after the reader moved on (lib/outgoing/unsent-quick-reply.ts).
 * Plain text, threaded like the reply would be (In-Reply-To, References), to
 * the recipients and from the identity the reply would have had; the signature
 * is added when it is sent. It takes the place of `draftId`, saved here before.
 * Resolves to the draft's id.
 */
export async function saveQuickReplyDraft({ client, draftId, ...input }: QuickReplyDraftInput & { client: IJMAPClient; draftId?: string }): Promise<string> {
  const draft = quickReplyDraft(input);
  const saved = savedIn.get(client) ?? new Map<string, { accountId?: string; blobId?: string }>();
  savedIn.set(client, saved);
  const replaces = draftId && saved.has(draftId) ? draftId : undefined;
  const accountId = client.resolveSendAccountId ? await client.resolveSendAccountId(draft.fromEmail) : undefined;
  const id = await client.createDraft(
    draft.to,
    draft.subject,
    draft.body,
    undefined,
    undefined,
    draft.identityId,
    draft.fromEmail,
    replaces,
    undefined,
    draft.fromName,
    undefined,
    draft.inReplyTo,
    draft.references,
    ...(accountId || replaces ? [{ accountId, ...(replaces ? { previousDraftAccountId: saved.get(replaces)?.accountId, previousDraftBlobId: saved.get(replaces)?.blobId } : {}) }] : []),
  );
  if (replaces) saved.delete(replaces);
  noteSaved(client, saved, id, { accountId, blobId: await client.draftBlobIdOf?.(id, accountId) });
  return id;
}

/** The JMAP account saveQuickReplyDraft saved this draft in (undefined: the login's own), and its blob id. Null when it isn't known. */
export function quickReplyDraftPlace(client: IJMAPClient | null | undefined, draftId: string): { accountId?: string; blobId?: string } | null {
  return (client && savedIn.get(client)?.get(draftId)) ?? null;
}

/** Deletes a draft saveQuickReplyDraft made, once its reply is out. Best effort: it stays when that fails. */
export async function removeQuickReplyDraft(client: IJMAPClient, draftId: string): Promise<void> {
  const saved = savedIn.get(client);
  if (!saved?.has(draftId)) return;
  const { accountId, blobId } = saved.get(draftId)!;
  try {
    if (await client.removeDraftVersion(draftId, accountId, blobId)) noteDraftsDeleted({ ids: [draftId], accountId });
    saved.delete(draftId);
  } catch (error) {
    console.error('Failed to delete the draft of a sent quick reply:', error);
  }
}

/**
 * The same draft for the main window to save through `login`, whose client here
 * is `client`, as a message window closes (watchMainWindow).
 */
export function rescuedQuickReply({ login, client, draftId, ...input }: QuickReplyDraftInput & { login: string; client?: IJMAPClient; draftId?: string }): RescuedDraft {
  const draft = quickReplyDraft(input);
  const saved = client && savedIn.get(client);
  const replaces = draftId && saved?.has(draftId) ? draftId : undefined;
  const previous = replaces ? saved?.get(replaces) : undefined;
  return {
    ...draft,
    quickReply: true,
    localAccountId: login,
    cc: [],
    bcc: [],
    attachments: [],
    ...(replaces ? { draftId: replaces, options: { previousDraftAccountId: previous?.accountId, previousDraftBlobId: previous?.blobId } } : {}),
    state: {
      to: draft.to.join(', '), cc: '', bcc: '', subject: draft.subject, body: draft.body, showCc: false, showBcc: false,
      selectedIdentityId: draft.identityId ?? null, subAddressTag: '', mode: 'compose', draftId: replaces ?? null, plainTextMode: true,
      ...(replaces ? { draftAccountId: previous?.accountId, draftBlobId: previous?.blobId, draftLocalAccountId: login } : {}),
      composerLogin: login, inReplyTo: draft.inReplyTo, references: draft.references, unsaved: true,
    },
  };
}

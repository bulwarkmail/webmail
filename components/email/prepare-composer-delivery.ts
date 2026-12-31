import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Identity } from '@/lib/jmap/types';
import type { MessagePriority } from '@/lib/message-priority';
import type { ReplyThreadingHeaders } from '@/lib/email-threading';
import type { OutgoingEmail } from '@/lib/plugin-types';
import { emailHooks } from '@/lib/plugin-hooks';
import { KEYWORD_PREFIX } from '@/lib/thread-utils';
import { hasMarkedSignatureImage, linkedForSigning } from '@/lib/signature-inline-images';
import { inlineSignatureImages } from '@/lib/data-images';
import { debug } from '@/lib/debug';
import { toast } from '@/stores/toast-store';
import { finalizeOutgoing, type OutgoingContext, type OutgoingBodies } from '@/lib/outgoing/send-pipeline';
import { classifyOutgoing, labelsPolicyFor, resolveLabel, type OriginalMessage } from '@/lib/outgoing/classification';
import { beginLabelTakeover, endLabelTakeover, encryptedSubmissionCompleted, rejectedEncryption } from '@/lib/outgoing/classification-raw';
import { endComposeTakeover, newTakeoverImageId, openComposeTakeover } from '@/lib/outgoing/compose-takeover';
import { cleanOutgoingKeywords } from '@/lib/outgoing/outgoing-keywords';
import { addedText, messageChanged, runPluginSendCheck, runPluginSendCheckWithSubject, sendGuardMessageKey, sendHeldNow, type PluginSendCheckOutcome } from '@/lib/outgoing/plugin-send-check';
import { externalRecipientsFor, inspectAttachments } from '@/lib/outgoing/send-check-payload';
import { checkProtection } from '@/lib/outgoing/data-protection';
import { rememberConfirms, type ConfirmMemory } from '@/lib/plugin-sandbox/confirm-memory';
import type { ComposerAttachment } from './composer-attachments';
import { outgoingParts, type buildComposerBody } from './build-composer-message';

type Recipients = Pick<OutgoingEmail, 'to' | 'cc' | 'bcc'>;

interface Delivery {
  context: OutgoingContext;
  recipients: Recipients;
  subject: string;
  finalized: OutgoingBodies;
  authoredText: () => string;
  client: IJMAPClient | null | undefined;
  /** The files checked, read again at each use: a draft save can re-point their blob ids. */
  attachments: () => ComposerAttachment[];
  inlineAttachments: ReturnType<typeof buildComposerBody>['inlineAttachments'];
  identity: Identity | null | undefined;
  sender: { fromEmail?: string; fromName?: string };
  threading: ReplyThreadingHeaders | null;
  composerId: () => string | null | undefined;
  tags: string[];
  accountId: string | null | undefined;
  labelChoice: () => string | null | undefined;
  labelOriginal: OriginalMessage | null;
  requestReadReceipt: boolean;
  sendDsn: boolean;
  requireTls: boolean;
  priority: MessagePriority;
  sendDelayTime: () => string | undefined;
  confirmProtection: (message: string) => Promise<boolean>;
  /** Whether the message is still the one checked: false after an edit, or after a save replaced the draft. */
  unchanged: () => Promise<boolean>;
  /**
   * True while a plugin that may send the message itself (S/MIME, PGP) has
   * it, false once it is done: it sends what it was handed, so the composer
   * takes no edits meanwhile.
   */
  onTakeover?: (running: boolean) => void;
  t: (key: 'send_guard_failed' | 'send_plugin_failed') => string;
  tSendGuards: (key: 'not_running' | 'stopped_working') => string;
  tClassification: (key: 'encryption_required') => string;
}

function composerId(input: Delivery) {
  const id = input.composerId();
  return id ? { composerId: id } : {};
}

function pluginMessage(input: Delivery) {
  return {
    subject: input.subject,
    htmlBody: input.finalized.html || '',
    textBody: input.finalized.text,
    identityId: input.identity?.id || '',
    fromEmail: input.sender.fromEmail,
    inReplyTo: input.threading?.inReplyTo?.[0],
  };
}

function reportGuard(outcome: PluginSendCheckOutcome, { t, tSendGuards }: Delivery) {
  // A guard that crashed or never answered showed nothing itself (#592).
  if (outcome === 'failed') toast.error(t('send_guard_failed'));
  const key = sendGuardMessageKey(outcome);
  if (key) toast.error(tSendGuards(key));
}

function lastStage(context: OutgoingContext, html: string | undefined, text: string) {
  return finalizeOutgoing({ html: html || undefined, text }, context, 'last');
}

// Read attachment bytes lazily, only while a plugin listens.
async function buildCheck(input: Delivery, recipients: Recipients): Promise<OutgoingEmail> {
  const { client: sendClient, inlineAttachments, context, authoredText } = input;
  const sentAttachments = input.attachments();
  const mode = context.mode;
  const readBlob = (blobId: string, name: string, type: string, bytes: number, accountId?: string) => (sendClient
    ? sendClient.fetchBlobArrayBuffer(blobId, name, type, accountId, bytes)
    : Promise.reject(new Error('No client')));
  return {
    ...copyRecipients(recipients),
    ...pluginMessage(input),
    attachments: await inspectAttachments([
        ...sentAttachments.map(a => ({
          name: a.name, type: a.type, size: a.size, blobId: a.blobId, file: a.file,
          load: (bytes: number) => readBlob(a.blobId!, a.name, a.type, bytes, a.sourceJmapAccountId),
        })),
        ...inlineAttachments.map(a => ({
          name: a.name, type: a.type, size: a.size, blobId: a.blobId, inline: true,
          load: (bytes: number) => readBlob(a.blobId, a.name, a.type, bytes),
        })),
      ]),
    surface: 'composer',
    mode,
    authoredText: authoredText(),
    externalRecipients: await externalRecipientsFor({ ...context, ...recipients }),
    ...composerId(input),
  };
}

function copyRecipients({ to, cc, bcc }: Recipients) {
  return { to: [...to], cc: [...cc], bcc: [...bcc] };
}

// Crypto plugins build and submit their own MIME. Never fall back to a
// plaintext submission when the plugin aborts or fails (#1207).
async function tryTakeover(
  input: Delivery,
  labelPolicy: ReturnType<typeof labelsPolicyFor>,
  sendLabel: ReturnType<typeof resolveLabel>,
  takeoverLabelled: ReturnType<typeof classifyOutgoing>,
  sealed: OutgoingBodies,
  effectiveDelayedUntil: string | undefined,
) {
  const {
    identity: currentIdentity, sender: { fromEmail, fromName }, requestReadReceipt, sendDsn,
    requireTls, priority, threading: threadingHeaders, inlineAttachments, t, tClassification,
  } = input;
  const sentAttachments = input.attachments();

  // The client's sendEmail makes parts of signature images; a plugin that
  // submits the message does without it. It may also leave the send to the
  // host, so nothing is uploaded: it reads them from memory.
  const images = new Map<string, Blob>();
  const forSigning = sealed.html && emailHooks.onComposeSend.size ? linkedForSigning(sealed.html) : sealed.html;
  const handed = forSigning && emailHooks.onComposeSend.size
    ? await inlineSignatureImages(forSigning, async (file) => {
      const blobId = newTakeoverImageId();
      images.set(blobId, file);
      return { blobId };
    })
    : { html: sealed.html, parts: [] };

  const labelToken = beginLabelTakeover(labelPolicy, sendLabel, currentIdentity?.id ?? '');
  const composeSendRequest = {
    labelToken: labelToken ?? undefined,
    ...copyRecipients(input.recipients),
    subject: takeoverLabelled.subject,
    htmlBody: handed.html || '',
    textBody: sealed.text,
    identityId: currentIdentity?.id || '',
    fromEmail,
    fromName,
    inReplyTo: threadingHeaders?.inReplyTo?.[0],
    references: threadingHeaders?.references,
    delayedUntil: effectiveDelayedUntil,
    // Which composer's message this is (a plugin's per-draft Sign or Encrypt).
    ...composerId(input),
    attachments: [
      ...sentAttachments
        .map(a => ({ name: a.name, type: a.type || 'application/octet-stream', size: a.size, blobId: a.blobId, cid: a.cid })),
      ...[...inlineAttachments, ...handed.parts].map(a => ({ name: a.name, type: a.type, size: a.size, blobId: a.blobId, cid: a.cid })),
    ],
  };
  let pluginOutcome: Awaited<ReturnType<typeof emailHooks.onComposeSend.takeOver>>;
  const locks = emailHooks.onComposeSend.size !== 0;
  if (locks) input.onTakeover?.(true);
  // What this send would write into the header or ask of the server
  // itself; the plugin builds the MIME and isn't told
  // (lib/outgoing/takeover-headers.ts).
  const composeTakeover = await openComposeTakeover(currentIdentity?.id ?? '', {
    replyTo: currentIdentity?.replyTo,
    readReceiptTo: requestReadReceipt ? fromEmail || currentIdentity?.email : undefined,
    priority: priority !== 'normal' ? priority : undefined,
    requestDsn: sendDsn || undefined,
    requireTls: requireTls || undefined,
  }, images);
  let encryptedSubmission = false;
  let rejected = false;
  try {
    // Opening waits for another send from this address: closed or edited by now, nothing goes.
    if (!await input.unchanged()) return 'changed' as const;
    // A crypto plugin turned off since the check has no handler left to stop this.
    const held = sendHeldNow();
    if (held !== 'allowed') return void reportGuard(held, input);
    pluginOutcome = await emailHooks.onComposeSend.takeOver(composeSendRequest);
    if (sendLabel?.requireEncryption) {
      encryptedSubmission = encryptedSubmissionCompleted(labelToken);
      rejected = rejectedEncryption(labelToken);
    }
  } finally {
    endLabelTakeover(labelToken);
    endComposeTakeover(composeTakeover);
    if (locks) input.onTakeover?.(false);
  }
  if (sendLabel?.requireEncryption) {
    if (!encryptedSubmission && (rejected || !['failed', 'aborted'].includes(pluginOutcome))) {
      toast.error(tClassification('encryption_required'));
      return;
    }
    // An accepted submission must not be sent a second time.
    if (encryptedSubmission) pluginOutcome = 'handled';
  }
  if (pluginOutcome === 'aborted') {
    // The plugin shows its own error, or the user cancelled its prompt.
    debug.log('email', 'Send aborted by an onComposeSend plugin handler');
    return;
  }
  if (pluginOutcome === 'failed') {
    // Turned off by this failure: the question what to do about it says more.
    const held = sendHeldNow();
    if (held !== 'allowed') return void reportGuard(held, input);
    toast.error(t('send_plugin_failed'));
    return;
  }
  if (pluginOutcome !== 'handled') return 'default' as const;
  return { handled: true as const, delayedUntil: effectiveDelayedUntil,
    offlineSignedImages: !!sealed.html && forSigning !== sealed.html && hasMarkedSignatureImage(sealed.html) };
}

/** Run the checks and finalisers in send order. A stopped send leaves the
 * editor open. Only a plugin that submitted the message bypasses the host.
 * 'changed': the user edited the message while a check waited, and nothing
 * was submitted. */
export async function prepareComposerDelivery(input: Delivery) {
  const memory = rememberConfirms();
  try {
    return await checkAndPrepare(input, memory);
  } finally {
    memory.end();
  }
}

async function checkAndPrepare(input: Delivery, memory: ConfirmMemory) {
  const {
    context, recipients: recipientsAtCheck, identity: currentIdentity,
    accountId: composingAccountId, labelOriginal, inlineAttachments,
  } = input;
  const { outcome: sendCheck, subject: checkedSubject } = await runPluginSendCheckWithSubject(() => buildCheck(input, recipientsAtCheck));
  if (sendCheck !== 'allowed') {
    debug.log('email', `Send stopped by an onBeforeEmailSend plugin handler (${sendCheck})`);
    reportGuard(sendCheck, input);
    return;
  }
  // A check may replace the subject for this send only (#2107): the checks,
  // the label, a crypto plugin and the delivery below take it.
  const subject = checkedSubject ?? input.subject;
  input = { ...input, subject };
  const sealed = lastStage(context, input.finalized.html, input.finalized.text);
  // The label as it stands now, from the policy of the sending account.
  const labelPolicy = labelsPolicyFor({ email: currentIdentity?.email, accountId: composingAccountId });
  const sendLabel = resolveLabel(labelPolicy, input.labelChoice(), labelOriginal);
  // A crypto plugin builds the MIME itself: it gets the labelled
  // subject, and its raw send gets the label's headers, matched by the
  // token it can pass back (lib/outgoing/classification-raw.ts).
  const takeoverLabelled = classifyOutgoing(labelPolicy, sendLabel, { subject });
  const acknowledged = new Set<string>();
  const checkLocalPolicy = (addresses: typeof recipientsAtCheck, title: string, text: string) => checkProtection({
    accountId: composingAccountId, senderEmail: currentIdentity?.email, label: sendLabel?.id,
    recipients: [...addresses.to, ...addresses.cc, ...addresses.bcc],
    subject: title, text, files: [...input.attachments(), ...inlineAttachments],
  }, {
    block: message => toast.error(message),
    inform: message => toast.info(message),
    confirm: input.confirmProtection,
  }, acknowledged);
  if (!await checkLocalPolicy(recipientsAtCheck, subject, sealed.text)) return;
  // A crypto plugin submits the message itself: only the one checked.
  if (!await input.unchanged()) return 'changed' as const;

  // Only after the last confirmation does the Undo window start.
  const delayedUntil = input.sendDelayTime();
  const outcome = await tryTakeover(input, labelPolicy, sendLabel, takeoverLabelled, sealed, delayedUntil);
  if (!outcome || outcome === 'changed') return outcome;
  if (outcome !== 'default') return outcome;

  const uploadedAttachments = outgoingParts(input.attachments(), inlineAttachments);
  const tags = input.tags.map(id => KEYWORD_PREFIX + id);
  const transformInput: OutgoingEmail = {
    ...copyRecipients(recipientsAtCheck),
    ...pluginMessage(input),
    attachments: uploadedAttachments.map(({ name, type, size }) => ({ name, type, size })),
    ...composerId(input),
    keywords: [...tags],
  };
  const outgoing = await emailHooks.onTransformOutgoingEmail.transform(transformInput);
  const outgoingKeywords = cleanOutgoingKeywords([...tags, ...(outgoing.keywords ?? [])]);
  // What the checks allowed is what goes out. A plugin that changed the
  // message after them (an automatic Bcc, a footer, another subject) has it
  // checked once more as it is now, whoever it goes to by then.
  const changed = messageChanged(transformInput, outgoing);
  const added = changed ? addedText(transformInput, outgoing) : '';
  if (changed) {
    memory.replay();
    const now: Delivery = {
      ...input,
      subject: outgoing.subject,
      finalized: { html: outgoing.htmlBody || undefined, text: outgoing.textBody ?? '' },
      // The checks read this rather than the bodies, which quote others.
      authoredText: () => [input.authoredText(), added].filter(Boolean).join('\n'),
    };
    const recheck = await runPluginSendCheck(async () => ({
      ...await buildCheck(now, { to: outgoing.to ?? [], cc: outgoing.cc ?? [], bcc: outgoing.bcc ?? [] }),
      ...(outgoing.headers ? { headers: { ...outgoing.headers } } : {}),
    }));
    if (recheck !== 'allowed') {
      debug.log('email', `Send stopped on the second check after a plugin changed the message (${recheck})`);
      reportGuard(recheck, input);
      return;
    }
  }
  // Below whatever the plugins added (a footer), the `last` finalisers.
  const sealedOutgoing = lastStage(context, outgoing.htmlBody, outgoing.textBody);
  if (changed || sealedOutgoing.text !== sealed.text) {
    if (!await checkLocalPolicy(outgoing, outgoing.subject, [sealedOutgoing.text, added].filter(Boolean).join('\n'))) return;
  }
  // The label after the plugins had their say, so none can drop it.
  const labelled = classifyOutgoing(labelPolicy, sendLabel, { subject: outgoing.subject, headers: outgoing.headers });

  return { handled: false as const, outgoing, outgoingKeywords, uploadedAttachments, sealedOutgoing, labelled };
}

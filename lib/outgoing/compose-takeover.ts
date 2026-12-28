/**
 * Whether a plugin's raw send (api.jmap.sendRaw / submitRaw) completes a
 * send the composer handed it (onComposeSend: S/MIME, PGP). Such a send ran
 * every step at Send, with the user present, so offline mode may keep the
 * finished message in its outbox (#523). A plugin's own sends (a forward, a
 * report) aren't covered and need the server.
 *
 * A raw send counts only when it comes from the plugin whose onComposeSend
 * handler runs right now (lib/plugin-hook-bus.ts pluginRunsTakeOver) and is
 * for the identity of a takeover the composer opened.
 *
 * The takeover also carries what the composer set in the message's header
 * for a send of its own: the plugin builds the MIME itself and is not told,
 * so the host adds it to what the plugin hands back
 * (lib/outgoing/takeover-headers.ts).
 *
 * And it holds the signature images of the message, in memory and only while
 * it is open: the plugin reads them with jmap.fetchBlob if it builds the
 * message, and nothing was uploaded if it leaves the send to the host.
 */

import { SendUnconfirmedError } from '@/lib/jmap/email-submission';
import { generateUUID } from '@/lib/uuid';
import { stripCrossAccountIdentityPrefix } from '@/hooks/use-pro-multi-account-identities';
import { hasGivenUpTakeOver, pluginRunsTakeOver } from '@/lib/plugin-hook-bus';
import type { MessagePriority } from '@/lib/message-priority';

/**
 * What the composer's own send writes into the header or asks of the mail
 * server, and a takeover's send gets too.
 */
export interface TakeoverSendOptions {
  /** The sending identity's Reply-To addresses. */
  replyTo?: ReadonlyArray<{ name?: string | null; email: string }> | null;
  /** The address a read receipt goes to, when one is asked for. */
  readReceiptTo?: string;
  /** High or low; normal writes nothing. */
  priority?: MessagePriority;
  /** Ask the next hops for delivery status notifications (RFC 3461). */
  requestDsn?: boolean;
  /** Refuse relaying over an unencrypted hop (RFC 8689). */
  requireTls?: boolean;
}

interface Takeover {
  uncertain?: SendUnconfirmedError;
  /** Raw sends still waiting for the server; whether each keeps a copy. */
  running: boolean[];
  identityId: string;
  options: TakeoverSendOptions;
  images: ReadonlyMap<string, Blob>;
  /** Settles when the takeover ends. */
  ended: Promise<void>;
  end: () => void;
}

// A colon can't be in a JMAP id (RFC 8620 §1.2), so no server blob has one.
const IMAGE_ID_PREFIX = 'takeover-image:';

/** The stand-in blob id of an image a takeover holds. */
export const newTakeoverImageId = (): string => IMAGE_ID_PREFIX + generateUUID();

/** Whether `blobId` is such a stand-in, still held or not: the server never knows it. */
export function isTakeoverImageId(blobId: unknown): blobId is string {
  return typeof blobId === 'string' && blobId.startsWith(IMAGE_ID_PREFIX);
}

const open = new Map<string, Takeover>();

const rawId = (identityId: string) => stripCrossAccountIdentityPrefix(identityId).rawId;

/**
 * Called by the composer right before it hands the send to the plugins; pass
 * the token to endComposeTakeover. Two open takeovers of one identity can't
 * be told apart, so one with other options waits until the earlier is over.
 */
export async function openComposeTakeover(identityId: string, options: TakeoverSendOptions = {}, images?: ReadonlyMap<string, Blob>): Promise<string> {
  const id = rawId(identityId);
  const wanted = JSON.stringify(options);
  for (;;) {
    const other = [...open.values()].find((takeover) => takeover.identityId === id && JSON.stringify(takeover.options) !== wanted);
    if (!other) return beginComposeTakeover(identityId, options, images);
    await other.ended;
  }
}

/** Opens a takeover at once, whatever else is open. */
export function beginComposeTakeover(identityId: string, options: TakeoverSendOptions = {}, images: ReadonlyMap<string, Blob> = new Map()): string {
  const token = generateUUID();
  let end = () => {};
  const ended = new Promise<void>((resolve) => { end = resolve; });
  open.set(token, { identityId: rawId(identityId), options, images, running: [], ended, end });
  return token;
}

export function endComposeTakeover(token: string): void {
  const takeover = open.get(token);
  open.delete(token);
  takeover?.end();
  // A plugin's exception can't be trusted to identify this outcome. Stop
  // before either the success path or a fallback plaintext send. So does a
  // raw send the plugin stopped waiting for (its api call timed out): it
  // may still go out.
  if (takeover?.uncertain) throw takeover.uncertain;
  if (takeover?.running.length) throw new SendUnconfirmedError(takeover.running.every(Boolean));
}

/**
 * Runs a raw send from `pluginId` for `identityId`. The open takeovers it may
 * complete are taken before control goes to the network: a plugin cannot
 * tell concurrent takeovers for the same identity apart. Once one of them
 * has a send that may have gone out, no further raw send goes in it.
 */
export async function trackRawSend<T>(pluginId: string, identityId: string, keepsCopy: boolean, send: () => Promise<T>): Promise<T> {
  const id = rawId(identityId);
  const candidates = pluginRunsTakeOver(pluginId)
    ? [...open.values()].filter(item => item.identityId === id) : [];
  const earlier = candidates.find(takeover => takeover.uncertain);
  if (earlier) throw new SendUnconfirmedError(keepsCopy, earlier.uncertain);
  for (const takeover of candidates) takeover.running.push(keepsCopy);
  try {
    return await send();
  } catch (error) {
    if (!(error instanceof Error && error.name === 'SendUnconfirmedError')) throw error;
    const uncertain = new SendUnconfirmedError(keepsCopy, (error as SendUnconfirmedError).reason);
    for (const takeover of candidates) takeover.uncertain = uncertain;
    throw uncertain;
  } finally {
    for (const takeover of candidates) takeover.running.splice(takeover.running.indexOf(keepsCopy), 1);
  }
}

/** A raw send from `pluginId` for `identityId` completes an open composer send. */
export function completesComposeTakeover(pluginId: string, identityId: string): boolean {
  if (!pluginRunsTakeOver(pluginId)) return false;
  const id = rawId(identityId);
  return [...open.values()].some((takeover) => takeover.identityId === id);
}

/**
 * The header options of the composer send that a raw send from `pluginId`
 * for `identityId` completes; null when it completes none. The send carries
 * no token to tell two takeovers of one identity apart, so with several
 * open at once that don't agree it is refused: it would go out without what
 * its composer asked for (required TLS), or with what another one did.
 */
export function composeTakeoverOptions(pluginId: string, identityId: string): TakeoverSendOptions | null {
  if (!pluginRunsTakeOver(pluginId)) return null;
  const id = rawId(identityId);
  const matching = [...open.values()].filter((takeover) => takeover.identityId === id);
  if (matching.length === 0) return null;
  const first = JSON.stringify(matching[0].options);
  if (matching.some((takeover) => JSON.stringify(takeover.options) !== first)) {
    throw new Error('Not sent: another message from this address with different send options is being sent. Wait until it is done, then send this one again.');
  }
  return matching[0].options;
}

/**
 * Refuses a raw send of a plugin that ran out of time on a composer send for
 * this identity: the composer has said it wasn't sent, and it would go out
 * without that send's options (required TLS) or with those of another one.
 * The next try can't be told apart from it, so every one is refused until the
 * plugin is done with that send or its frame is gone.
 */
export function refuseGivenUpSend(pluginId: string, identityId: string): void {
  const id = rawId(identityId);
  const working = hasGivenUpTakeOver(pluginId, (request) => {
    const from = (request as { identityId?: unknown } | null | undefined)?.identityId;
    return typeof from === 'string' && rawId(from) === id;
  });
  if (working) {
    throw new Error('Not sent: this plugin has not finished an earlier message from this address, which the composer stopped waiting for. To send again, reload the page, or turn the plugin off and on in Settings.');
  }
}

/** An image of an open takeover, for a plugin whose handler runs right now for the message that has it. */
export function takeoverImage(pluginId: string, blobId: string): Blob | undefined {
  const hasImage = (request: unknown) => {
    const parts = (request as { attachments?: ReadonlyArray<{ blobId?: unknown }> } | null | undefined)?.attachments;
    return parts?.some((part) => part.blobId === blobId) === true;
  };
  if (!pluginRunsTakeOver(pluginId, hasImage)) return undefined;
  for (const { images } of open.values()) {
    const image = images.get(blobId);
    if (image) return image;
  }
  return undefined;
}

/** For tests. */
export function resetComposeTakeovers(): void {
  open.clear();
}

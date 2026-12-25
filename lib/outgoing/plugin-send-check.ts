/**
 * Plugins' say before a user's mail goes out (onBeforeEmailSend), the same
 * for every surface that sends it: the composer (inline, pop-out, Pro tab),
 * quick reply and a plugin's forward (api.email.forward). The bus fails
 * closed: a handler that throws or runs out of time stops the send.
 *
 * Not run for mail Bulwark sends on its own (calendar invitations and RSVP
 * replies, read receipts, List-Unsubscribe mails, phishing reports) nor for
 * a crypto plugin's raw send, which happens after the composer's check.
 */

import { emailHooks } from '@/lib/plugin-hooks';
import type { OutgoingEmail } from '@/lib/plugin-types';
import { awaitSendGuards, downSendGuards, getSendGuardSource, type DownSendGuard } from '@/lib/plugin-send-guards';
import { debug } from '@/lib/debug';
import { htmlToReadableText } from '@/lib/html-to-readable-text';

/**
 * allowed: send. vetoed: a plugin said no and told the user, or one turned
 * off after errors holds the send and the user was told. failed: a
 * handler threw or ran out of time. guard-loading / guard-failed: a send
 * check the admin requires is still starting, or failed to start or was
 * turned off after errors (lib/plugin-send-guards.ts). Nobody told the user
 * about the last three yet.
 */
export type PluginSendCheckOutcome = 'allowed' | 'vetoed' | 'failed' | 'guard-loading' | 'guard-failed';

/** What plugins that hold sends mean for this one; tells the user about those that are their choice. */
function heldBy(down: readonly DownSendGuard[]): PluginSendCheckOutcome {
  if (down.length === 0) return 'allowed';
  debug.warn('email', `Send held by plugins that aren't running: ${down.map((g) => `${g.id} (${g.state})`).join(', ')}`);
  const required = down.filter((g) => !g.usersChoice);
  if (required.length > 0) return required.some((g) => g.state === 'failed') ? 'guard-failed' : 'guard-loading';
  getSendGuardSource()?.tellHeld?.(down.map((g) => g.id));
  return 'vetoed';
}

/**
 * Whether a plugin holds the send at this moment, without waiting: for the
 * step after the check, as a plugin can be turned off for its errors between
 * the two.
 */
export function sendHeldNow(): PluginSendCheckOutcome {
  return heldBy(downSendGuards());
}

/**
 * Waits for the send checks the admin requires, then asks the plugins.
 * `build` makes the message they get; it runs only after that wait and only
 * while a plugin listens, so a check that was still starting at the click
 * gets the whole message (external recipients, attachment types), never the
 * cut-down one built for nobody.
 */
export async function runPluginSendCheck(build: () => OutgoingEmail | Promise<OutgoingEmail>): Promise<PluginSendCheckOutcome> {
  const held = heldBy(await awaitSendGuards());
  if (held !== 'allowed') return held;
  if (emailHooks.onBeforeEmailSend.size === 0) return 'allowed';
  // Together: several plugins' confirms are one dialog (plugin-hook-bus.ts).
  return emailHooks.onBeforeEmailSend.interceptOutcomeTogether(await build());
}

/**
 * As runPluginSendCheck, for a send whose subject a check may replace (the
 * composer): the message says so (canReplaceSubject), and a check that
 * returns `{ subject }` sends it with that subject, which the checks after
 * it get. `subject` is the subject to send, when a check ran.
 */
export async function runPluginSendCheckWithSubject(
  build: () => OutgoingEmail | Promise<OutgoingEmail>,
): Promise<{ outcome: PluginSendCheckOutcome; subject?: string }> {
  let email: OutgoingEmail | undefined;
  const outcome = await runPluginSendCheck(async () => (email = { ...await build(), canReplaceSubject: true }));
  return { outcome, subject: email?.subject };
}

/** The message key in the `send_guards` namespace for a held send, or null. */
export function sendGuardMessageKey(outcome: PluginSendCheckOutcome): 'not_running' | 'stopped_working' | null {
  if (outcome === 'guard-loading') return 'not_running';
  if (outcome === 'guard-failed') return 'stopped_working';
  return null;
}

/** Bare lowercase addresses of a recipient list ("Name <a@b>" or "a@b"). */
function addressSet(list: readonly string[]): string {
  return list
    .map((entry) => (/<([^>]+)>\s*$/.exec(entry)?.[1] ?? entry).trim().toLowerCase())
    .filter(Boolean)
    .sort()
    .join(',');
}

/** Whether a plugin's onTransformOutgoingEmail changed what the send checks look at. */
export function messageChanged(before: OutgoingEmail, after: OutgoingEmail): boolean {
  return recipientsChanged(before, after)
    || after.subject !== before.subject
    || (after.htmlBody ?? '') !== (before.htmlBody ?? '')
    || (after.textBody ?? '') !== (before.textBody ?? '')
    || JSON.stringify(after.headers ?? {}) !== JSON.stringify(before.headers ?? {});
}

const linesOf = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);

/** The lines a plugin put into a message, in either part, as plain text. */
export function addedText(before: Pick<OutgoingEmail, 'htmlBody' | 'textBody'>, after: Pick<OutgoingEmail, 'htmlBody' | 'textBody'>): string {
  const known = new Set([...linesOf(before.textBody ?? ''), ...linesOf(htmlToReadableText(before.htmlBody ?? ''))]);
  const added: string[] = [];
  for (const line of [...linesOf(after.textBody ?? ''), ...linesOf(htmlToReadableText(after.htmlBody ?? ''))]) {
    if (known.has(line)) continue;
    known.add(line);
    added.push(line);
  }
  return added.join('\n');
}

/** Whether a plugin's onTransformOutgoingEmail changed who the message goes to. */
export function recipientsChanged(
  before: Pick<OutgoingEmail, 'to' | 'cc' | 'bcc'>,
  after: Pick<OutgoingEmail, 'to' | 'cc' | 'bcc'>,
): boolean {
  return addressSet([...before.to, ...before.cc, ...before.bcc]) !== addressSet([...(after.to ?? []), ...(after.cc ?? []), ...(after.bcc ?? [])]);
}

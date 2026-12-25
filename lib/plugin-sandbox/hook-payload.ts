// What one plugin gets of a hook's arguments. The bus hands every handler
// the same value; a part that needs a permission beyond the hook's own is
// cut here, per plugin, before it crosses into the sandbox.

import type { InstalledPlugin, MessageListTab, OutgoingEmail } from '../plugin-types';
import { cleanOutgoingKeywords } from '../outgoing/outgoing-keywords';
import { pluginHasPermission } from './permissions';
import { originInHttpOrigins } from './http-origins';
import { cleanPluginSubject } from './host-api-composer';
import { tabCountsFor, tabsFor } from './tab-access';
import { tabIdFor, useMessageListTabsStore } from '@/stores/message-list-tabs-store';
import { isRecord } from '@/lib/is-record';

/** onBeforeEmailSend without the text of attachments, for a plugin that may not read files. */
function withoutTextExcerpts(email: OutgoingEmail): OutgoingEmail {
  if (!Array.isArray(email?.attachments) || !email.attachments.some((a) => a && 'textExcerpt' in a)) return email;
  return {
    ...email,
    attachments: email.attachments.map((attachment) => {
      const { textExcerpt: _omit, ...rest } = attachment;
      void _omit;
      return rest;
    }),
  };
}

/** Where a hook's context names inbox tabs. */
const TAB_ID_FIELDS: Record<string, string[] | undefined> = {
  onTabActivate: ['tabId', 'previousTabId'],
  onBeforeEmailCategorize: ['toTabId'],
  onEmailCategorize: ['toTabId'],
};

export function hookArgsFor(plugin: InstalledPlugin, hookName: string, args: unknown[]): unknown[] {
  if (hookName === 'onBeforeEmailSend' && !pluginHasPermission(plugin, 'email:blob-read') && args[0]) {
    args = [withoutTextExcerpts(args[0] as OutgoingEmail), ...args.slice(1)];
  }
  // The file's name and the others added with it are for plugins that may read them.
  if (hookName === 'onBeforeBlobUpload' && !pluginHasPermission(plugin, 'email:blob-read')) args = args.slice(0, 1);
  // Only a plugin that may change the draft's subject may replace it at send.
  if (hookName === 'onBeforeEmailSend' && !pluginHasPermission(plugin, 'compose:write') && isRecord(args[0]) && 'canReplaceSubject' in args[0]) {
    const { canReplaceSubject: _omit, ...email } = args[0];
    void _omit;
    args = [email, ...args.slice(1)];
  }
  if (hookName === 'onTabsChange' && Array.isArray(args[0])) {
    args = [tabsFor(plugin, args[0] as MessageListTab[]), ...args.slice(1)];
  }
  if (hookName === 'onTabCountsRefresh' && isRecord(args[0])) {
    args = [tabCountsFor(plugin, args[0] as Record<string, number>, useMessageListTabsStore.getState().tabs), ...args.slice(1)];
  }
  const tabIds = TAB_ID_FIELDS[hookName];
  if (tabIds && isRecord(args[0])) {
    const context = args[0];
    const ids = tabIds.map((field) => [field, typeof context[field] === 'string' ? tabIdFor(plugin.id, context[field]) : context[field]]);
    args = [{ ...context, ...Object.fromEntries(ids) }, ...args.slice(1)];
  }
  return args;
}

/**
 * A send check's `{ subject }`, cleaned as api.composer.setSubject cleans
 * one; one that isn't a valid subject stops the send. Where the send didn't
 * offer it, or the plugin lacks compose:write, it is left out and the
 * message goes with its own subject, as on a host without the offer.
 */
function subjectAnswerFor(plugin: InstalledPlugin, args: unknown[], result: unknown): unknown {
  if (!isRecord(result) || !('subject' in result)) return result;
  const offered = isRecord(args[0]) && args[0].canReplaceSubject === true;
  if (!offered || !pluginHasPermission(plugin, 'compose:write')) {
    console.warn(`[plugin:${plugin.id}] onBeforeEmailSend: this send does not take a subject (see canReplaceSubject); left as it was`);
    return undefined;
  }
  return { subject: cleanPluginSubject('onBeforeEmailSend', result.subject) };
}

/**
 * An avatar address becomes the src of an <img> in the host page, which may
 * load from any https host. So a plugin's answer is kept only when it is a
 * picture the plugin made (a data: image or a blob:), or an address on a
 * host the plugin declared in httpOrigins while it holds http:fetch: the
 * consent dialog shows those hosts as what that permission reaches, and
 * only then. Anything else counts as no answer. Where the browser goes
 * after that host (a redirect) is the host's choice. What is handed on is
 * the address as it was tested, without white space around it.
 */
function avatarAnswerFor(plugin: InstalledPlugin, result: unknown): unknown {
  if (result === undefined || result === null || result === false) return result;
  if (typeof result !== 'string') return undefined;
  const value = result.trim();
  if (/^data:image\/[a-z0-9.+-]+[;,]/i.test(value) || /^blob:/i.test(value)) return value;
  if (!pluginHasPermission(plugin, 'http:fetch')) return undefined;
  let url: URL;
  try { url = new URL(value); } catch { return undefined; }
  return originInHttpOrigins(url, plugin.httpOrigins ?? []) ? value : undefined;
}

/**
 * What the bus takes of one plugin's answer. onTransformOutgoingEmail hands
 * back the whole message, so what a plugin may not change is put back here:
 * the composer's id and the sending identity always (the checks, the label
 * and the disclaimer were that identity's), and the keywords for a plugin without
 * email:write (keywords on the Sent copy are a write to the user's mail).
 * Keywords it may set are checked here, so the author hears about a bad one.
 * onAvatarResolve answers are held to the plugin's own hosts (above).
 */
export function hookResultFor(plugin: InstalledPlugin, hookName: string, args: unknown[], result: unknown): unknown {
  if (hookName === 'onAvatarResolve') return avatarAnswerFor(plugin, result);
  if (hookName === 'onBeforeEmailSend') return subjectAnswerFor(plugin, args, result);
  if (hookName !== 'onTransformOutgoingEmail' || !isRecord(result) || !isRecord(args[0])) return result;
  const before = args[0] as unknown as OutgoingEmail;
  const next: Record<string, unknown> = { ...result };
  if (before.composerId === undefined) delete next.composerId;
  else next.composerId = before.composerId;
  next.identityId = before.identityId;
  if (!pluginHasPermission(plugin, 'email:write')) {
    if (before.keywords === undefined) delete next.keywords;
    else next.keywords = [...before.keywords];
    if (result.keywords !== undefined && JSON.stringify(result.keywords) !== JSON.stringify(before.keywords)) {
      console.warn(`[plugin:${plugin.id}] onTransformOutgoingEmail: keywords need the email:write permission; left as they were`);
    }
  } else if (result.keywords !== undefined) {
    next.keywords = cleanOutgoingKeywords(result.keywords, (problem) => console.warn(`[plugin:${plugin.id}] onTransformOutgoingEmail: ${problem}`));
  }
  return next;
}

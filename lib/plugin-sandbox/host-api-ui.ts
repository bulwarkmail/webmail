// What a plugin shows and opens in the app: toasts and notices, dialogs,
// buttons and entries the host draws for it, its pages and panels, links,
// printouts, files to preview or download, and the views it may move the
// tab to.

import type { InstalledPlugin } from '../plugin-types';
import type { ApiCallContext, ApiMethods } from './api-method';
import { downloadAllowed, saveBlobAs } from '../download-guard';
import '../device-policy';
import { getPathPrefix } from '../browser-navigation';
import { isPluginSignIn } from '../plugin-oauth';
import { openPluginSignInInApp } from '../desktop/browser-sign-in';
import { linkCheckActive, normaliseLinkHref, resolveExternalLink } from '../plugin-hook-result';
import { openCheckedLink } from '../sidebar-app-links';
import { mayOfferSlot, pluginHasPermission } from './permissions';
import { checkActions, checkActionState, isActionSurface, isComposerActionSurface, setActionState as setComposerActionState, setPluginActions } from './actions';
import { composerHandle } from './composer-registry';
import { checkDayLabels, setDayLabels } from './day-labels';
import { registerPrintTheme, unregisterPrintTheme } from './print-themes';
import { refreshRowBadges } from './row-badges';
import { checkListFilters, setPluginListFilters } from './list-filters';
import { checkPages, setPluginPageBadge, setPluginPages } from './pages';
import { rememberPages } from './remembered-pages';
import { dismissPluginToast, showPluginProgressToast, showPluginToast } from './host-api-toasts';
import { awaitChoice, awaitDialog, awaitPrompt, awaitCustomDialog, type DialogChoice, type DialogRequest, type PromptField, type PromptVerdict } from './host-dialog';
import { frameAnchor, rectAnchor, triggerAnchor, type AnchorRect } from './dialog-anchor';
import { setSectionTitle } from './section-titles';
import { setSidePanel } from './side-panels';
import { closeNotice, showNotice } from './notices';
import { requestPanel } from './panel-requests';
import { actedRecentlyOrSoon, opensFullScreen, UserActionRequiredError } from './user-actions';
import { requestPageClose, requestPageNavigation } from './page-navigation';
import { requestCalendarView } from './calendar-navigation';
import { requestOpenEmail } from './open-email';
import { requestOpenEvent } from './open-event';
import { isApprovedSignInOrigin } from './connect-dialog';
import { doCopyText } from './copy-text';
import { doUiPrint } from './host-api-print';
import { doUiOpenFile } from './host-api-file-viewer';
import { doNotificationsShow } from './host-api-notify';
import { displayName } from './plugin-display';
import { withTimeout } from '@/lib/timeout';

// ─── Files the plugin made (not the user's files or attachments) ─────

// File types a plugin may not hand the user: what runs, installs, mounts or
// changes the system when opened (programs, scripts, installers, shortcuts,
// disk images, registry files, Office files with macros), and documents a
// browser opens as an active page.
export const BLOCKED_DOWNLOAD_EXTENSIONS: ReadonlySet<string> = new Set([
  // Windows programs, installers and system files
  'exe', 'msi', 'msp', 'mst', 'msu', 'cab', 'com', 'scr', 'pif', 'cpl', 'msc', 'dll', 'sys', 'drv', 'ocx', 'gadget', 'inf', 'reg',
  'msix', 'msixbundle', 'appx', 'appxbundle', 'appinstaller', 'application', 'appref-ms', 'xbap', 'diagcab', 'diagpkg', 'chm', 'hlp',
  'vsto', 'vsix', 'wsb', 'rdp', 'theme', 'themepack', 'deskthemepack', 'grp', 'cnt', 'jse',
  // Scripts
  'bat', 'cmd', 'ps1', 'ps1xml', 'ps2', 'ps2xml', 'psc1', 'psc2', 'psd1', 'psm1', 'msh', 'msh1', 'msh2', 'mshxml', 'msh1xml', 'msh2xml',
  'vb', 'vbs', 'vbe', 'js', 'mjs',
  'wsf', 'wsc', 'wsh', 'ws', 'hta', 'sct', 'jar', 'jnlp', 'sh', 'bash', 'zsh', 'csh', 'ksh', 'command', 'tool', 'py', 'pyw', 'pl', 'rb',
  // Shortcuts and shell locations
  'lnk', 'url', 'scf', 'shb', 'shs', 'website', 'library-ms', 'searchconnector-ms', 'settingcontent-ms', 'desktop', 'webloc', 'inetloc', 'fileloc',
  // Disk images and virtual disks, mounted on open
  'iso', 'img', 'vhd', 'vhdx', 'udf', 'dmg', 'sparseimage', 'sparsebundle',
  // Other systems' installers and packages
  'app', 'pkg', 'mpkg', 'mobileconfig', 'terminal', 'workflow', 'scpt', 'deb', 'rpm', 'apk', 'appimage', 'run', 'xpi', 'crx',
  // Office files with macros or code, Office add-ins, web queries, OneNote packages and databases
  'docm', 'dotm', 'xlsm', 'xltm', 'xlam', 'xll', 'xlsb', 'xlm', 'slk', 'iqy', 'pptm', 'potm', 'ppam', 'ppsm', 'sldm',
  'one', 'onepkg', 'mdb', 'mde', 'accdb', 'accde', 'accdr', 'accdt', 'ade', 'adp', 'mda', 'mdw', 'mdt',
  // Active pages
  'html', 'htm', 'xhtml', 'shtml', 'svg', 'svgz', 'mhtml', 'mht', 'xml', 'xsl',
]);
const BLOCKED_DOWNLOAD_TYPES = /^(text\/html|application\/xhtml|image\/svg|application\/(x-)?javascript|text\/javascript|application\/x-msdownload|application\/xml|text\/xml)/i;

const MAX_DOWNLOAD_NAME = 120;
// Windows leaves these off the end of a saved name, so what stands before
// them is the real extension.
const TRAILING_DOTS = /[.\s]+$/;

/** A file name that can't carry a path, control characters or a hidden extension. */
export function safeDownloadName(name: unknown): string {
  const raw = typeof name === 'string' ? name : '';
  const cleaned = raw
    // eslint-disable-next-line no-control-regex -- removing control characters is the point
    .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/^[.\s]+/, '')
    .replace(TRAILING_DOTS, '');
  if (cleaned.length <= MAX_DOWNLOAD_NAME) return cleaned || 'download';
  const extension = /\.[^.\s]{1,16}$/.exec(cleaned)?.[0] ?? '';
  // Again after the cut, which can end on a dot.
  return cleaned.slice(0, MAX_DOWNLOAD_NAME - extension.length).replace(TRAILING_DOTS, '') + extension;
}

async function downloadFile(args: { content: string | ArrayBuffer | Uint8Array; filename: string; contentType?: string }): Promise<void> {
  const { content } = args;
  const filename = safeDownloadName(args.filename);
  const contentType = typeof args.contentType === 'string' && args.contentType ? args.contentType : 'application/octet-stream';
  const ext = filename.includes('.') ? filename.slice(filename.lastIndexOf('.') + 1).toLowerCase() : '';
  if (BLOCKED_DOWNLOAD_EXTENSIONS.has(ext) || BLOCKED_DOWNLOAD_TYPES.test(contentType)) {
    throw new Error(`ui.downloadFile: ${ext ? `.${ext} files` : contentType} can't be downloaded from a plugin`);
  }
  if (typeof content !== 'string' && !(content instanceof ArrayBuffer) && !(content instanceof Uint8Array)) {
    throw new Error('ui.downloadFile: content must be a string or bytes');
  }
  // A plugin that can read attachments or raw mail could hand them out
  // here: refused while any signed-in account's device policy turns
  // downloads or export off (Organisation > Devices).
  if (!downloadAllowed('attachment') || !downloadAllowed('export')) {
    throw new Error('ui.downloadFile: downloads are turned off by the organisation');
  }
  // Revoking at once can cancel the download in some browsers (saveBlobAs waits a minute).
  saveBlobAs(new Blob([content as BlobPart], { type: contentType }), filename, { kind: 'attachment' });
}

// ─── Dialogs ──────────────────────────────────────────────────

// The dialogs take text only where they expect text (anything else gets the
// default); host-dialog.ts cuts the lengths, the number of prompt fields and
// the width before the dialog is queued.

/**
 * The parts a confirm or alert may have besides its text: a list, a second
 * paragraph, a checkbox and a link. Anything of the wrong shape is left out.
 */
function structuredParts(plugin: InstalledPlugin, opts: Record<string, unknown>, method: string): Pick<DialogRequest, 'items' | 'detail' | 'checkbox' | 'link'> {
  const out: Pick<DialogRequest, 'items' | 'detail' | 'checkbox' | 'link'> = {};
  if (Array.isArray(opts.items)) {
    const items = opts.items.filter((item): item is string => typeof item === 'string' && item.length > 0);
    if (items.length) out.items = items;
  }
  if (typeof opts.detail === 'string' && opts.detail) out.detail = opts.detail;
  const box = opts.checkbox as { label?: unknown; checked?: unknown } | undefined;
  if (box && typeof box === 'object' && typeof box.label === 'string' && box.label) {
    out.checkbox = { label: box.label, checked: box.checked === true };
  }
  const link = opts.link as { label?: unknown; url?: unknown } | undefined;
  if (link && typeof link === 'object' && typeof link.url === 'string') {
    let parsed: URL;
    try { parsed = new URL(link.url); } catch { throw new Error(`${method}: link.url is not a valid address`); }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error(`${method}: link.url must be http or https`);
    const url = parsed.toString();
    out.link = {
      label: typeof link.label === 'string' && link.label ? link.label : url,
      url,
      // As ui.openExternalUrl: other plugins' link checks see it, a new tab.
      open: () => { void openExternalUrl(plugin, [url]).catch(() => {}); },
    };
  }
  return out;
}

function confirmDialog(plugin: InstalledPlugin, args: unknown[]): Promise<boolean | DialogChoice> {
  const opts = (args[0] ?? {}) as Record<string, unknown>;
  const request = {
    pluginId: plugin.id,
    kind: 'confirm' as const,
    title: typeof opts.title === 'string' ? opts.title : (displayName(plugin) || 'Confirm'),
    message: typeof opts.message === 'string' ? opts.message : '',
    confirmLabel: typeof opts.confirmLabel === 'string' ? opts.confirmLabel : undefined,
    cancelLabel: typeof opts.cancelLabel === 'string' ? opts.cancelLabel : undefined,
    danger: !!opts.danger,
    ...structuredParts(plugin, opts, 'ui.confirm'),
  };
  // Without a checkbox the answer stays the boolean it always was.
  return request.checkbox ? awaitChoice({ ...request, checkbox: request.checkbox }) : awaitDialog(request);
}

async function alertDialog(plugin: InstalledPlugin, args: unknown[]): Promise<void | { checked: boolean }> {
  const opts = (args[0] ?? {}) as Record<string, unknown>;
  const request = {
    pluginId: plugin.id,
    kind: 'alert' as const,
    title: typeof opts.title === 'string' ? opts.title : (displayName(plugin) || 'Notice'),
    message: typeof opts.message === 'string' ? opts.message : '',
    confirmLabel: typeof opts.confirmLabel === 'string' ? opts.confirmLabel : undefined,
    ...structuredParts(plugin, opts, 'ui.alert'),
  };
  if (request.checkbox) {
    const { checked } = await awaitChoice({ ...request, checkbox: request.checkbox });
    return { checked };
  }
  await awaitDialog(request);
}

/** How long a prompt waits for the plugin's validator; past it the dialog says the check failed and stays open. */
export const PROMPT_VALIDATE_TIMEOUT_MS = 30_000;

/** A validator's answer as the dialog shows it; anything else counts as fine. */
function readVerdict(value: unknown): PromptVerdict {
  if (typeof value === 'string') return value || null;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(value)) if (typeof v === 'string' && v) out[k] = v;
    return Object.keys(out).length ? out : null;
  }
  return null;
}

function promptDialog(plugin: InstalledPlugin, args: unknown[], context?: ApiCallContext): Promise<Record<string, string> | null> {
  const opts = (args[0] ?? {}) as { title?: unknown; message?: unknown; confirmLabel?: unknown; cancelLabel?: unknown; fields?: unknown; validate?: unknown };
  // The runtime registered the plugin's validator as a handler in the
  // calling frame (runtime.tsx); the host runs it there on submit.
  const handler = typeof opts.validate === 'string' && opts.validate.startsWith('__prompt-validate:') ? opts.validate : null;
  const target = context?.hookTarget;
  const validate = handler && target
    ? async (values: Record<string, string>): Promise<PromptVerdict> => {
        const answer = target.invokeHook(handler, [{ ...values }]);
        return readVerdict(await withTimeout(answer, PROMPT_VALIDATE_TIMEOUT_MS, () => new Error('timeout')));
      }
    : undefined;
  // A field needs a name; only the known parts of it are kept.
  const fields: PromptField[] = Array.isArray(opts.fields)
    ? opts.fields
        .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object' && typeof (f as { name?: unknown }).name === 'string')
        .map((f) => ({
          name: f.name as string,
          label: typeof f.label === 'string' ? f.label : '',
          type: f.type === 'password' ? 'password' : 'text',
          placeholder: typeof f.placeholder === 'string' ? f.placeholder : undefined,
          required: !!f.required,
        }))
    : [];
  return awaitPrompt({
    pluginId: plugin.id,
    kind: 'prompt',
    title: typeof opts.title === 'string' ? opts.title : (displayName(plugin) || 'Enter details'),
    message: typeof opts.message === 'string' ? opts.message : '',
    confirmLabel: typeof opts.confirmLabel === 'string' ? opts.confirmLabel : undefined,
    cancelLabel: typeof opts.cancelLabel === 'string' ? opts.cancelLabel : undefined,
    fields,
    ...(validate ? { validate } : {}),
  });
}

/**
 * Where ui.openDialog's popover stands, as the host decides it: `trigger`
 * beside the last activation, `frame` beside the calling frame (its end
 * side), a rect below that spot of the calling frame (clamped to it);
 * none (centred) for anything else or when there is no such place.
 */
function dialogAnchor(asked: unknown, frame: Element | undefined): { anchor?: AnchorRect; anchorSide?: 'end' } {
  if (asked === 'trigger') {
    const anchor = triggerAnchor();
    return anchor ? { anchor } : {};
  }
  if (asked === 'frame') {
    const anchor = frameAnchor(frame);
    return anchor ? { anchor, anchorSide: 'end' } : {};
  }
  if (asked && typeof asked === 'object') {
    const anchor = rectAnchor(asked, frame);
    return anchor ? { anchor } : {};
  }
  return {};
}

/**
 * Renders one of THIS plugin's own slots inside PluginDialogHost's real
 * app-root overlay, instead of a fixed confirm/prompt form - see the
 * 'plugin-dialog' SlotName / host-dialog.ts comments for why this exists (a
 * small toolbar/row slot can't show a large custom UI).
 */
async function customDialog(plugin: InstalledPlugin, args: unknown[], context: ApiCallContext | undefined): Promise<unknown> {
  const dialogOpts = (args[0] ?? {}) as { title?: unknown; slot?: string; extraProps?: Record<string, unknown>; width?: number; fill?: boolean; anchor?: unknown };
  if (!dialogOpts.slot || typeof dialogOpts.slot !== 'string') {
    throw new Error('ui.openDialog requires a "slot" name');
  }
  const anchor = dialogAnchor(dialogOpts.anchor, context?.frame === 'slot' ? context.frameElement : undefined);
  // On a phone a dialog without a place beside something covers the whole
  // screen: only right after the user acted on the plugin.
  if (!anchor.anchor && opensFullScreen() && !(await actedRecentlyOrSoon(plugin.id))) throw new UserActionRequiredError('ui.openDialog');
  return awaitCustomDialog({
    pluginId: plugin.id,
    title: typeof dialogOpts.title === 'string' ? dialogOpts.title : displayName(plugin),
    message: '',
    slot: dialogOpts.slot,
    extraProps: (dialogOpts.extraProps && typeof dialogOpts.extraProps === 'object') ? dialogOpts.extraProps : {},
    width: typeof dialogOpts.width === 'number' ? dialogOpts.width : undefined,
    ...(dialogOpts.fill === true ? { fill: true } : {}),
    // `trigger`: next to what the user just clicked, when there was such
    // a click. `frame`: beside the frame that asked (a rail button), no
    // click needed. A rect: below that spot of the frame, clamped to it.
    // The host measures the place; a background frame has none, so the
    // dialog stays centred. With fill the popover takes the filled
    // dialog's height.
    ...anchor,
  });
}

// ─── Links ────────────────────────────────────────────────────

async function openExternalUrl(plugin: InstalledPlugin, args: unknown[]): Promise<void> {
  // Only a call made while the user is acting (a click or key in the app
  // or a plugin's frame, `navigator.userActivation`) may open an admin
  // app's pane: the method needs no permission, and the pane replaces the
  // mail view and sends the app's signed-in frame to the address. Read
  // now, before the link check's dialog can let it lapse.
  const activated = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive === true;
  const url = String(args[0] ?? '');
  // Only http(s) - the sandbox should not be able to navigate the host
  // anywhere internal, nor open javascript:/data:/file: schemes.
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error('ui.openExternalUrl: invalid URL'); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`ui.openExternalUrl: ${parsed.protocol} not allowed`);
  }
  // The plugin's own OAuth sign-in, in the desktop app: in the system browser its
  // callback page would park the code where this page can't read it.
  if (isPluginSignIn(parsed, plugin.id, window.location.origin, getPathPrefix()) && await openPluginSignInInApp(parsed.toString())) return;
  // Other plugins' link checks (onBeforeExternalLink) see it like a
  // click in a message; the plugin's own handler isn't asked again, so a
  // link check opens the link after its dialog.
  const href = parsed.toString();
  // Except the sign-in page of the server the user has just approved for this
  // plugin in the host's Connect dialog: asking again there only gets in the way.
  const target = linkCheckActive(plugin.id) && !isApprovedSignInOrigin(plugin.id, parsed.origin)
    ? await resolveExternalLink({ href, target: '_blank' }, { skipPluginId: plugin.id })
    : normaliseLinkHref(href);
  // A link to an admin inline app (a chat's direct message) opens that
  // app in its pane at that address, as the same link in a mail does.
  // Else always a new tab; plugins must not be able to navigate the
  // host window (_self/_top/_parent) to an attacker-controlled origin.
  if (target) openCheckedLink(target, activated);
}

// ─── What the host draws for the plugin ───────────────────────

function setActions(plugin: InstalledPlugin, args: unknown[]): void {
  const surface = args[0];
  if (typeof surface !== 'string' || !isActionSurface(surface)) throw new Error(`"${String(surface)}" is not a surface that takes actions`);
  if (!mayOfferSlot(plugin, surface)) throw new Error(`Plugin "${plugin.id}" may not add actions to "${surface}"`);
  const actions = checkActions(args[1]);
  // Only a plugin that can sign or encrypt may say an entry does; a
  // false claim would only pause proofreading, but keep the signal honest.
  if (actions.some((a) => a.protects) && !pluginHasPermission(plugin, 'crypto:full') && !pluginHasPermission(plugin, 'email:raw-send')) {
    throw new Error('protects needs the crypto:full or email:raw-send permission');
  }
  setPluginActions(plugin.id, displayName(plugin), surface, actions);
}

/**
 * ui.setActionState(surface, actionId, { composerId, ...state }): what one
 * composer shows for one of the plugin's actions on a composer surface
 * (checked, pressed, label, description, disabled), on top of what
 * setActions declared; `null` as the state part clears it. Goes when the
 * composer closes.
 */
function setActionStateFor(plugin: InstalledPlugin, args: unknown[]): void {
  const method = 'ui.setActionState';
  const [surface, actionId, value] = args;
  if (typeof surface !== 'string' || !isComposerActionSurface(surface)) throw new Error(`${method}: "${String(surface)}" is not a composer surface that takes actions`);
  if (!mayOfferSlot(plugin, surface)) throw new Error(`Plugin "${plugin.id}" may not add actions to "${surface}"`);
  if (typeof actionId !== 'string' || !actionId) throw new Error(`${method}: actionId must be a string`);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${method}: pass { composerId, ...state }`);
  const { composerId, ...rest } = value as Record<string, unknown>;
  if (typeof composerId !== 'string' || !composerHandle(composerId)) throw new Error(`${method}: that composer is not open`);
  // { composerId } alone clears what the plugin set for that composer.
  const state = Object.keys(rest).length === 0 ? null : checkActionState(rest);
  setComposerActionState(plugin.id, surface, actionId, composerId, state);
}

async function setPanel(plugin: InstalledPlugin, args: unknown[]): Promise<unknown> {
  const slot = args[0];
  if (typeof slot !== 'string' || !mayOfferSlot(plugin, slot)) throw new Error(`Plugin "${plugin.id}" may not open the panel "${String(slot)}"`);
  // On a phone the panel covers the whole screen: only right after the user acted on the plugin.
  if (args[1] !== 'close' && opensFullScreen() && !(await actedRecentlyOrSoon(plugin.id))) {
    throw new UserActionRequiredError(args[1] === 'open' ? 'ui.openPanel' : 'ui.togglePanel');
  }
  return requestPanel(plugin.id, slot, args[1], args[2]);
}

export const UI_METHODS: ApiMethods = {
  // Toasts need no permission: anyone can show one.
  'toast.success': { permission: null, run: (plugin, args) => { showPluginToast(plugin, 'success', args[0]); } },
  'toast.error': { permission: null, run: (plugin, args) => { showPluginToast(plugin, 'error', args[0]); } },
  'toast.info': { permission: null, run: (plugin, args) => { showPluginToast(plugin, 'info', args[0]); } },
  'toast.warning': { permission: null, run: (plugin, args) => { showPluginToast(plugin, 'warning', args[0]); } },
  'toast.progress': { permission: null, run: (plugin, args, context) => showPluginProgressToast(plugin, args[0], context?.toastSignal) },
  'toast.dismiss': { permission: null, run: (plugin, args, context) => { dismissPluginToast(plugin.id, args[0], context?.toastSignal); } },
  // Any plugin can ask the host to render a modal or open a URL.
  'ui.confirm': { permission: null, run: (plugin, args) => confirmDialog(plugin, args) },
  'ui.alert': { permission: null, run: (plugin, args) => alertDialog(plugin, args) },
  'ui.prompt': { permission: null, run: (plugin, args, context) => promptDialog(plugin, args, context) },
  'ui.openDialog': { permission: null, run: (plugin, args, context) => customDialog(plugin, args, context) },
  // One of the plugin's frames in the toasts' stack, without taking the
  // focus; at most a few at a time.
  'ui.showNotice': { permission: 'ui:notices', run: (plugin, args, context) => showNotice(plugin, args[0], context?.toastSignal) },
  'ui.closeNotice': { permission: 'ui:notices', run: (plugin, args) => { closeNotice(plugin.id, args[0]); } },
  // Re-run the onRenderEmailBody hook for the currently open message. Used
  // by crypto plugins after they change decryption state (e.g. an S/MIME key
  // was just unlocked) so the body re-decrypts without a full reload - which
  // would wipe the in-memory session keys.
  'ui.rerenderEmail': { permission: null, run: () => { window.dispatchEvent(new CustomEvent('plugin:rerender-email')); } },
  // Re-run the onEmailsFetched hook for the currently shown message list.
  // Used by crypto plugins after they change decryption state so the
  // preview or other properties re-decrypt without a full reload.
  'ui.rerenderFetchedEmails': { permission: null, run: () => { window.dispatchEvent(new CustomEvent('plugin:rerender-fetched-emails')); } },
  'ui.openExternalUrl': { permission: null, run: (plugin, args) => openExternalUrl(plugin, args) },
  // Print a page the plugin made (sanitised, no scripts, no network), or a
  // PDF through the file preview; 3 a minute.
  'ui.print': { permission: null, run: (plugin, args) => doUiPrint(plugin, args[0]) },
  // Show a PDF or an image the plugin made in the app's file preview (no
  // HTML or SVG, checked by its bytes); 5 a minute. The user decides whether
  // to download or print it there.
  'ui.openFile': { permission: null, run: (plugin, args) => doUiOpenFile(plugin, args[0]) },
  'ui.downloadFile': {
    permission: 'ui:download-file',
    run: (_plugin, args) => {
      const opts = args[0] as { content: string | ArrayBuffer | Uint8Array; filename: string; contentType?: string };
      return downloadFile(opts ?? { content: '', filename: '' });
    },
  },
  // A system notification (or a toast), naming the plugin, 5 a minute.
  'notifications.show': { permission: 'ui:notifications', run: (plugin, args) => doNotificationsShow(plugin, args[0]) },
  // Buttons and menu entries drawn by the host; the surface's own
  // permission is checked per call (see the slot catalogue).
  'ui.setActions': { permission: null, run: (plugin, args) => setActions(plugin, args) },
  'ui.setActionState': { permission: null, run: (plugin, args) => setActionStateFor(plugin, args) },
  // Ask the rows again for onEmailListItemRender badges (rate limited).
  'ui.refreshRowBadges': { permission: null, run: () => { refreshRowBadges(); } },
  'ui.setListFilters': { permission: 'ui:message-list', run: (plugin, args) => { setPluginListFilters(plugin.id, displayName(plugin), checkListFilters(args[0])); } },
  'ui.setDayLabels': { permission: 'ui:calendar-action', run: (plugin, args) => { setDayLabels(plugin.id, displayName(plugin), checkDayLabels(args[0])); } },
  // A print style the user may pick for printouts: sanitised CSS and a
  // plain-text letterhead, applied only to printouts and only when picked.
  'ui.registerPrintTheme': { permission: null, run: (plugin, args) => registerPrintTheme(plugin.id, displayName(plugin), args[0]) },
  'ui.unregisterPrintTheme': { permission: null, run: (plugin, args) => { unregisterPrintTheme(plugin.id, args[0]); } },
  'ui.setPages': {
    permission: 'ui:app-page',
    run: (plugin, args) => {
      const pages = checkPages(args[0]);
      setPluginPages(plugin.id, displayName(plugin), pages);
      // Drawn from the first render at the next page load (remembered-pages.ts).
      rememberPages(plugin, pages);
    },
  },
  // The count on one of the plugin's own pages.
  'ui.setPageBadge': { permission: 'ui:app-page', run: (plugin, args) => { setPluginPageBadge(plugin.id, args[0], args[1]); } },
  // Move the tab to one of the plugin's own pages (never anywhere else).
  'ui.openPage': { permission: 'ui:app-page', run: (plugin, args) => requestPageNavigation(plugin.id, args[0], args[1]) },
  // Close this plugin's own page tab in the Tabs layout (no-op when not open or outside Tabs).
  'ui.closePage': { permission: 'ui:app-page', run: (plugin, args) => { requestPageClose(plugin.id, args[0]); } },
  // A view of the calendar; the view's own permission is checked per call
  // (the task view: ui:tasks or tasks:read; the others: ui:calendar-action
  // or calendar:read).
  'ui.openCalendar': { permission: null, run: (plugin, args) => requestCalendarView(plugin, args[0]) },
  // Opening a message shows its content, as reading it does.
  'ui.openEmail': { permission: 'email:read', run: (plugin, args) => requestOpenEmail(plugin, args[0]) },
  // One of the user's events, in the calendar (in place, or the tab moves to its link).
  'ui.openEvent': { permission: 'calendar:read', run: (plugin, args) => requestOpenEvent(plugin, args[0]) },
  // Text on the clipboard right after a click or key press, with the app's "Copied" toast.
  'ui.copyText': { permission: null, run: (plugin, args) => doCopyText(plugin, args[0]) },
  'ui.setSectionTitle': { permission: 'ui:sidebar-widget', run: (plugin, args) => { setSectionTitle(plugin.id, args[0]); } },
  // The button and header of the plugin's side-panel slot beside the mail.
  'ui.setSidePanel': { permission: 'ui:sidebar-widget', run: (plugin, args) => { setSidePanel(plugin.id, args[0]); } },
  // Open, close or toggle the panel the plugin's slot sits in; the panel's
  // own permission is checked per call (see the slot catalogue).
  'ui.setPanel': { permission: null, run: (plugin, args) => setPanel(plugin, args) },
};

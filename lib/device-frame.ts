/**
 * "No downloads" inside the reader's own documents (the same-origin message
 * frames) and over previews: a right-click on a picture offers no "Save
 * image as", and pictures can't be dragged out to the desktop. Pictures
 * of the message itself (inline cid parts, remote images once loaded) are
 * otherwise as easy to save as an attachment.
 */

/** Styles for a frame's document: pictures can't be dragged or long-pressed out. */
export const NO_SAVE_MEDIA_CSS = 'img,picture,video,svg{-webkit-user-drag:none;user-drag:none;-webkit-touch-callout:none}';

/** The same rules, each !important: what a frame's policy layer and the reply quote's shadow root carry. */
export const NO_SAVE_MEDIA_IMPORTANT_CSS = NO_SAVE_MEDIA_CSS.replace(/:([^;}]+)/g, ':$1!important');

/** The frame's own cascade layer; a mail can't name it (its @layer rules are taken out). */
export const POLICY_LAYER = 'bulwark-policy';

/**
 * The device policies' rules for a message frame's document ("No printing",
 * "No downloads"), out of a mail's reach. Important declarations in the
 * first cascade layer beat every important declaration of the mail's own
 * <style>, which is unlayered: the sanitizer takes a mail's @layer rules
 * out, and the properties set here out of its inline styles
 * (restrictPolicyCssOnNode). The unlayered copy is for engines without
 * cascade layers.
 */
export function framePolicyStyle(noPrint: boolean, noDownloads: boolean): string {
  const rules = [
    noPrint ? '@media print{html,body{display:none!important}}' : '',
    noDownloads ? NO_SAVE_MEDIA_IMPORTANT_CSS : '',
  ].join('');
  return rules ? `<style>@layer ${POLICY_LAYER}{${rules}}${rules}</style>` : '';
}

const MEDIA = 'img,picture,video,audio,svg,canvas';

/**
 * Native player menus live outside the document's event handlers. Apply
 * the policy in inert markup, before the frame loads. This works even for
 * a locked attachment frame whose document the app can't access.
 */
export function restrictMediaControls(html: string, noDownloads: boolean): string {
  if (!noDownloads || !/<(?:audio|video)\b/i.test(html)) return html;
  if (typeof document === 'undefined') return '';
  const template = document.createElement('template');
  template.innerHTML = html;
  template.content.querySelectorAll('audio,video').forEach((player) => {
    const tokens = new Set(player.getAttribute('controlslist')?.split(/\s+/).filter(Boolean));
    tokens.add('nodownload');
    tokens.add('noremoteplayback');
    player.setAttribute('controlslist', [...tokens].join(' '));
    player.setAttribute('disableremoteplayback', '');
    if (player.tagName === 'VIDEO') player.setAttribute('disablepictureinpicture', '');
  });
  return template.innerHTML;
}

/**
 * Marks a region of the app's page that shows one signed-in account's
 * mail or files: its value is the account's local id ('' for the active
 * account). The page-wide blocker (DevicePolicyHost) follows that account's
 * policy inside, and the strictest signed-in account's everywhere else, so
 * a render path nobody marked is covered too.
 */
export const DEVICE_ACCOUNT_ATTR = 'data-device-account';

const isElement = (node: unknown): node is Element => !!node && typeof (node as Element).closest === 'function';

/** The element an event happened on, also inside a shadow root (where `target` is the host). */
function eventElement(event: Event): Element | null {
  const first = typeof event.composedPath === 'function' ? event.composedPath()[0] : event.target;
  return isElement(first) ? first : isElement(event.target) ? event.target : null;
}

/** The parent of an element, out of a shadow root to its host. */
function composedParent(element: Element): Element | null {
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode() as Node & { host?: Element };
  return root.host ?? null;
}

/**
 * The account a marked region around `element` belongs to
 * (DEVICE_ACCOUNT_ATTR); undefined outside every one. Only the app's own
 * markers count: a picture in a shadow root (the reply quote, a signature)
 * or in an editable region (the draft) shows stored or received HTML, which
 * could carry a marker of its own, so there the strictest account decides.
 */
export function deviceAccountOf(element: Element): string | undefined {
  if (element.getRootNode() !== element.ownerDocument) return undefined;
  if ((element as HTMLElement).isContentEditable || element.closest('[contenteditable]:not([contenteditable="false"])')) return undefined;
  for (let node: Element | null = element; node; node = node.parentElement) {
    const account = node.getAttribute(DEVICE_ACCOUNT_ATTR);
    if (account !== null) return account;
  }
  return undefined;
}

/** Events blockMediaSaving refused: only the browser's own menu or drag was meant. */
const refusedEvents = new WeakSet<Event>();

/**
 * Whether `event` was cancelled only because blockMediaSaving refused the
 * browser's menu or drag on a picture: the app's own menu may still open
 * (preventDefault is what it needs too).
 */
export function refusedForMediaSaving(event: Event): boolean {
  return refusedEvents.has(event);
}

/** Whether a picture sits inside one of the app's own drag sources (a message row, a chip). */
function insideAppDragSource(media: Element): boolean {
  for (let node = composedParent(media); node; node = composedParent(node)) {
    if (node.getAttribute('draggable') === 'true') return true;
  }
  return false;
}

/**
 * Refuses the context menu and dragging on pictures while `isOn(picture)`
 * says so, for a picture anywhere under `target`, in a shadow root too.
 * With `appDragSources`, a drag that starts on a picture inside one of the
 * app's own drag sources goes on (the sanitizers take `draggable` out of
 * received content, so a mail can't make one).
 */
export function blockMediaSaving(
  target: Document | HTMLElement | Window,
  isOn: (picture: Element) => boolean,
  options: { appDragSources?: boolean } = {},
): () => void {
  const block = (event: Event) => {
    const element = eventElement(event);
    const media = element?.closest(MEDIA);
    if (!media || !isOn(media)) return;
    if (options.appDragSources && event.type === 'dragstart' && insideAppDragSource(media)) return;
    refusedEvents.add(event);
    event.preventDefault();
  };
  target.addEventListener('contextmenu', block, true);
  target.addEventListener('dragstart', block, true);
  return () => {
    target.removeEventListener('contextmenu', block, true);
    target.removeEventListener('dragstart', block, true);
  };
}

/** React props for a container whose pictures must not be saved. */
export function noMediaSavingProps(on: boolean) {
  if (!on) return {};
  const block = (event: { target: EventTarget; preventDefault: () => void }) => {
    const element = event.target as Element | null;
    if (element && typeof element.closest === 'function' && element.closest(MEDIA)) event.preventDefault();
  };
  return { onContextMenuCapture: block, onDragStartCapture: block };
}

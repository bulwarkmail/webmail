/**
 * "No downloads" inside the reader's own documents (the same-origin message
 * frames) and over previews: a right-click on a picture offers no "Save
 * image as", and pictures can't be dragged out to the desktop. Pictures
 * of the message itself (inline cid parts, remote images once loaded) are
 * otherwise as easy to save as an attachment.
 */

/** Styles for a frame's document: pictures can't be dragged or long-pressed out. */
export const NO_SAVE_MEDIA_CSS = 'img,picture,video,svg{-webkit-user-drag:none;user-drag:none;-webkit-touch-callout:none}';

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
    noDownloads ? NO_SAVE_MEDIA_CSS.replace(/:([^;}]+)/g, ':$1!important') : '',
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

/** Refuses the context menu and dragging on pictures while `isOn()` says so. */
export function blockMediaSaving(target: Document | HTMLElement, isOn: () => boolean): () => void {
  const block = (event: Event) => {
    if (!isOn()) return;
    const element = event.target as Element | null;
    if (element && typeof element.closest === 'function' && element.closest(MEDIA)) event.preventDefault();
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

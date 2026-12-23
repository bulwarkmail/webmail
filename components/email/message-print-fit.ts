/**
 * Fits a message's body to the paper. A long word breaks and a long line wraps,
 * as in the reader. A body that is wider than the sheet all the same (a layout
 * of a fixed width, a table with many columns) is printed smaller: browsers
 * scale a page only so far, and cut off the rest.
 */

/** The width left for a body on portrait A4 and Letter, in CSS pixels. */
const SHEET_WIDTH = 680;
/** Scaled down from more than this, nobody can read it. */
const WIDEST = 1400;
/** Longer than any word that is read as one: an address, a token, a hash. */
const LONG_WORD = /([!-~\u00a1-\u024f]{40,})/;

/** Set on a body wider than WIDEST: every line in it wraps and every word may break. */
export const PRINT_SQUEEZE_ATTR = "data-print-squeeze";

/**
 * The box a printed body stays in, whatever it positions or pulls outside: off
 * its own header and that of the next message. To the side nothing is cut: on
 * a sheet narrower than expected, the browser scales the page.
 */
export const PRINT_BODY_BOX = "display: flow-root; position: relative; transform: translate(0); overflow-x: visible; overflow-y: clip; overflow-wrap: break-word;";

/** For everything in a body with PRINT_SQUEEZE_ATTR. */
export const PRINT_SQUEEZED = "min-width: 0 !important; max-width: 100% !important; overflow-wrap: anywhere !important; text-wrap-mode: wrap !important;";

/**
 * Lets the long words in `content` break without a say in how wide the table
 * around them gets: `overflow-wrap: break-word`, which the body has, breaks a
 * word only once the table is as wide as the word.
 */
function breakLongWords(content: Node): void {
  const doc = content.ownerDocument!;
  const walker = doc.createTreeWalker(content, 4 /* NodeFilter.SHOW_TEXT */);
  const texts: Text[] = [];
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    if (LONG_WORD.test(text.data) && !text.parentElement?.closest("style, script, title, textarea, svg, math")) texts.push(text);
  }
  for (const text of texts) {
    const pieces = text.data.split(LONG_WORD).map((piece) => {
      if (!LONG_WORD.test(piece)) return piece;
      const span = doc.createElement("span");
      span.style.setProperty("overflow-wrap", "anywhere");
      span.textContent = piece;
      return span;
    });
    text.replaceWith(...pieces);
  }
}

/** How wide `box` has to be for its content, laid out on a sheet, to lie inside it. */
function widthNeeded(box: HTMLElement, content: ParentNode): number {
  const { left } = box.getBoundingClientRect();
  let before = 0;
  // Right-to-left content runs over on the left, which no scroll width counts.
  for (const el of content.querySelectorAll("*")) {
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.right > left) before = Math.max(before, left - rect.left);
  }
  return Math.ceil(box.scrollWidth + before);
}

/** Call it with the body in the document it is printed from. `content` holds its nodes: the box, or its shadow root. */
export function fitPrintedBody(box: HTMLElement, content: ParentNode & Node = box): void {
  breakLongWords(content);
  const { style } = box;
  // The page's copy uses one box for whichever message is open.
  style.minWidth = "";
  style.removeProperty("zoom");
  box.removeAttribute(PRINT_SQUEEZE_ATTR);
  // The page's print copy isn't shown on screen; it is laid out for the measurement alone.
  const hidden = box.closest<HTMLElement>("[data-print-root]");
  const shown = hidden?.getAttribute("style") ?? null;
  if (hidden) hidden.style.cssText = `${shown ?? ""};display:block;position:absolute;visibility:hidden;width:${SHEET_WIDTH}px`;
  style.width = `${SHEET_WIDTH}px`;
  const needed = box.offsetWidth > 0 ? widthNeeded(box, content) : 0;
  style.width = "";
  if (hidden) {
    if (shown === null) hidden.removeAttribute("style");
    else hidden.setAttribute("style", shown);
  }
  if (needed <= SHEET_WIDTH) return;
  const width = Math.min(needed, WIDEST);
  style.minWidth = `${width}px`;
  style.setProperty("zoom", String(SHEET_WIDTH / width));
  if (needed > WIDEST) box.setAttribute(PRINT_SQUEEZE_ATTR, "");
}

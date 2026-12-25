/** Every place `query` stands in the text of `root`, in reading order, frames of the page's own included. */
export function findInMessage(root: ParentNode, query: string): Range[] {
  const wanted = query.toLocaleLowerCase();
  if (!wanted) return [];
  const nodes: { node: Text; start: number }[] = [];
  const found: Range[] = [];
  let text = "";
  const flush = () => {
    const hay = text.toLocaleLowerCase();
    // A few letters change their length in lower case, and with it every place after them.
    if (hay.length === text.length) {
      const at = (offset: number) => nodes.findLast(({ start }) => start <= offset)!;
      for (let i = hay.indexOf(wanted); i >= 0; i = hay.indexOf(wanted, i + wanted.length)) {
        const first = at(i);
        const last = at(i + wanted.length - 1);
        const range = first.node.ownerDocument.createRange();
        range.setStart(first.node, i - first.start);
        range.setEnd(last.node, i + wanted.length - last.start);
        found.push(range);
      }
    }
    text = "";
    nodes.length = 0;
  };
  const walk = (parent: ParentNode) => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        nodes.push({ node: child as Text, start: text.length });
        text += (child as Text).data;
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as HTMLElement;
      if (/^(script|style|noscript|template|textarea|select)$/i.test(el.tagName)) continue;
      if (el.tagName === "IFRAME") {
        flush();
        const body = (el as HTMLIFrameElement).contentDocument?.body;
        if (body) walk(body);
        flush();
        continue;
      }
      const display = el.ownerDocument.defaultView?.getComputedStyle(el).display ?? "";
      if (display === "none") continue;
      // Words in two paragraphs or cells are not one match; bold inside a word is.
      const block = !display.startsWith("inline") || el.tagName === "BR";
      if (block) flush();
      walk(el);
      if (block) flush();
    }
  };
  walk(root);
  flush();
  return found;
}

const NAMES = ["bulwark-find", "bulwark-find-current"] as const;
/** The system's colours for marked and selected text, which the contrast themes set as well. */
const STYLES = "::highlight(bulwark-find){background:Mark;color:MarkText}::highlight(bulwark-find-current){background:Highlight;color:HighlightText}";
type FindWindow = Window & typeof globalThis;
const marked = new Set<FindWindow>();
const styled = new WeakSet<Document>();

export function clearMatches(): void {
  for (const win of marked) for (const name of NAMES) win.CSS?.highlights?.delete(name);
  marked.clear();
}

/**
 * Marks the matches and scrolls to the one at `at`, each in the document it is in. Not by
 * selecting it: that takes the caret out of the search field.
 */
export function showMatches(ranges: readonly Range[], at: number): void {
  clearMatches();
  for (const doc of new Set(ranges.map((range) => range.startContainer.ownerDocument!))) {
    const win = doc.defaultView as FindWindow | null;
    if (!win?.CSS?.highlights) continue;
    if (!styled.has(doc)) {
      const sheet = new win.CSSStyleSheet();
      sheet.replaceSync(STYLES);
      doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
      styled.add(doc);
    }
    const here = ranges.filter((range) => range.startContainer.ownerDocument === doc);
    win.CSS.highlights.set(NAMES[0], new win.Highlight(...here));
    win.CSS.highlights.set(NAMES[1], new win.Highlight(...here.filter((range) => range === ranges[at])));
    marked.add(win);
  }
  const current = ranges[at];
  const block = current?.startContainer.parentElement;
  if (!block) return;
  block.scrollIntoView({ block: "center" });
  // In a block taller than the view (a message's source) the match itself goes to the middle.
  let view = block.parentElement;
  while (view && view.scrollHeight <= view.clientHeight) view = view.parentElement;
  if (!view || block.clientHeight <= view.clientHeight) return;
  const match = current.getBoundingClientRect();
  view.scrollTop += match.top + match.height / 2 - view.getBoundingClientRect().top - view.clientHeight / 2;
}

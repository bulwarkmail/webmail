/**
 * Content height of a mail body rendered in an auto-sized iframe.
 *
 * The root element's scrollHeight never drops below the frame's own height:
 * it is the larger of the content and the viewport. Sizing the frame from it
 * alone is a ratchet. Once the frame has been tall, it can't shrink again, so
 * any mail that gets shorter after the first measurement keeps a blank area
 * of its old height under the text (#1474). That happens when the frame is
 * first laid out narrower than it ends up (the phone reader sliding in), when
 * a quote is expanded and folded again, or when broken images are hidden.
 *
 * When the root reports more than the viewport, that is real overflow and it
 * is used as is. When it reports exactly the viewport, the content may be
 * shorter, so the body's own box decides.
 */
export function measureEmailFrameHeight(doc: Document): number {
  const root = doc.documentElement;
  const body = doc.body;
  const rootHeight = root.scrollHeight;
  const bodyHeight = body.scrollHeight;
  // 1px of slack for sub-pixel rounding.
  if (rootHeight > root.clientHeight + 1) return Math.max(rootHeight, bodyHeight);

  const view = doc.defaultView;
  const bodyStyle = view?.getComputedStyle(body);
  const rootStyle = view?.getComputedStyle(root);
  const px = (value: string | undefined) => parseFloat(value ?? '') || 0;
  const scrollY = view?.scrollY ?? 0;
  let contentBottom = body.getBoundingClientRect().bottom
    + scrollY
    + px(bodyStyle?.marginBottom)
    + px(rootStyle?.paddingBottom)
    + px(rootStyle?.borderBottomWidth);

  // An absolutely positioned wrapper is out of flow, so neither body.scrollHeight
  // nor the body's own rect includes it. TripIt wraps the whole mail in
  // position:absolute with top and bottom set; the body measured as its padding
  // alone (32px) and collapsed the frame. In-flow content is already in the body
  // box, so only measure inside positioned subtrees. A positioned box with both
  // top and bottom set stretches with the frame rather than its content, so skip
  // that box and let its descendants carry the height.
  if (view) {
    const hasInset = (value: string | undefined) => value !== undefined && value !== '' && value !== 'auto';
    const visit = (parent: Element, insideOutOfFlow: boolean) => {
      for (const el of parent.children) {
        const style = view.getComputedStyle(el);
        const positioned = style.position === 'absolute' || style.position === 'fixed';
        const stretched = positioned && hasInset(style.top) && hasInset(style.bottom);
        if (insideOutOfFlow || (positioned && !stretched)) {
          const bottom = el.getBoundingClientRect().bottom + scrollY;
          if (bottom > contentBottom) contentBottom = bottom;
        }
        if (el.children.length > 0) visit(el, insideOutOfFlow || positioned);
      }
    };
    visit(body, false);
  }
  return Math.ceil(Math.max(bodyHeight, contentBottom));
}

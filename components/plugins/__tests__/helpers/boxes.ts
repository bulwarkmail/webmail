/** Places in the window. jsdom has no layout, so the tests give elements their boxes. */
export type Box = { left: number; top: number; right: number; bottom: number };

/** The box as getBoundingClientRect returns it. */
export function domRect(b: Box): DOMRect {
  return { ...b, x: b.left, y: b.top, width: b.right - b.left, height: b.bottom - b.top, toJSON: () => b } as DOMRect;
}

export function overlaps(a: Box, b: Box): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/** The most of the window a list placed like this can cover. */
export function placedBox(p: { left: number; width: number; top?: number; bottom?: number; maxHeight: number }, windowHeight: number): Box {
  const top = p.top ?? windowHeight - p.bottom! - p.maxHeight;
  return { left: p.left, top, right: p.left + p.width, bottom: top + p.maxHeight };
}

/** The same for a list in the page, from its fixed position. */
export function listBox(list: HTMLElement, windowHeight: number): Box {
  const s = list.style;
  const px = (value: string) => (value ? parseFloat(value) : undefined);
  return placedBox({ left: parseFloat(s.left), width: parseFloat(s.width), top: px(s.top), bottom: px(s.bottom), maxHeight: parseFloat(s.maxHeight) }, windowHeight);
}

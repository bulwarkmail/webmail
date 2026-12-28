/**
 * Where a menu or submenu stands in the window, from whichever edges hold it: `right` and
 * `bottom` count from the window's edges. jsdom lays nothing out, so its size is given.
 * For what a test expects, and for the box its getBoundingClientRect stand-in answers.
 */
export function menuBox(menu: HTMLElement, { width, height }: { width: number; height: number }): DOMRect {
  const { left: l, right: r, top: t, bottom: b } = menu.style;
  const held = (edge: string) => edge !== '' && edge !== 'auto';
  const left = held(l) ? parseFloat(l) : held(r) ? window.innerWidth - parseFloat(r) - width : 0;
  const top = held(t) ? parseFloat(t) : held(b) ? window.innerHeight - parseFloat(b) - height : 0;
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

/** The z-index an element itself sets: inline, else the app's z-50 / z-[100000] class. */
export function ownZ(el: Element): number | null {
  const inline = (el as HTMLElement).style?.zIndex;
  if (inline) return Number(inline);
  for (const c of el.classList) {
    const m = /^z-(?:\[(\d+)\]|(\d+))$/.exec(c);
    if (m) return Number(m[1] ?? m[2]);
  }
  return null;
}

/** The z-index the element is painted at in the page's root stacking context. */
export function paintedZ(el: Element): number {
  let z = 0;
  for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
    const own = ownZ(n);
    if (own !== null) z = own;
  }
  return z;
}

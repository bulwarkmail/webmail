/** Whether nothing lies over the middle of the element. */
export function isOnTop(element: HTMLElement): boolean {
  const doc = element.ownerDocument;
  if (!doc.elementFromPoint) return true;
  const box = element.getBoundingClientRect();
  const hit = doc.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return !!hit && element.contains(hit);
}

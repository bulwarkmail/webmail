/** The second sentence of the Undo warning also applies to a send
 * without a Sent copy. Thai separates these sentences with a space. */
export function unconfirmedWithoutCopy(undoWarning: string) {
  return undoWarning.replace(/^[^。.!?।۔]+[。.!?।۔]\s*|^[\u0e00-\u0e7f]+\s+/u, '');
}

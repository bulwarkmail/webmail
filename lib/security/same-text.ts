import { timingSafeEqual } from 'node:crypto';

/** Whether two texts are equal, in a time that doesn't tell where they differ. */
export function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

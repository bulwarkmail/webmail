/**
 * `value` without any of `chars` at its end, in one pass from the end. A
 * pattern like `/[ \t]+$/` rescans every run of those characters inside the
 * value and takes time quadratic in its length; text from a mail can hold
 * such runs.
 */
export function trimEndOf(value: string, chars: string): string {
  let end = value.length;
  while (end > 0 && chars.includes(value[end - 1])) end--;
  return end === value.length ? value : value.slice(0, end);
}

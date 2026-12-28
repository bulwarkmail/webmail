/** Text from outside without control characters, trimmed and at most `max` long; '' for anything but text. */
export function cleanText(value: unknown, max: number): string {
  // eslint-disable-next-line no-control-regex -- removing control characters is the point
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '';
}

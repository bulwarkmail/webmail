const STATE_RE = /^wa\.[A-Za-z0-9_-]{43}$/;
const CODE_RE = /^[0-9]{6}$/;

export const WEB_APP_STATE_PREFIX = 'wa.';

export function isWebAppState(value: unknown): value is string {
  return typeof value === 'string' && STATE_RE.test(value);
}

export function isWebAppCode(value: unknown): value is string {
  return typeof value === 'string' && CODE_RE.test(value);
}

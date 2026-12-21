/**
 * The reason and error codes the update agent writes into out/status.json
 * and out/history.json (`settingsError`, `requestError`, `last.reason`),
 * each with what the admin reads: why, and what to do. A code that isn't
 * here shows as the code itself. Add a code here when the agent gets one.
 */
export const UPDATER_CODE_TEXT: Record<string, string> = {
  'not-ready': 'The new version did not become ready in time, so the previous one keeps running. Check the log, then try again.',
  'pull-failed': 'The new image could not be downloaded. Check that the host reaches the registry and try again.',
  'attestation-failed': 'The downloaded image failed the signature check, so it was not installed. Don\'t install it by hand; check the log and tell the Bulwark maintainers.',
  'backup-failed': 'The backup before the update failed, so nothing was changed. Check the log and the free space on the host.',
  'disk-full': 'The host is out of disk space. Free some space, for example with docker image prune, and try again.',
  'held': 'This release is held back for this installation, so it is not installed by itself.',
  'no-previous': 'There is no previous version to roll back to.',
  'version-server-unreachable': 'The host could not reach the Bulwark version server. Check its outgoing connections; the next check runs by itself.',
  'stale-request': 'The request was older than the updater\'s last one and was ignored. Try again.',
  'invalid-file': 'The updater could not read what the webmail wrote. Run bulwark status on the host and check its log.',
  'rate-limited': 'Too many requests in a short time. Wait a minute and try again.',
  'busy': 'The updater is in the middle of another task. Try again when it is done.',
};

/** The sentence for a code, or the code itself when it is unknown. */
export function updaterCodeText(code: string | null | undefined): string | null {
  if (!code) return null;
  return Object.prototype.hasOwnProperty.call(UPDATER_CODE_TEXT, code) ? UPDATER_CODE_TEXT[code] : code;
}

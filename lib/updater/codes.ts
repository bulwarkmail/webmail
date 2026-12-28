/**
 * The reason and error codes the update agent writes into out/status.json
 * and out/history.json (`settingsError`, `requestError`, `last.reason`),
 * each with what the admin reads: why, and what to do. A code that isn't
 * here shows as the code itself. Add a code here when the agent gets one,
 * and its sentence to admin.updater.codes in every catalog: the updates page
 * shows that one, in the admin's language, and a test keeps the English equal.
 */
export const UPDATER_CODE_TEXT: Record<string, string> = {
  'not-ready': 'The new version did not become ready in time, so the previous one keeps running. Check the log, then try again.',
  'config-unreadable': 'The new version could not read the admin configuration, so the previous one keeps running. The log names the file and what is wrong with it.',
  'pull-failed': 'The new image could not be downloaded. Check that the host reaches the registry and try again.',
  'attestation-failed': 'The downloaded image failed the signature check, so it was not installed. Don\'t install it by hand; check the log and tell the Bulwark maintainers.',
  'backup-failed': 'The backup before the update failed, so nothing was changed. Check the log and the free space on the host.',
  'disk-full': 'The host is out of disk space. Free some space, for example with docker image prune, and try again.',
  'held': 'This release is held back for this installation, so it is not installed by itself.',
  'no-previous': 'There is no previous version to roll back to.',
  'version-server-unreachable': 'The host could not reach the Bulwark version server. Check its outgoing connections; the next check runs by itself.',
  'stale-request': 'The request reached the updater too late, or the clocks of the webmail and the host disagree. Try again, and check the host\'s time if it happens again.',
  'invalid-file': 'The updater could not read what the webmail wrote. Run bulwark status on the host and check its log.',
  'rate-limited': 'Too many requests in a short time. Wait a minute and try again.',
  'busy': 'The updater is in the middle of another task. Try again when it is done.',
  'wrong-owner': 'The updater refused a file in the shared folder because it was not written by the webmail. Run bulwark status on the host.',
  'symlink': 'The updater refused a file in the shared folder because it is a link. Run bulwark status on the host and check its log.',
  'invalid-value': 'The updater refused a setting as out of range. Check the maintenance window and the time zone and save again.',
  'not-installed': 'The updater has not installed a webmail yet. It does so after its first check.',
  'died-after-switch': 'The new version stopped shortly after going live, so the previous one is running again. Check the log; this version is not tried again by itself.',
  'start-failed': 'Docker could not start the new version, so the previous one keeps running. Check the log and the Docker service on the host.',
  'attestation-unavailable': 'The signature of the new image could not be fetched, so it was not installed. Check that the host reaches ghcr.io and github.com; the next run tries again.',
  'older-build': 'The beta build on offer is older than the running one, so it was not installed. Run bulwark update --version with --force on the host to install it anyway.',
  'restore-failed': 'A backup could not be written back. Check the log and the free space on the host before trying again.',
  'proxy-failed': 'Caddy did not switch to the new version, so the previous one keeps running. Check systemctl status caddy on the host.',
  'skipped': 'This version failed before and is not tried again by itself. Run bulwark update --version with --force on the host to retry it.',
  'no-update': 'There is nothing newer to install.',
  'unknown-version': 'The version server does not offer that version.',
  'no-backup': 'That backup is missing or belongs to another installation.',
  'version-server-invalid': 'The version server gave an answer the updater could not use. The next check runs by itself.',
  'interrupted': 'The updater was stopped in the middle of this run and finished or undid it when it started again. Check the log.',
  'docker-failed': 'A Docker command failed. Check the log and the Docker service on the host.',
  'selfcheck-failed': 'The new updater did not pass its own check, so the old one keeps running.',
  'download-failed': 'The new updater could not be downloaded. Check that the host reaches github.com; the next run tries again.',
  'heartbeat-missing': 'The new updater did not start properly, so the old one is back. That updater version is not tried again.',
  'reboot-failed': 'The host could not be restarted. Run systemctl reboot on the host and check its log.',
  'internal': 'The updater hit an unexpected error. The log has the details.',
};

/** The catalog key of a code's sentence under admin.updater, or null when the code is unknown. */
export function updaterCodeKey(code: string | null | undefined): string | null {
  if (!code || !Object.prototype.hasOwnProperty.call(UPDATER_CODE_TEXT, code)) return null;
  return `codes.${code.replace(/-/g, '_')}`;
}

import type { UpdateStatus } from '@/lib/version-check/types';
import { isAgentPresent, readStatus } from './files';

/**
 * Whether the host's update agent will install the release the hourly
 * version check found, so the update notice for users and in the admin
 * sidebar can stay away: a normal release, with the agent present and on
 * a channel, and that release neither held back nor skipped there.
 * Security and deprecation notices always show.
 */
export async function agentWillInstall(status: UpdateStatus): Promise<boolean> {
  if (!status.updateAvailable || status.severity !== 'normal') return false;
  if (!(await isAgentPresent())) return false;
  const agent = await readStatus();
  if (!agent || agent.settings.channel === 'off') return false;
  const latest = status.latest;
  if (latest && agent.skipped.includes(latest)) return false;
  if (agent.available?.held && (!latest || agent.available.version === latest)) return false;
  return true;
}

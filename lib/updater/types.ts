/**
 * The files the host-side update agent and the webmail share
 * (https://bulwarkmail.org/docs/deployment/updates). The webmail writes
 * `in/settings.json` and `in/request.json`; the agent writes everything
 * under `out/`. Both sides reject what they don't know, so these types are
 * the whole contract.
 */

export const UPDATER_CHANNELS = ['stable', 'beta', 'off'] as const;
export type UpdaterChannel = typeof UPDATER_CHANNELS[number];

export const UPDATER_ACTIONS = ['check', 'update', 'rollback', 'restart', 'reboot'] as const;
export type UpdaterAction = typeof UPDATER_ACTIONS[number];

/** The states the agent reports; another one it adds later reads as busy. */
export type UpdaterState = 'idle' | 'checking' | 'updating' | 'rolling-back' | 'restarting' | 'rebooting' | (string & {});

export interface UpdaterSettings {
  channel: UpdaterChannel;
  /** 24 h "HH:MM"; the window may wrap past midnight. */
  window: { start: string; end: string };
  /** "local" (the host's time zone) or an IANA name. */
  timezone: string;
  securityImmediately: boolean;
  osUpdates: boolean;
  osReboot: boolean;
}

export interface UpdaterRun {
  id: string;
  action: 'update' | 'rollback' | 'restart' | 'self-update' | 'os-reboot' | 'restore' | (string & {});
  from: string | null;
  to: string | null;
  result: 'ok' | 'rolled-back' | 'failed' | (string & {});
  reason: string | null;
  startedAt: string;
  finishedAt: string | null;
  /** The failed update had changed the data, so this backup went back in: changes saved from `from` to `until` are lost. */
  dataRestored: { backup: string; from: string; until: string } | null;
}

export interface UpdaterAvailable {
  version: string;
  severity: 'normal' | 'security';
  advisory: string | null;
  releasedAt: string | null;
  autoInstallAt: string | null;
  held: boolean;
}

export interface UpdaterStatus {
  schema: 1;
  agentVersion: string;
  dev: boolean;
  state: UpdaterState;
  settings: UpdaterSettings;
  settingsSeq: number;
  settingsError: string | null;
  requestSeq: number;
  requestError: string | null;
  current: { version: string; digest: string | null; since: string | null };
  previous: { version: string; digest: string | null } | null;
  available: UpdaterAvailable | null;
  nextRun: string | null;
  rebootPending: boolean;
  last: UpdaterRun | null;
  skipped: string[];
  backups: { id: string; at: string; version: string; bytes: number }[];
}

export interface UpdaterHeartbeat {
  at: string;
  agentVersion: string;
}

/** What GET /api/admin/updater answers. */
export interface UpdaterOverview {
  /** BULWARK_UPDATER_DIR is set (the container is set up for the agent). */
  configured: boolean;
  /** The agent's heartbeat is fresh. */
  present: boolean;
  heartbeat: UpdaterHeartbeat | null;
  status: UpdaterStatus | null;
  history: UpdaterRun[];
  /** The admin config is read-only, so the settings can't be changed here. */
  settingsLocked: boolean;
}

// A Bulwark licence, the state an instance keeps about it, and what the
// instance and the licence server send each other. A licence never switches
// a feature off: it records what the operator bought (support, the LTS
// line, early security notices) and for how many users.
// Documented at https://bulwarkmail.org/docs/licensing

export interface License {
  /** Format version of the payload. */
  v: 1;
  /** `lic_` and 8 to 40 letters or digits. */
  id: string;
  /** Who bought it, as it is shown to the admin. */
  customer: string;
  /** `community`, `standard`, or a plan added later. */
  plan: string;
  /** Licensed users (accounts that signed in within 90 days). Null when the plan doesn't count them. */
  seats: number | null;
  /** The host names the licence was bought for. Empty: any. */
  hosts: string[];
  entitlements: string[];
  issuedAt: string;
  validFrom: string;
  /** The paid period plus the server's grace days. */
  validUntil: string;
}

/**
 * Why a licence was refused. `needs-update`: a later format, or a BWL2 licence under a key this
 * version doesn't know yet. `too-long`: longer than its format allows. `bwl1-retired`: a BWL1 licence
 * that runs past BWL1_ACCEPTED_UNTIL.
 */
export type LicenseVerifyFailure = 'format' | 'too-long' | 'needs-update' | 'unknown-key' | 'signature' | 'payload' | 'bwl1-retired';

export type LicenseVerifyResult =
  | { ok: true; license: License; kid: string; /** Signed by a key from BULWARK_LICENSE_PUBLIC_KEYS, not a built-in one. */ testKey: boolean }
  | { ok: false; reason: LicenseVerifyFailure };

export type LicenseValidity = 'active' | 'expired' | 'not-yet-valid';

/** A short line from the licence server for the admin, such as a planned security release. */
export interface LicenseNotice {
  id: string;
  kind: 'security-release' | 'info';
  text: string;
  /** For a planned release: the day it comes out (YYYY-MM-DD). */
  date: string | null;
  url: string | null;
}

export type SyncSetting = 'on' | 'off';

export interface LicenseStateFile {
  /** The licence as issued (`BWL1.…` or `BWL2.…`), or null. */
  license: string | null;
  /**
   * A random id for this installation, made for licensing only. It is not
   * the telemetry instance id, so the anonymous heartbeat can't be matched
   * to a customer.
   */
  installationId: string | null;
  /** The daily exchange with the licence server: renewal and the usage report. */
  sync: SyncSetting;
  installedAt: string | null;
  lastSyncAt: string | null;
  lastSyncOk: boolean | null;
  lastSyncError: string | null;
  nextScheduledAt: string | null;
  /** From the last successful sync. */
  notices: LicenseNotice[];
  /** Set when the licence server says the subscription ended. */
  cancelled: boolean;
  /** From the last successful sync: the subscription pays for its next period by itself. */
  renews: boolean;
}

/** What a licensed instance reports with its daily sync. Exact numbers, unlike the anonymous heartbeat. */
export interface LicenseReport {
  schema: 1;
  ts: string;
  version: string;
  build: string | null;
  platform: string;
  node_version: string;
  os_family: string;
  stalwart_version: string | null;
  features: Record<string, boolean>;
  users: { total_90d: number; active_7d: number };
  extensions_installed: number;
  themes_installed: number;
}

/** The installed licence as the admin page gets it. Never the licence text itself. */
export interface InstalledLicenseView extends License {
  validity: LicenseValidity;
  /** Whole days until it ends; 0 or less once it has. */
  daysLeft: number;
  /** Signed by a key from BULWARK_LICENSE_PUBLIC_KEYS. */
  testKey: boolean;
  /** Whether the host the admin opened the panel on is one of the licensed hosts. */
  hostCovered: boolean;
  /** The licence server said the subscription ended and won't renew. */
  cancelled: boolean;
  /**
   * The subscription pays for its next period by itself and this server
   * fetches the renewed licence: the last sync worked and said so. The end
   * date then moves on without the admin, so it is not worth a warning. A
   * licence paid monthly would otherwise always be about to end.
   */
  renews: boolean;
}

/** What a licence says about itself, for the admin to read before it is installed. */
export type LicenseSummary = Pick<License, 'id' | 'customer' | 'plan' | 'hosts' | 'validUntil'>;

/**
 * POST /api/admin/license answers this instead of installing when the admin
 * has to say yes first: the licence has another id than the installed one,
 * or a first one arrives through a link or a mail. Sending the request again
 * with `confirm` set to the new licence's id installs it.
 */
export interface LicenseQuestion {
  license: LicenseSummary;
  /** Whether the host the admin is on is one of the new licence's hosts. */
  hostCovered: boolean;
  /** A licence is installed, and this one would take its place. */
  replaces: boolean;
  /** The installed licence, when it can be read. */
  current: LicenseSummary | null;
}

/** What GET /api/admin/license answers. */
export interface LicenseAdminStatus {
  license: InstalledLicenseView | null;
  /** A licence is stored, but it no longer verifies (damaged, or its key is not known to this version). */
  invalid: boolean;
  /** Why the stored licence doesn't verify, when it doesn't. `bwl1-retired`: the next sync replaces it. */
  invalidReason: LicenseVerifyFailure | null;
  /** This build's BWL1 cut-off setting isn't a date, so no cut-off applies. Only a release fixes it. */
  settingsDamaged: boolean;
  users: {
    /** Accounts that signed in within the last 90 days. */
    total: number;
    active7d: number;
    /** The licensed number; null without a licence or when the plan doesn't count. */
    seats: number | null;
    /** How many users are over the licensed number. */
    over: number;
  };
  sync: {
    enabled: boolean;
    source: 'no-third-party' | 'env' | 'file';
    /** What the admin chose, whatever the environment says. */
    setting: SyncSetting;
    lastSyncAt: string | null;
    lastSyncOk: boolean | null;
    lastSyncError: string | null;
    nextScheduledAt: string | null;
  };
  notices: LicenseNotice[];
  serverUrl: string;
  /** What the next daily sync would report. */
  reportPreview: LicenseReport;
}

export const DEFAULT_LICENSE_SERVER = 'https://license.bulwarkmail.org';

/**
 * Longest licence text taken, comments included: the limit of a BWL2 licence. The admin page's
 * upload, the route and the parser all use it; a BWL1 licence has its own, shorter limit
 * (LICENSE_FORMATS in key.ts). Here, so the client page can use it without key.ts's node:crypto.
 */
export const MAX_LICENSE_TEXT_LENGTH = 32768;

/** Days before the end of a licence from which the admin page says so. */
export const EXPIRY_NOTICE_DAYS = 30;

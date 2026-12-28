/**
 * What Bulwark and the legacy proxy say to each other about mail servers
 * that speak IMAP instead of JMAP: the proxy's admin API, version 1. Shared
 * by the server that calls it and the pages that show it.
 */

export const MAIL_SERVICES = ['imap', 'smtp', 'sieve', 'carddav', 'caldav'] as const;
export type MailService = typeof MAIL_SERVICES[number];

export type MailSecurity = 'tls' | 'starttls' | 'none';
export type MailLogin = 'address' | 'name';

export interface ServiceSettings {
  host: string;
  /** Null while the field is empty. */
  port: number | null;
  security: MailSecurity;
  login?: MailLogin;
  /** For contacts and calendars. */
  path?: string;
  /** For calendars: who sends invitations, one of INVITATION_SENDERS or a later proxy's own. */
  invitations?: string;
}

/** Who can send the invitations of a calendar server: whoever has to, always the proxy, always the server. */
export const INVITATION_SENDERS = ['auto', 'proxy', 'server'] as const;
export type InvitationSender = typeof INVITATION_SENDERS[number];

/** A mail server as it is sent to the proxy; `imap` and `smtp` are always there. */
export interface MailServer {
  /** The mail domains it is for; empty for every address. */
  domains: string[];
  imap: ServiceSettings;
  smtp: ServiceSettings;
  sieve: ServiceSettings | null;
  carddav: ServiceSettings | null;
  caldav: ServiceSettings | null;
}

export interface SavedMailServer extends MailServer {
  id: string;
  /** Accounts on this server, signed in or not. */
  accounts: number;
}

export type ProblemParams = Record<string, string | number | string[]>;

export interface TestResult {
  service: MailService;
  status: 'ok' | 'failed' | 'skipped';
  code?: string;
  params?: ProblemParams;
  /** What the mail server answered to the login, plain text. */
  serverText?: string | null;
}

export interface Suggestion {
  found: boolean;
  domain: string | null;
  server: MailServer;
  software?: string | null;
  notes: { code: string; params?: ProblemParams }[];
}

export interface CheckedServer {
  id: string;
  services: { service: MailService; reachable: boolean; code?: string; params?: ProblemParams }[];
}

/** The version of the admin API in here; a proxy with a higher one needs a newer Bulwark. */
export const MAIL_PROXY_API = 1;

/** Why the proxy can't be used: nothing is set up, it doesn't answer, it refuses the token, or it is too new for this Bulwark. */
export type ProxyUnavailable = 'not_set_up' | 'no_answer' | 'refused' | 'too_new';

/** What people sign in to instead of the proxy, and what switching to it turns off. */
export interface SignInNow {
  /** Null with a server list: the proxy joins it and replaces nothing. */
  server: string | null;
  stalwartFeatures: boolean;
  oauth: boolean;
  /** Only OAuth signs in now; the proxy needs passwords. */
  oauthOnly?: boolean;
  /** The sign-in page goes straight to the provider now; with a second server to pick it can't. */
  autoSso?: boolean;
}

/** The answer to GET. */
export type MailProxyOverview =
  | { connected: false; reason: ProxyUnavailable; /** This machine was set up by the installer. */ installer: boolean }
  | {
    connected: true;
    configured: boolean;
    /** False when the servers come from a file; `path` names it. */
    editable: boolean;
    path: string | null;
    /** The proxy can't use its settings file; it goes on with what it had until it restarts. */
    problem: boolean;
    servers: SavedMailServer[];
    /** The choices for `invitations`; empty with a proxy from before it. */
    invitationSenders: InvitationSender[];
    /** Sign-in goes through the proxy; only the admin route says so. */
    inUse?: boolean;
    /** While it doesn't: the sign-in that using the proxy would replace. */
    signIn?: SignInNow | null;
  };

/** An error of a call, in the proxy's words; the pages have their own texts for `code`. */
export interface MailProxyError {
  code: string;
  fields?: { field: string; code: string }[];
  path?: string | null;
  retryAfter?: number;
}
